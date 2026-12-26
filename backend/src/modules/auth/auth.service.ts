import { Injectable, Logger } from '@nestjs/common';
import type { Actor, Principal } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { ActionTokenPurpose } from '../../generated/prisma/enums.js';
import { RateLimiter } from '../../redis/rate-limiter.js';
import { AuditService } from '../audit/audit.service.js';
import { IdentityService } from '../identity/identity.service.js';
import { PasswordService } from '../identity/password.service.js';
import { PrincipalService } from '../identity/principal.service.js';
import { hashToken } from '../identity/tokens.js';
import { SessionService, type ClientInfo, type IssuedTokens } from './session.service.js';

const WINDOW = 15 * 60;
const badCredentials = () => AppError.unauthorized('INVALID_CREDENTIALS', 'Email or password is incorrect.');
const badLink = () => AppError.badRequest('LINK_INVALID', 'This link has expired or was already used. Ask for a new one.');

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly db: DbService,
    private readonly passwords: PasswordService,
    private readonly identity: IdentityService,
    private readonly sessions: SessionService,
    private readonly principals: PrincipalService,
    private readonly audit: AuditService,
    private readonly limiter: RateLimiter,
  ) {}

  async login(email: string, password: string, client: ClientInfo): Promise<IssuedTokens> {
    // Per source for one account, plus a wider cap per account against distributed guessing.
    await this.limiter.consume(`login:${email}:${client.ip}`, 10, WINDOW);
    await this.limiter.consume(`login:${email}`, 50, WINDOW);

    const user = await this.db.auth((tx) => tx.user.findUnique({ where: { email }, include: { credential: true } }));
    // Hashing runs between transactions so that it does not hold a DB connection.
    const ok = await this.passwords.verify(user?.credential?.passwordHash, password);

    if (!user || !ok || !user.isActive) {
      if (user) {
        // Not awaited: the extra write would make real accounts answer measurably slower.
        void this.db.auth((tx) => this.audit.record(tx, actorOf(user, client), {
          action: 'auth.login_failed', entityType: 'user', entityId: user.id,
        })).catch((err: Error) => this.logger.error('Could not record a failed sign-in', err.stack));
      }
      throw badCredentials();
    }
    const tokens = await this.db.auth(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      await this.audit.record(tx, actorOf(user, client), { action: 'auth.login', entityType: 'user', entityId: user.id });
      return this.sessions.open(tx, user.id, client);
    });
    await this.limiter.reset(`login:${email}:${client.ip}`);
    return tokens;
  }

  async logout(rawRefreshToken: string | undefined, client: ClientInfo): Promise<void> {
    if (!rawRefreshToken) return;
    const userId = await this.db.auth(async (tx) => {
      const token = await tx.refreshToken.findUnique({
        where: { tokenHash: hashToken(rawRefreshToken) },
        include: { session: { include: { user: true } } },
      });
      if (!token || token.session.revokedAt) return null;
      await this.sessions.revoke(tx, { id: token.sessionId }, 'logout');
      await this.audit.record(tx, actorOf(token.session.user, client), {
        action: 'auth.logout', entityType: 'session', entityId: token.sessionId,
      });
      return token.session.userId;
    });
    if (userId) await this.principals.invalidate(userId);
  }

  async changePassword(principal: Principal, actor: Actor, current: string, next: string): Promise<void> {
    await this.limiter.consume(`password:${principal.userId}`, 10, WINDOW);
    const credential = await this.db.auth((tx) => tx.userCredential.findUnique({ where: { userId: principal.userId } }));
    if (!(await this.passwords.verify(credential?.passwordHash, current))) {
      throw AppError.badRequest('INVALID_CREDENTIALS', 'Your current password is incorrect.');
    }
    const passwordHash = await this.passwords.hash(next);
    await this.db.auth(async (tx) => {
      await tx.userCredential.update({ where: { userId: principal.userId }, data: { passwordHash } });
      await this.identity.revokePasswordResets(tx, principal.userId);
      await this.sessions.revoke(tx, { userId: principal.userId, id: { not: principal.sessionId } }, 'password_changed');
      await this.audit.record(tx, actor, {
        action: 'auth.password_changed', entityType: 'user', entityId: principal.userId,
      });
    });
    await this.principals.invalidate(principal.userId);
  }

  async updateProfile(userId: string, fullName: string): Promise<void> {
    await this.db.user(userId, (tx) => tx.user.update({ where: { id: userId }, data: { fullName } }));
    await this.principals.invalidate(userId);
  }

  async previewInvitation(rawToken: string) {
    return this.db.auth(async (tx) => {
      const { token, membership } = await this.findInvitation(tx, rawToken);
      return {
        clinicName: membership.clinic.name,
        email: token.user.email,
        name: membership.displayName,
        roles: membership.roles,
        /** False: the person already has an account and confirms with its password. */
        needsNewPassword: !token.user.credential,
      };
    });
  }

  /**
   * An account that already has a password must prove it. Otherwise anyone who first
   * registered somebody else's address would be let into clinics that invite it later.
   */
  async acceptInvitation(rawToken: string, password: string, client: ClientInfo): Promise<IssuedTokens> {
    await this.limiter.consume(`invite:${hashToken(rawToken)}`, 10, WINDOW);
    const { user } = await this.db.auth(async (tx) => (await this.findInvitation(tx, rawToken)).token);
    if (user.credential) {
      if (!(await this.passwords.verify(user.credential.passwordHash, password))) {
        throw AppError.badRequest('INVALID_CREDENTIALS', 'That password does not match your existing account.');
      }
    } else if (password.length < 12) {
      throw AppError.badRequest('WEAK_PASSWORD', 'Use at least 12 characters.');
    }
    const passwordHash = user.credential ? null : await this.passwords.hash(password);

    const tokens = await this.db.auth(async (tx) => {
      const { token, membership } = await this.findInvitation(tx, rawToken);
      await this.useToken(tx, token.id);
      // create, not upsert: a parallel first-time setup must fail instead of being overwritten.
      if (passwordHash) await tx.userCredential.create({ data: { userId: user.id, passwordHash } });
      await tx.membership.update({
        where: { id: membership.id, tenantId: membership.tenantId },
        data: { status: 'ACTIVE', joinedAt: new Date() },
      });
      await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      await this.audit.record(tx, { ...actorOf(user, client), isPlatform: false }, {
        action: 'staff.joined', entityType: 'membership', entityId: membership.id, tenantId: membership.tenantId,
      });
      return this.sessions.open(tx, user.id, client);
    });
    await this.principals.invalidate(user.id);
    return tokens;
  }

  async resetPassword(rawToken: string, password: string, client: ClientInfo): Promise<void> {
    const passwordHash = await this.passwords.hash(password);
    const userId = await this.db.auth(async (tx) => {
      const token = await this.findToken(tx, rawToken, 'PASSWORD_RESET');
      await this.useToken(tx, token.id);
      await tx.userCredential.upsert({
        where: { userId: token.userId },
        create: { userId: token.userId, passwordHash },
        update: { passwordHash },
      });
      await this.identity.revokePasswordResets(tx, token.userId);
      await this.sessions.revoke(tx, { userId: token.userId }, 'password_reset');
      await this.audit.record(tx, actorOf(token.user, client), {
        action: 'auth.password_reset', entityType: 'user', entityId: token.userId,
      });
      return token.userId;
    });
    await this.principals.invalidate(userId);
  }

  private async findToken(tx: Tx, rawToken: string, purpose: ActionTokenPurpose) {
    const token = await tx.actionToken.findUnique({
      where: { tokenHash: hashToken(rawToken) },
      include: { user: { include: { credential: true } } },
    });
    if (!token || token.purpose !== purpose || token.usedAt || token.expiresAt <= new Date() || !token.user.isActive) {
      throw badLink();
    }
    return token;
  }

  private async findInvitation(tx: Tx, rawToken: string) {
    const token = await this.findToken(tx, rawToken, 'INVITATION');
    const membership = await tx.membership.findFirst({
      where: { id: token.membershipId!, tenantId: token.tenantId!, status: 'INVITED' },
      include: { clinic: { select: { name: true, status: true } } },
    });
    if (!membership || membership.clinic.status !== 'ACTIVE') throw badLink();
    return { token, membership };
  }

  /** Conditional update: of two parallel requests, only one consumes the link. */
  private async useToken(tx: Tx, id: string): Promise<void> {
    const { count } = await tx.actionToken.updateMany({ where: { id, usedAt: null }, data: { usedAt: new Date() } });
    if (count !== 1) throw badLink();
  }
}

const actorOf = (user: { id: string; fullName: string; isSuperAdmin: boolean }, client: ClientInfo): Actor => ({
  userId: user.id, name: user.fullName, isPlatform: user.isSuperAdmin, ip: client.ip, requestId: client.requestId,
});

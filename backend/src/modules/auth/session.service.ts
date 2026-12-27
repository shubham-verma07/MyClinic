import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Actor, Principal } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';
import { DbService, type Tx } from '../../database/db.service.js';
import { AuditService } from '../audit/audit.service.js';
import { PrincipalService } from '../identity/principal.service.js';
import { hashToken, newToken } from '../identity/tokens.js';
import { Mailer } from '../mail/mailer.service.js';
import type { AccessTokenClaims } from './access.guard.js';

const DAY_MS = 86_400_000;
/** Two tabs can refresh at once; a reuse this soon is a race, not theft. */
const REUSE_GRACE_MS = 10_000;

export interface ClientInfo {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export interface IssuedTokens {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
}

@Injectable()
export class SessionService {
  constructor(
    private readonly db: DbService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Env, true>,
    private readonly audit: AuditService,
    private readonly principals: PrincipalService,
    private readonly mailer: Mailer,
  ) {}

  /** Must run in auth scope. */
  async open(tx: Tx, userId: string, client: ClientInfo, secondFactor = false): Promise<IssuedTokens> {
    const session = await tx.session.create({
      data: {
        userId,
        mfaVerifiedAt: secondFactor ? new Date() : null,
        ip: client.ip,
        userAgent: client.userAgent?.slice(0, 255),
        expiresAt: new Date(Date.now() + this.config.get('SESSION_MAX_DAYS', { infer: true }) * DAY_MS),
      },
    });
    return this.issue(tx, session);
  }

  async refresh(rawToken: string | undefined, client: ClientInfo): Promise<IssuedTokens> {
    if (!rawToken) throw AppError.unauthorized('NO_SESSION', 'Sign in to continue.');

    const outcome = await this.db.auth(async (tx) => {
      const token = await tx.refreshToken.findUnique({
        where: { tokenHash: hashToken(rawToken) },
        include: { session: { include: { user: true } } },
      });
      const now = new Date();
      if (!token || token.expiresAt <= now) return null;
      const { session } = token;
      if (session.revokedAt || session.expiresAt <= now || !session.user.isActive) return null;

      if (token.usedAt && now.getTime() - token.usedAt.getTime() > REUSE_GRACE_MS) {
        // A rotated token came back: someone holds a copy. End the whole session.
        await this.revoke(tx, { id: session.id }, 'refresh_reuse');
        await this.audit.record(tx, {
          userId: session.userId, name: session.user.fullName, isPlatform: session.user.isSuperAdmin,
          ip: client.ip, requestId: client.requestId,
        }, { action: 'auth.refresh_reuse_detected', entityType: 'session', entityId: session.id });
        return { reusedBy: session.userId, email: session.user.email };
      }
      await tx.refreshToken.updateMany({ where: { id: token.id, usedAt: null }, data: { usedAt: now } });
      return { tokens: await this.issue(tx, session) };
    });

    // Thrown outside the transaction so that the revocation above is committed.
    if (outcome?.tokens) return outcome.tokens;
    if (outcome?.reusedBy) {
      await this.principals.invalidate(outcome.reusedBy);
      this.mailer.notify(outcome.email, 'session_reuse');
    }
    throw AppError.unauthorized('SESSION_ENDED', 'Your session has ended. Sign in again.');
  }

  async list({ userId, sessionId }: Principal) {
    const rows = await this.db.auth((tx) => tx.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' }, take: 50,
      select: { id: true, ip: true, userAgent: true, createdAt: true },
    }));
    return rows.map((s) => ({ ...s, isCurrent: s.id === sessionId }));
  }

  /** Ends one session, or all but the current one. Another person's session is "not found". */
  async end({ userId, sessionId }: Principal, actor: Actor, target: string | 'others'): Promise<void> {
    await this.db.auth(async (tx) => {
      const id = target === 'others' ? { not: sessionId } : target;
      if (target !== 'others' && !(await tx.session.findFirst({ where: { id: target, userId, revokedAt: null } }))) {
        throw AppError.notFound('Session');
      }
      await this.revoke(tx, { userId, id }, 'user_revoked');
      await this.audit.record(tx, actor, {
        action: 'auth.session_revoked', entityType: 'session', entityId: target === 'others' ? sessionId : target,
        metadata: { scope: target === 'others' ? 'others' : 'one' },
      });
    });
    await this.principals.invalidate(userId);
  }

  /** Must run in auth scope. Invalidate the user's principal after commit. */
  async revoke(tx: Tx, where: { id?: string | { not: string }; userId?: string }, reason: string): Promise<void> {
    await tx.session.updateMany({
      where: { ...where, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  }

  private async issue(tx: Tx, session: { id: string; userId: string; expiresAt: Date }): Promise<IssuedTokens> {
    const refreshToken = newToken();
    const idleLimit = Date.now() + this.config.get('REFRESH_IDLE_DAYS', { infer: true }) * DAY_MS;
    const refreshExpiresAt = new Date(Math.min(idleLimit, session.expiresAt.getTime()));
    await tx.refreshToken.create({
      data: { sessionId: session.id, tokenHash: hashToken(refreshToken), expiresAt: refreshExpiresAt },
    });
    const claims: AccessTokenClaims = { sub: session.userId, sid: session.id };
    return {
      accessToken: await this.jwt.signAsync(claims),
      expiresIn: this.config.get('ACCESS_TOKEN_TTL_SECONDS', { infer: true }),
      refreshToken,
      refreshExpiresAt,
    };
  }
}

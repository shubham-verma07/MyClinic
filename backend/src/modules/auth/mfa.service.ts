import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Actor, Principal } from '../../common/access.js';
import { BRAND } from '../../common/brand.js';
import { AppError } from '../../common/errors.js';
import { KEY_MANAGER, type KeyManager } from '../../crypto/key-manager.js';
import { DbService } from '../../database/db.service.js';
import { RateLimiter } from '../../redis/rate-limiter.js';
import { AuditService } from '../audit/audit.service.js';
import { PasswordService } from '../identity/password.service.js';
import { PrincipalService } from '../identity/principal.service.js';
import { hashToken } from '../identity/tokens.js';
import { base32, matchTotp, newTotpSecret } from '../identity/totp.js';
import { Mailer } from '../mail/mailer.service.js';
import { SessionService } from './session.service.js';

const WINDOW = 15 * 60;
const RECOVERY_CODES = 10;
const contextOf = (userId: string) => ({ app: 'clinic', purpose: 'mfa', user: userId });
const badCode = () => AppError.badRequest('MFA_CODE_INVALID', 'That code is not valid. Enter the newest code from your app.');

/** Time-based one-time codes (TOTP) with single-use recovery codes. */
@Injectable()
export class MfaService {
  constructor(
    private readonly db: DbService,
    private readonly passwords: PasswordService,
    private readonly principals: PrincipalService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly limiter: RateLimiter,
    private readonly mailer: Mailer,
    @Inject(KEY_MANAGER) private readonly keys: KeyManager,
  ) {}

  async isEnabled(userId: string): Promise<boolean> {
    return (await this.db.auth((tx) => tx.userMfa.count({ where: { userId, confirmedAt: { not: null } } }))) > 0;
  }

  /** Starts or restarts a setup. Nothing changes at sign-in until `confirm`. */
  async setup(principal: Principal, password: string): Promise<{ secret: string; uri: string }> {
    const { userId, email } = principal;
    await this.checkPassword(userId, password);
    if (await this.isEnabled(userId)) throw AppError.conflict('MFA_ENABLED', 'Two-step sign-in is already on.');
    const raw = newTotpSecret();
    const { wrapped, kekId } = await this.keys.wrap(raw, contextOf(userId));
    await this.db.auth(async (tx) => {
      await tx.userMfa.deleteMany({ where: { userId, confirmedAt: null } });
      await tx.userMfa.create({ data: { userId, secretWrapped: wrapped, kekId } });
    });
    const secret = base32(raw);
    const issuer = encodeURIComponent(BRAND.name);
    return { secret, uri: `otpauth://totp/${issuer}:${encodeURIComponent(email)}?secret=${secret}&issuer=${issuer}` };
  }

  async confirm(principal: Principal, actor: Actor, code: string): Promise<{ recoveryCodes: string[] }> {
    const { userId, sessionId } = principal;
    await this.limiter.consume(`mfa:${userId}`, 10, WINDOW);
    if (await this.isEnabled(userId)) throw AppError.conflict('MFA_ENABLED', 'Two-step sign-in is already on.');
    if (!(await this.useTotp(userId, code))) throw badCode();
    // 80 random bits each, so a fast hash is enough.
    const recoveryCodes = Array.from({ length: RECOVERY_CODES }, () => base32(randomBytes(10)).match(/.{4}/g)!.join('-'));
    await this.db.auth(async (tx) => {
      const { count } = await tx.userMfa.updateMany({ where: { userId, confirmedAt: null }, data: { confirmedAt: new Date() } });
      if (count !== 1) throw badCode();
      await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
      await tx.mfaRecoveryCode.createMany({ data: recoveryCodes.map((c) => ({ userId, codeHash: hashToken(c) })) });
      await tx.session.update({ where: { id: sessionId }, data: { mfaVerifiedAt: new Date() } });
      // Every other session was opened with the password alone.
      await this.sessions.revoke(tx, { userId, id: { not: sessionId } }, 'mfa_enabled');
      await this.audit.record(tx, actor, { action: 'auth.mfa_enabled', entityType: 'user', entityId: userId });
    });
    await this.principals.invalidate(userId);
    this.mailer.notify(principal.email, 'mfa_enabled');
    return { recoveryCodes };
  }

  async disable(principal: Principal, actor: Actor, password: string, code: string): Promise<void> {
    const { userId } = principal;
    await this.checkPassword(userId, password);
    await this.verify(userId, code);
    await this.db.auth(async (tx) => {
      await tx.userMfa.deleteMany({ where: { userId } });
      await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
      await tx.session.updateMany({ where: { userId }, data: { mfaVerifiedAt: null } });
      await this.audit.record(tx, actor, { action: 'auth.mfa_disabled', entityType: 'user', entityId: userId });
    });
    await this.principals.invalidate(userId);
    this.mailer.notify(principal.email, 'mfa_disabled');
  }

  /** Accepts a code from the app or a recovery code. Each works once. */
  async verify(userId: string, input: string): Promise<'totp' | 'recovery'> {
    await this.limiter.consume(`mfa:${userId}`, 10, WINDOW);
    const code = input.replace(/\s/g, '').toUpperCase();
    if (/^\d{6}$/.test(code)) {
      if (await this.useTotp(userId, code)) {
        await this.limiter.reset(`mfa:${userId}`);
        return 'totp';
      }
    } else {
      const { count } = await this.db.auth((tx) => tx.mfaRecoveryCode.updateMany({
        where: { userId, codeHash: hashToken(code), usedAt: null }, data: { usedAt: new Date() },
      }));
      if (count === 1) {
        await this.limiter.reset(`mfa:${userId}`);
        return 'recovery';
      }
    }
    throw badCode();
  }

  private async useTotp(userId: string, code: string): Promise<boolean> {
    const mfa = await this.db.auth((tx) => tx.userMfa.findUnique({ where: { userId } }));
    if (!mfa) return false;
    const secret = await this.keys.unwrap({ wrapped: Uint8Array.from(mfa.secretWrapped), kekId: mfa.kekId }, contextOf(userId));
    const step = matchTotp(secret, code.replace(/\s/g, ''));
    if (step === null) return false;
    // Conditional update: a code that was seen once, by anyone, is spent.
    const { count } = await this.db.auth((tx) => tx.userMfa.updateMany({
      where: { userId, lastUsedStep: { lt: step } }, data: { lastUsedStep: step },
    }));
    return count === 1;
  }

  private async checkPassword(userId: string, password: string): Promise<void> {
    await this.limiter.consume(`password:${userId}`, 10, WINDOW);
    const credential = await this.db.auth((tx) => tx.userCredential.findUnique({ where: { userId } }));
    if (!(await this.passwords.verify(credential?.passwordHash, password))) {
      throw AppError.badRequest('INVALID_CREDENTIALS', 'Your password is incorrect.');
    }
  }
}

/** Part of a master key change: wraps all TOTP secrets with the currently configured key. */
export async function rewrapMfaSecrets(db: DbService, keys: KeyManager): Promise<number> {
  const rows = await db.auth((tx) => tx.userMfa.findMany({ select: { userId: true, secretWrapped: true, kekId: true } }));
  for (const { userId, secretWrapped, kekId } of rows) {
    const secret = await keys.unwrap({ wrapped: Uint8Array.from(secretWrapped), kekId }, contextOf(userId));
    const next = await keys.wrap(secret, contextOf(userId));
    // Matched on the old value: a setup that was restarted meanwhile is left alone.
    await db.auth((tx) => tx.userMfa.updateMany({
      where: { userId, secretWrapped }, data: { secretWrapped: next.wrapped, kekId: next.kekId },
    }));
  }
  return rows.length;
}

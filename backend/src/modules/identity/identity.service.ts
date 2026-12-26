import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { DbService, type Tx } from '../../database/db.service.js';
import { hashToken, newToken } from './tokens.js';

const RESET_TTL_MS = 60 * 60 * 1000;

export interface OneTimeLink {
  url: string;
  expiresAt: Date;
}

/** Global user accounts and the one-time links that let people into them. */
@Injectable()
export class IdentityService {
  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * An existing account is reused untouched: a clinic must not be able to rename
   * or otherwise change a person who may also work elsewhere.
   */
  findOrCreateUser(tx: Tx, email: string, fullName: string): Promise<{ id: string }> {
    return this.db.withAuthScope(tx, async () => {
      // ON CONFLICT DO NOTHING: two clinics may invite the same new person at once.
      await tx.user.createMany({ data: { email, fullName }, skipDuplicates: true });
      return tx.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
    });
  }

  /** Replaces any earlier invitation link for this membership. */
  issueInvitation(tx: Tx, target: { userId: string; tenantId: string; membershipId: string }): Promise<OneTimeLink> {
    const days = this.config.get('INVITATION_TTL_DAYS', { infer: true });
    return this.db.withAuthScope(tx, async () => {
      await this.revokeInvitations(tx, target.tenantId, target.membershipId);
      return this.issue(tx, { purpose: 'INVITATION', ...target }, days * 86_400_000, 'invite');
    });
  }

  async revokeInvitations(tx: Tx, tenantId: string, membershipId: string): Promise<void> {
    await tx.actionToken.updateMany({
      where: { tenantId, membershipId, purpose: 'INVITATION', usedAt: null },
      data: { usedAt: new Date() },
    });
  }

  issuePasswordReset(tx: Tx, userId: string): Promise<OneTimeLink> {
    return this.db.withAuthScope(tx, async () => {
      await this.revokePasswordResets(tx, userId);
      return this.issue(tx, { purpose: 'PASSWORD_RESET', userId }, RESET_TTL_MS, 'reset-password');
    });
  }

  /** Must run in auth scope. A new password makes every older reset link worthless. */
  async revokePasswordResets(tx: Tx, userId: string): Promise<void> {
    await tx.actionToken.updateMany({
      where: { userId, purpose: 'PASSWORD_RESET', usedAt: null },
      data: { usedAt: new Date() },
    });
  }

  private async issue(
    tx: Tx,
    data: { purpose: 'INVITATION' | 'PASSWORD_RESET'; userId: string; tenantId?: string; membershipId?: string },
    ttlMs: number,
    path: string,
  ): Promise<OneTimeLink> {
    const raw = newToken();
    const expiresAt = new Date(Date.now() + ttlMs);
    await tx.actionToken.create({ data: { ...data, tokenHash: hashToken(raw), expiresAt } });
    const origin = this.config.get('APP_PUBLIC_URL', { infer: true }).replace(/\/$/, '');
    // URL fragment: browsers never send it, so the token stays out of access logs.
    return { url: `${origin}/${path}#token=${raw}`, expiresAt };
  }
}

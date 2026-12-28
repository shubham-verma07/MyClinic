import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { Principal } from '../../common/access.js';
import { DbService } from '../../database/db.service.js';
import { REDIS } from '../../redis/redis.token.js';

const CACHE_SECONDS = 30;
const cacheKey = (userId: string) => `principal:${userId}`;

/**
 * Resolves a session to its user and current clinic roles. Roles are never read from
 * the access token, so changes apply at once: writers call `invalidate` after commit,
 * and the short TTL bounds staleness if Redis misses an invalidation.
 */
@Injectable()
export class PrincipalService {
  constructor(
    private readonly db: DbService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async resolve(userId: string, sessionId: string): Promise<Principal | null> {
    const cached = await this.redis.hget(cacheKey(userId), sessionId).catch(() => null);
    if (cached) return JSON.parse(cached) as Principal;

    const principal = await this.load(userId, sessionId);
    if (principal) {
      await this.redis
        .multi()
        .hset(cacheKey(userId), sessionId, JSON.stringify(principal))
        .expire(cacheKey(userId), CACHE_SECONDS, 'NX')
        .exec()
        .catch(() => undefined);
    }
    return principal;
  }

  /** Call after the transaction commits. */
  async invalidate(...userIds: string[]): Promise<void> {
    if (userIds.length === 0) return;
    await this.redis.del(...userIds.map(cacheKey)).catch(() => undefined);
  }

  private load(userId: string, sessionId: string): Promise<Principal | null> {
    return this.db.auth(async (tx) => {
      const session = await tx.session.findFirst({
        where: { id: sessionId, userId, revokedAt: null, expiresAt: { gt: new Date() }, user: { isActive: true } },
        include: { user: { include: { mfa: { select: { confirmedAt: true } } } } },
      });
      if (!session) return null;
      const memberships = await tx.membership.findMany({
        where: { userId, status: 'ACTIVE' },
        include: { clinic: { select: { name: true, slug: true, status: true, timezone: true } } },
        orderBy: { clinic: { name: 'asc' } },
      });
      return {
        userId,
        sessionId,
        email: session.user.email,
        fullName: session.user.fullName,
        isSuperAdmin: session.user.isSuperAdmin,
        emailVerified: session.user.emailVerifiedAt !== null,
        mfaEnabled: !!session.user.mfa?.confirmedAt,
        mfaVerified: session.mfaVerifiedAt !== null,
        memberships: memberships.map((m) => ({
          membershipId: m.id,
          tenantId: m.tenantId,
          clinicName: m.clinic.name,
          clinicSlug: m.clinic.slug,
          clinicStatus: m.clinic.status,
          timezone: m.clinic.timezone,
          roles: m.roles,
          managesSchedules: m.managesSchedules,
          approvesAppointments: m.approvesAppointments,
        })),
      };
    });
  }
}

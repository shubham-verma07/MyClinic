import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AppError } from '../common/errors.js';
import { REDIS } from './redis.token.js';

const MAX_LOCAL_KEYS = 10_000;

/** Fixed-window counter in Redis; falls back to per-process counting during an outage. */
@Injectable()
export class RateLimiter {
  private readonly logger = new Logger(RateLimiter.name);
  private readonly local = new Map<string, { count: number; resetAt: number }>();

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** Throws 429 once `limit` calls were made for `key` within the window. */
  async consume(key: string, limit: number, windowSeconds: number): Promise<void> {
    const { count, retryAfter } = await this.increment(`ratelimit:${key}`, windowSeconds);
    if (count > limit) throw AppError.tooManyRequests(retryAfter);
  }

  async reset(key: string): Promise<void> {
    this.local.delete(`ratelimit:${key}`);
    await this.redis.del(`ratelimit:${key}`).catch(() => undefined);
  }

  private async increment(key: string, windowSeconds: number) {
    try {
      const results = await this.redis.multi().incr(key).expire(key, windowSeconds, 'NX').ttl(key).exec();
      if (!results || results.some(([err]) => err)) throw new Error('rate limit transaction failed');
      return { count: Number(results[0][1]), retryAfter: Math.max(Number(results[2][1]), 1) };
    } catch (err) {
      this.logger.warn(`Using in-process rate limiting: ${(err as Error).message}`);
      return this.incrementLocal(key, windowSeconds);
    }
  }

  private incrementLocal(key: string, windowSeconds: number) {
    const now = Date.now();
    if (this.local.size >= MAX_LOCAL_KEYS) this.local.clear();
    let entry = this.local.get(key);
    if (!entry || entry.resetAt <= now) entry = { count: 0, resetAt: now + windowSeconds * 1000 };
    entry.count += 1;
    this.local.set(key, entry);
    return { count: entry.count, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
  }
}

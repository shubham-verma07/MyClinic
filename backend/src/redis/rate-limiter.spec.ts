import { Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from './rate-limiter.js';

const brokenRedis = {
  multi: () => { throw new Error('connection refused'); },
  del: () => Promise.reject(new Error('connection refused')),
} as unknown as Redis;

describe('RateLimiter during a Redis outage', () => {
  beforeAll(() => Logger.overrideLogger(false));

  it('still limits, per key', async () => {
    const limiter = new RateLimiter(brokenRedis);
    await limiter.consume('a', 2, 60);
    await limiter.consume('a', 2, 60);
    await expect(limiter.consume('a', 2, 60)).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfter: 60 });
    await expect(limiter.consume('b', 2, 60)).resolves.toBeUndefined();
  });

  it('resets', async () => {
    const limiter = new RateLimiter(brokenRedis);
    await limiter.consume('a', 1, 60);
    await limiter.reset('a');
    await expect(limiter.consume('a', 1, 60)).resolves.toBeUndefined();
  });
});

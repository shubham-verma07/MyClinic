import { Global, Inject, Injectable, Logger, Module, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { Env } from '../config/env.js';
import { RateLimiter } from './rate-limiter.js';

export { REDIS } from './redis.token.js';
import { REDIS } from './redis.token.js';

@Injectable()
class RedisLifecycle implements OnModuleDestroy {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  onModuleDestroy(): void {
    this.redis.disconnect();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const redis = new Redis(config.get('REDIS_URL', { infer: true }), {
          // Fail fast: every caller has a fallback, so requests must not queue behind an outage.
          maxRetriesPerRequest: 1,
          commandTimeout: 500,
          retryStrategy: (attempt) => Math.min(attempt * 200, 5_000),
        });
        const logger = new Logger('Redis');
        redis.on('error', (err: Error) => logger.warn(`Redis unavailable: ${err.message}`));
        return redis;
      },
    },
    RedisLifecycle,
    RateLimiter,
  ],
  exports: [REDIS, RateLimiter],
})
export class RedisModule {}

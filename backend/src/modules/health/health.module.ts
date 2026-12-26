import { Controller, Get, Inject, Module, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Redis } from 'ioredis';
import { Public } from '../../common/access.js';
import { DbService } from '../../database/db.service.js';
import { REDIS } from '../../redis/redis.token.js';

@ApiTags('Health')
@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly db: DbService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  /** Redis is reported but does not fail readiness: the API works without it, only slower. */
  @Get('ready')
  async ready() {
    const [database, redis] = await Promise.all([
      this.db.ping().then(() => true, () => false),
      this.redis.ping().then(() => true, () => false),
    ]);
    if (!database) throw new ServiceUnavailableException();
    return { status: redis ? 'ok' : 'degraded', database: 'up', redis: redis ? 'up' : 'down' };
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}

import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { DATABASE_URL, DbService } from './db.service.js';

@Global()
@Module({
  providers: [
    {
      provide: DATABASE_URL,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => config.get('APP_DATABASE_URL', { infer: true }),
    },
    DbService,
  ],
  exports: [DbService],
})
export class DatabaseModule {}

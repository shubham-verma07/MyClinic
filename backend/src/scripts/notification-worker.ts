import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import type { Env } from '../config/env.js';
import { NotificationsWorkerRunner } from '../modules/notifications/notifications.worker.js';

const logger = new Logger('NotificationWorkerMain');

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['log', 'warn', 'error'] });
  const runner = app.get(NotificationsWorkerRunner);
  const config = app.get(ConfigService<Env, true>);
  const intervalMs = config.get('NOTIFICATION_WORKER_INTERVAL_SECONDS', { infer: true }) * 1000;

  await runner.start();

  const tick = () => {
    runner.runSweepTick(new Date()).then((res) => {
      if (res.eventsProcessed || res.remindersProcessed || res.deliveriesAttempted) {
        logger.log(JSON.stringify({ event: 'notifications.sweep', ...res }));
      }
    }).catch((err: unknown) => {
      logger.error(`Notification sweep failed: ${(err as Error).message}`);
    });
  };
  tick();
  const timer = setInterval(tick, intervalMs);

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    await runner.stop();
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => { void shutdown(); });
  process.on('SIGINT', () => { void shutdown(); });
}

main().catch((err: unknown) => {
  logger.error(`Notification worker failed to boot: ${(err as Error).message}`);
  process.exit(1);
});

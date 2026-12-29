import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from '../app.module.js';
import { GoogleCalendarWorkerRunner } from '../modules/google-calendar/google-calendar.worker.js';

/**
 * Long-running BullMQ worker process for Google Calendar two-way synchronization,
 * push-channel renewal, token refresh, and periodic reconciliation.
 */
const SCHEDULER_INTERVAL_MS = 60_000;

const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
const logger = app.get(Logger);
app.useLogger(logger);

const runner = app.get(GoogleCalendarWorkerRunner);
await runner.start();

let stopped = false;
let timer: NodeJS.Timeout | null = null;

const runTick = async () => {
  if (stopped) return;
  try {
    const res = await runner.runSchedulerTick();
    if (res.sweptJobs || res.queuedSyncs || res.queuedWatches || res.queuedRefreshes) {
      logger.log(
        `Google Calendar scheduler: swept=${res.sweptJobs} syncs=${res.queuedSyncs} watches=${res.queuedWatches} refreshes=${res.queuedRefreshes}`,
      );
    }
  } catch (err) {
    logger.error(`Google Calendar scheduler tick failed: ${err instanceof Error ? err.message : String(err)}`);
  }
};

await runTick();
timer = setInterval(() => void runTick(), SCHEDULER_INTERVAL_MS);

const shutdown = async (signal: string) => {
  if (stopped) return;
  stopped = true;
  logger.log(`Received ${signal}; shutting down Google Calendar worker.`);
  if (timer) clearInterval(timer);
  await runner.stop();
  await app.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

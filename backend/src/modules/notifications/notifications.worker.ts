import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, UnrecoverableError, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import type { Env } from '../../config/env.js';
import { AutomationService } from './automation.service.js';
import {
  NOTIFICATIONS_DISPATCH_QUEUE,
  NOTIFICATIONS_DLQ,
  type NotificationBullJobData,
} from './notification-events.service.js';
import { sanitizeNotificationError } from './providers/template-renderer.js';

/** Long-running BullMQ worker executing notification events, deliveries, retries, and dead-letter logging. */
@Injectable()
export class NotificationsWorkerRunner {
  private readonly logger = new Logger('NotificationsWorker');
  private connection: Redis | null = null;
  private worker: Worker<NotificationBullJobData> | null = null;
  private dlq: Queue | null = null;

  constructor(
    private readonly automation: AutomationService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async start(): Promise<void> {
    if (this.worker) return;
    this.connection = new Redis(this.config.get('REDIS_URL', { infer: true }), {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    });
    this.connection.on('error', (err: Error) => {
      this.logger.warn(`Notification BullMQ Redis error: ${err.message}`);
    });
    this.dlq = new Queue(NOTIFICATIONS_DLQ, { connection: this.connection });
    this.worker = new Worker<NotificationBullJobData>(
      NOTIFICATIONS_DISPATCH_QUEUE,
      (job) => this.handleJob(job),
      {
        connection: this.connection,
        concurrency: 5,
        limiter: { max: 20, duration: 1_000 },
      },
    );

    this.worker.on('failed', (job, err) => {
      if (!job) return;
      const maxAttempts = job.opts.attempts ?? 5;
      if (job.attemptsMade >= maxAttempts) {
        this.logger.error({
          event: 'notifications.job_dead',
          tenantId: job.data.tenantId,
          kind: job.data.kind,
          targetId: job.data.targetId,
          error: sanitizeNotificationError(err),
        });
        void this.dlq?.add('dead', { ...job.data, error: sanitizeNotificationError(err) }, { removeOnComplete: 500 }).catch(() => {});
      }
    });

    this.logger.log('Notifications BullMQ worker started.');
  }

  async stop(): Promise<void> {
    await this.worker?.close().catch(() => {});
    this.worker = null;
    await this.dlq?.close().catch(() => {});
    this.dlq = null;
    if (this.connection) {
      await this.connection.quit().catch(() => {});
      this.connection = null;
    }
    this.logger.log('Notifications BullMQ worker stopped.');
  }

  async runSweepTick(now = new Date()) {
    return this.automation.runSweepTick(now);
  }

  private async handleJob(job: Job<NotificationBullJobData>): Promise<void> {
    const { kind, tenantId, targetId } = job.data;
    if (kind === 'event') {
      await this.automation.processOutboxEvent(tenantId, targetId, new Date());
    } else if (kind === 'delivery') {
      const outcome = await this.automation.deliverById(tenantId, targetId, new Date());
      if (outcome.status === 'FAILED') {
        if (outcome.retryable === false) {
          throw new UnrecoverableError(`Notification delivery ${targetId} failed permanently`);
        }
        throw new Error(`Notification delivery ${targetId} failed`);
      }
    } else if (kind === 'reminder') {
      await this.automation.enqueueDueReminders(tenantId, new Date(), 50);
    }
  }
}

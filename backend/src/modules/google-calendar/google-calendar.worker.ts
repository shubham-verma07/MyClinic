import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UnrecoverableError, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import type { Env } from '../../config/env.js';
import { DbService } from '../../database/db.service.js';
import { NotificationEventsService } from '../notifications/notification-events.service.js';
import { GoogleApiError } from './google-calendar.client.js';
import {
  GOOGLE_OUTBOUND_QUEUE,
  GOOGLE_SYNC_QUEUE,
  GoogleCalendarQueueService,
  type CalendarBullJobData,
} from './google-calendar.queue.js';
import { GoogleCalendarSyncService } from './google-calendar-sync.service.js';
import { GoogleOAuthService } from './google-oauth.service.js';
import { sanitizeErrorMessage } from './recurrence.js';

const TOKEN_REFRESH_LEAD_MS = 10 * 60_000;
const WATCH_RENEW_LEAD_MS = 24 * 60 * 60_000;

/**
 * Executes durable Google Calendar sync jobs via BullMQ with quota-aware rate limits,
 * exponential backoff, terminal dead-letter handling, and periodic reconciliation.
 */
@Injectable()
export class GoogleCalendarWorkerRunner {
  private readonly logger = new Logger('GoogleCalendarWorker');
  private connection: Redis | null = null;
  private outboundWorker: Worker<CalendarBullJobData> | null = null;
  private syncWorker: Worker<CalendarBullJobData> | null = null;

  constructor(
    private readonly db: DbService,
    private readonly sync: GoogleCalendarSyncService,
    private readonly oauth: GoogleOAuthService,
    private readonly queue: GoogleCalendarQueueService,
    private readonly config: ConfigService<Env, true>,
    private readonly events: NotificationEventsService,
  ) {}

  async start(): Promise<void> {
    if (this.outboundWorker) return;
    this.connection = new Redis(this.config.get('REDIS_URL', { infer: true }), {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    });
    this.connection.on('error', (err: Error) => {
      this.logger.warn(`BullMQ worker Redis error: ${err.message}`);
    });

    this.outboundWorker = new Worker<CalendarBullJobData>(
      GOOGLE_OUTBOUND_QUEUE,
      (job) => this.handleJob(job),
      {
        connection: this.connection,
        concurrency: 5,
        limiter: { max: 10, duration: 1_000 },
      },
    );
    this.syncWorker = new Worker<CalendarBullJobData>(
      GOOGLE_SYNC_QUEUE,
      (job) => this.handleJob(job),
      {
        connection: this.connection,
        concurrency: 3,
        limiter: { max: 5, duration: 1_000 },
      },
    );

    const onFailed = (job: Job<CalendarBullJobData> | undefined, err: Error) => {
      if (!job) return;
      const maxAttempts = job.opts.attempts ?? 5;
      const isTerminal = err instanceof UnrecoverableError || job.attemptsMade >= maxAttempts;
      if (isTerminal) {
        this.logger.error({
          event: 'google_calendar.job_dead',
          tenantId: job.data.tenantId,
          doctorProfileId: job.data.doctorProfileId,
          syncJobId: job.data.syncJobId,
          jobType: job.data.jobType,
          error: sanitizeErrorMessage(err),
        });
        void this.queue.sendToDlq(job.data, sanitizeErrorMessage(err));
      }
    };

    this.outboundWorker.on('failed', onFailed);
    this.syncWorker.on('failed', onFailed);
    this.logger.log('Google Calendar BullMQ workers started.');
  }

  async stop(): Promise<void> {
    await Promise.allSettled([
      this.outboundWorker?.close(),
      this.syncWorker?.close(),
    ]);
    this.outboundWorker = null;
    this.syncWorker = null;
    if (this.connection) {
      await this.connection.quit().catch(() => {});
      this.connection = null;
    }
    this.logger.log('Google Calendar BullMQ workers stopped.');
  }

  /**
   * Processes one sync job idempotently, updating the Postgres `calendar_sync_jobs` ledger
   * and classifying non-retryable auth errors so BullMQ does not thrash revoked tokens.
   */
  async processJobData(data: CalendarBullJobData, attemptNumber = 1, maxAttempts = 5): Promise<void> {
    const now = new Date();
    const marked = await this.db.tenant({ tenantId: data.tenantId, userId: '' }, (tx) =>
      tx.calendarSyncJob.updateMany({
        where: { id: data.syncJobId, tenantId: data.tenantId, status: { in: ['QUEUED', 'FAILED', 'PROCESSING'] } },
        data: { status: 'PROCESSING', attempts: attemptNumber, startedAt: now },
      }),
    );
    if (marked.count === 0) return;

    try {
      switch (data.jobType) {
        case 'EVENT_CREATE':
        case 'EVENT_UPDATE':
          if (!data.appointmentId) throw new UnrecoverableError('Missing appointmentId');
          await this.sync.syncAppointmentUpsert(data.tenantId, data.appointmentId, data.syncJobId);
          break;
        case 'EVENT_CANCEL':
          if (!data.appointmentId) throw new UnrecoverableError('Missing appointmentId');
          await this.sync.syncAppointmentCancel(data.tenantId, data.appointmentId, data.syncJobId);
          break;
        case 'EXTERNAL_SYNC':
          await this.sync.syncExternalEvents(data.tenantId, data.doctorProfileId, data.mode ?? 'incremental', data.syncJobId);
          break;
        case 'FULL_RECONCILE':
          await this.sync.syncExternalEvents(data.tenantId, data.doctorProfileId, 'full', data.syncJobId);
          break;
        case 'WATCH_RENEW':
          await this.sync.ensureWatchChannel(data.tenantId, data.doctorProfileId, false);
          break;
        case 'TOKEN_REFRESH':
          if (data.integrationId) {
            await this.oauth.getValidAccessToken(data.tenantId, data.integrationId, { forceRefresh: true });
          }
          break;
        case 'CONFLICT_DETECT':
          await this.sync.detectConflictsForDoctor(data.tenantId, data.doctorProfileId);
          break;
      }

      await this.db.tenant({ tenantId: data.tenantId, userId: '' }, (tx) =>
        tx.calendarSyncJob.updateMany({
          where: { id: data.syncJobId, tenantId: data.tenantId },
          data: { status: 'COMPLETED', completedAt: new Date(), lastError: null },
        }),
      );
    } catch (err) {
      const safeErr = sanitizeErrorMessage(err);
      const unrecoverable = err instanceof UnrecoverableError
        || (err instanceof GoogleApiError && (err.isPermissionRevoked || err.isAuthExpired) && data.jobType !== 'TOKEN_REFRESH');
      const terminal = unrecoverable || attemptNumber >= maxAttempts;

      await this.db.tenant({ tenantId: data.tenantId, userId: '' }, async (tx) => {
        await tx.calendarSyncJob.updateMany({
          where: { id: data.syncJobId, tenantId: data.tenantId },
          data: {
            status: terminal ? 'DEAD' : 'FAILED',
            lastError: safeErr,
            ...(terminal ? { completedAt: new Date() } : {}),
          },
        });
        if (terminal) {
          await this.events.emitInTx(tx, {
            tenantId: data.tenantId,
            eventType: 'calendar.sync_failed',
            dedupeKey: `cal-sync-dead:${data.syncJobId}`,
            doctorProfileId: data.doctorProfileId,
            appointmentId: data.appointmentId ?? undefined,
            metadata: { syncJobId: data.syncJobId, jobType: data.jobType },
          });
        }
      });

      if (unrecoverable && !(err instanceof UnrecoverableError)) {
        throw new UnrecoverableError(safeErr);
      }
      throw err;
    }
  }

  /**
   * Periodic maintenance tick:
   * 1. Sweeps Postgres `QUEUED` jobs whose BullMQ push failed during a transient outage.
   * 2. Enqueues periodic incremental syncs for connected auto-sync doctors.
   * 3. Renews expiring watch channels (within 24h of expiry).
   * 4. Refreshes expiring access tokens (within 10m of expiry).
   */
  async runSchedulerTick(now = new Date()): Promise<{
    sweptJobs: number;
    queuedSyncs: number;
    queuedWatches: number;
    queuedRefreshes: number;
  }> {
    const sweptJobs = await this.queue.sweepPendingJobs();
    const intervalSec = this.config.get('GOOGLE_SYNC_INTERVAL_SECONDS', { infer: true });
    const bucket = Math.floor(now.getTime() / (intervalSec * 1000));
    const watchCutoff = new Date(now.getTime() + WATCH_RENEW_LEAD_MS);
    const tokenCutoff = new Date(now.getTime() + TOKEN_REFRESH_LEAD_MS);

    let queuedSyncs = 0;
    let queuedWatches = 0;
    let queuedRefreshes = 0;

    const clinics = await this.db.platform('', (tx) => tx.clinic.findMany({ select: { id: true } }));
    for (const { id: tenantId } of clinics) {
      const accounts = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
        tx.googleCalendarAccount.findMany({
          where: { tenantId, status: { in: ['CONNECTED', 'ERROR'] }, autoSyncEnabled: true },
          select: {
            id: true,
            status: true,
            doctorProfileId: true,
            calendarId: true,
            accessTokenExpiresAt: true,
            lastSyncAt: true,
            watchChannels: {
              where: { isActive: true },
              orderBy: { expiresAt: 'desc' },
              take: 1,
              select: { expiresAt: true },
            },
          },
        }),
      );

      for (const a of accounts) {
        const dueForSync = !a.lastSyncAt || now.getTime() - a.lastSyncAt.getTime() >= intervalSec * 1000;
        if (dueForSync) {
          await this.queue.enqueue({
            tenantId,
            doctorProfileId: a.doctorProfileId,
            integrationId: a.id,
            jobType: 'EXTERNAL_SYNC',
            mode: 'incremental',
            dedupeKey: `reconcile:${a.id}:${bucket}`,
          });
          queuedSyncs += 1;
        }

        const webhookConfigured = Boolean(this.config.get('GOOGLE_WEBHOOK_BASE_URL', { infer: true }));
        const activeWatch = a.watchChannels[0];
        if (webhookConfigured && a.status === 'CONNECTED' && (!activeWatch || activeWatch.expiresAt <= watchCutoff)) {
          await this.queue.enqueue({
            tenantId,
            doctorProfileId: a.doctorProfileId,
            integrationId: a.id,
            jobType: 'WATCH_RENEW',
            dedupeKey: `watch:${a.id}:${Math.floor(now.getTime() / (6 * 60 * 60_000))}`,
          });
          queuedWatches += 1;
        }

        if (a.accessTokenExpiresAt && a.accessTokenExpiresAt <= tokenCutoff) {
          await this.queue.enqueue({
            tenantId,
            doctorProfileId: a.doctorProfileId,
            integrationId: a.id,
            jobType: 'TOKEN_REFRESH',
            dedupeKey: `refresh:${a.id}:${Math.floor(now.getTime() / (5 * 60_000))}`,
          });
          queuedRefreshes += 1;
        }
      }
    }

    return { sweptJobs, queuedSyncs, queuedWatches, queuedRefreshes };
  }

  private handleJob(job: Job<CalendarBullJobData>): Promise<void> {
    const attemptNumber = job.attemptsMade + 1;
    const maxAttempts = job.opts.attempts ?? 5;
    return this.processJobData(job.data, attemptNumber, maxAttempts);
  }
}

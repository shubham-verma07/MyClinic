import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { Env } from '../../config/env.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { CalendarJobType, CalendarSyncDirection } from '../../generated/prisma/enums.js';
import type { AppointmentEventType } from '../notifications/outbox.service.js';

export const GOOGLE_OUTBOUND_QUEUE = 'google-calendar-outbound';
export const GOOGLE_SYNC_QUEUE = 'google-calendar-sync';
export const GOOGLE_DLQ_QUEUE = 'google-calendar-dlq';

export interface CalendarBullJobData {
  syncJobId: string;
  tenantId: string;
  doctorProfileId: string;
  integrationId?: string | null;
  appointmentId?: string | null;
  jobType: CalendarJobType;
  mode?: 'incremental' | 'full';
}

const JOB_DIRECTION: Record<CalendarJobType, CalendarSyncDirection> = {
  EVENT_CREATE: 'OUTBOUND',
  EVENT_UPDATE: 'OUTBOUND',
  EVENT_CANCEL: 'OUTBOUND',
  EXTERNAL_SYNC: 'INBOUND',
  FULL_RECONCILE: 'FULL',
  WATCH_RENEW: 'WATCH_RENEW',
  TOKEN_REFRESH: 'TOKEN_REFRESH',
  CONFLICT_DETECT: 'INBOUND',
};

const OUTBOUND_TYPES: ReadonlySet<CalendarJobType> = new Set([
  'EVENT_CREATE',
  'EVENT_UPDATE',
  'EVENT_CANCEL',
]);

export function mapAppointmentEventToJobType(eventType: AppointmentEventType): CalendarJobType | null {
  switch (eventType) {
    case 'appointment.approved':
      return 'EVENT_CREATE';
    case 'appointment.rescheduled':
      return 'EVENT_UPDATE';
    case 'appointment.cancelled':
      return 'EVENT_CANCEL';
    default:
      // Completed preserves event history; pending/rejected/expired never create confirmed events.
      return null;
  }
}

/**
 * Coordinates durable PostgreSQL `calendar_sync_jobs` records with BullMQ queues.
 * Appointment transactions write the DB row atomically (zero network I/O in tx),
 * then `dispatchQueuedJob` pushes to BullMQ best-effort; a periodic sweeper recovers
 * any job whose Redis push was interrupted.
 */
@Injectable()
export class GoogleCalendarQueueService implements OnModuleDestroy {
  private readonly logger = new Logger('GoogleCalendarQueue');
  private connection: Redis | null = null;
  private outboundQueue: Queue<CalendarBullJobData> | null = null;
  private syncQueue: Queue<CalendarBullJobData> | null = null;
  private dlqQueue: Queue<CalendarBullJobData & { error: string; failedAt: string }> | null = null;

  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private ensureQueues() {
    if (!this.connection) {
      this.connection = new Redis(this.config.get('REDIS_URL', { infer: true }), {
        // BullMQ requires maxRetriesPerRequest: null on worker/queue connections.
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
      });
      this.connection.on('error', (err: Error) => {
        this.logger.warn(`BullMQ Redis error: ${err.message}`);
      });
      this.outboundQueue = new Queue<CalendarBullJobData>(GOOGLE_OUTBOUND_QUEUE, {
        connection: this.connection,
        defaultJobOptions: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: { count: 200 },
          removeOnFail: { count: 500 },
        },
      });
      this.syncQueue = new Queue<CalendarBullJobData>(GOOGLE_SYNC_QUEUE, {
        connection: this.connection,
        defaultJobOptions: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 10_000 },
          removeOnComplete: { count: 200 },
          removeOnFail: { count: 500 },
        },
      });
      this.dlqQueue = new Queue(GOOGLE_DLQ_QUEUE, {
        connection: this.connection,
        defaultJobOptions: { removeOnComplete: false, removeOnFail: false },
      });
    }
    return {
      outboundQueue: this.outboundQueue!,
      syncQueue: this.syncQueue!,
      dlqQueue: this.dlqQueue!,
    };
  }

  /** Called inside an appointment transaction to record an idempotent outbound sync job. */
  async enqueueInTx(
    tx: Tx,
    input: {
      tenantId: string;
      doctorProfileId: string;
      appointmentId?: string | null;
      jobType: CalendarJobType;
      dedupeKey: string;
      payload?: Record<string, string | boolean | number | null>;
    },
  ): Promise<string | null> {
    const account = await tx.googleCalendarAccount.findUnique({
      where: { tenantId_doctorProfileId: { tenantId: input.tenantId, doctorProfileId: input.doctorProfileId } },
      select: { id: true, status: true, autoSyncEnabled: true },
    });
    if (!account || account.status === 'DISCONNECTED' || account.status === 'PERMISSION_REVOKED') {
      return null;
    }
    if (!account.autoSyncEnabled && input.jobType !== 'EVENT_CANCEL') {
      return null;
    }

    const existing = await tx.calendarSyncJob.findUnique({
      where: { tenantId_dedupeKey: { tenantId: input.tenantId, dedupeKey: input.dedupeKey } },
      select: { id: true },
    });
    if (existing) return existing.id;

    const created = await tx.calendarSyncJob.create({
      data: {
        tenantId: input.tenantId,
        integrationId: account.id,
        doctorProfileId: input.doctorProfileId,
        appointmentId: input.appointmentId ?? null,
        jobType: input.jobType,
        direction: JOB_DIRECTION[input.jobType],
        dedupeKey: input.dedupeKey,
        status: 'QUEUED',
        payload: (input.payload ?? {}) as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    return created.id;
  }

  /** Creates a Postgres job row and pushes it to BullMQ immediately. */
  async enqueue(input: {
    tenantId: string;
    doctorProfileId: string;
    integrationId?: string | null;
    appointmentId?: string | null;
    jobType: CalendarJobType;
    dedupeKey: string;
    mode?: 'incremental' | 'full';
    payload?: Record<string, string | boolean | number | null>;
  }): Promise<{ jobId: string; status: 'QUEUED' }> {
    const job = await this.db.tenant({ tenantId: input.tenantId, userId: '' }, async (tx) => {
      const existing = await tx.calendarSyncJob.findUnique({
        where: { tenantId_dedupeKey: { tenantId: input.tenantId, dedupeKey: input.dedupeKey } },
        select: { id: true, integrationId: true, status: true },
      });
      if (existing) return existing;

      const integrationId = input.integrationId ?? (await tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId: input.tenantId, doctorProfileId: input.doctorProfileId } },
        select: { id: true },
      }))?.id ?? null;

      return tx.calendarSyncJob.create({
        data: {
          tenantId: input.tenantId,
          integrationId,
          doctorProfileId: input.doctorProfileId,
          appointmentId: input.appointmentId ?? null,
          jobType: input.jobType,
          direction: JOB_DIRECTION[input.jobType],
          dedupeKey: input.dedupeKey,
          status: 'QUEUED',
          payload: {
            ...input.payload,
            ...(input.mode ? { mode: input.mode } : {}),
          } as Prisma.InputJsonValue,
        },
        select: { id: true, integrationId: true, status: true },
      });
    });

    await this.dispatchToBullMq({
      syncJobId: job.id,
      tenantId: input.tenantId,
      doctorProfileId: input.doctorProfileId,
      integrationId: job.integrationId,
      appointmentId: input.appointmentId ?? null,
      jobType: input.jobType,
      mode: input.mode,
    }).catch((err) => {
      this.logger.warn(`Deferred BullMQ dispatch for job ${job.id}: ${err instanceof Error ? err.message : String(err)}`);
    });

    return { jobId: job.id, status: 'QUEUED' };
  }

  /** Pushes an already-persisted DB job to its matching BullMQ queue idempotently. */
  async dispatchToBullMq(data: CalendarBullJobData): Promise<void> {
    const { outboundQueue, syncQueue } = this.ensureQueues();
    const queue = OUTBOUND_TYPES.has(data.jobType) ? outboundQueue : syncQueue;
    await queue.add(data.jobType, data, { jobId: data.syncJobId });
    await this.db.tenant({ tenantId: data.tenantId, userId: '' }, (tx) =>
      tx.calendarSyncJob.updateMany({
        where: { id: data.syncJobId, tenantId: data.tenantId, bullmqJobId: null },
        data: { bullmqJobId: data.syncJobId },
      }),
    );
  }

  async sendToDlq(data: CalendarBullJobData, error: string): Promise<void> {
    try {
      const { dlqQueue } = this.ensureQueues();
      await dlqQueue.add(
        data.jobType,
        { ...data, error: error.slice(0, 500), failedAt: new Date().toISOString() },
        { jobId: `dlq-${data.syncJobId}` },
      );
    } catch (err) {
      this.logger.error(`Failed pushing job ${data.syncJobId} to DLQ: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Re-enqueues any Postgres `QUEUED` jobs whose BullMQ dispatch failed (e.g. Redis outage),
   * and converts due `INTERNAL` appointment outbox events into calendar sync jobs if missed.
   */
  async sweepPendingJobs(): Promise<number> {
    let dispatched = 0;
    const clinics = await this.db.platform('', (tx) => tx.clinic.findMany({ select: { id: true } }));
    for (const { id: tenantId } of clinics) {
      const jobs = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
        tx.calendarSyncJob.findMany({
          where: { tenantId, status: 'QUEUED', bullmqJobId: null },
          orderBy: { createdAt: 'asc' },
          take: 50,
          select: {
            id: true,
            integrationId: true,
            doctorProfileId: true,
            appointmentId: true,
            jobType: true,
            payload: true,
          },
        }),
      );
      for (const j of jobs) {
        const mode = (j.payload as { mode?: 'incremental' | 'full' } | null)?.mode;
        await this.dispatchToBullMq({
          syncJobId: j.id,
          tenantId,
          doctorProfileId: j.doctorProfileId,
          integrationId: j.integrationId,
          appointmentId: j.appointmentId,
          jobType: j.jobType,
          mode,
        });
        dispatched += 1;
      }
    }
    return dispatched;
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled([
      this.outboundQueue?.close(),
      this.syncQueue?.close(),
      this.dlqQueue?.close(),
    ]);
    this.outboundQueue = null;
    this.syncQueue = null;
    this.dlqQueue = null;
    if (this.connection) {
      await this.connection.quit().catch(() => {});
      this.connection = null;
    }
  }
}

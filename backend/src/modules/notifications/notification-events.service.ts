import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { Env } from '../../config/env.js';
import type { Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { NotificationEventType } from './notification-events.js';

export const NOTIFY_OUTBOX_CHANNEL = 'NOTIFY_EVENT';
export const NOTIFICATIONS_DISPATCH_QUEUE = 'notifications-dispatch';
export const NOTIFICATIONS_REMINDERS_QUEUE = 'notifications-reminders';
export const NOTIFICATIONS_DLQ = 'notifications-dlq';

export interface NotificationBullJobData {
  kind: 'event' | 'delivery' | 'reminder';
  tenantId: string;
  targetId: string;
  eventType?: string;
}

export interface DomainEventInput {
  tenantId: string;
  eventType: NotificationEventType;
  dedupeKey: string;
  appointmentId?: string;
  doctorProfileId?: string;
  branchId?: string;
  patientId?: string;
  /** Non-sensitive metadata only (IDs, numbers, status codes). Never clinical notes or raw phone/email. */
  metadata?: Record<string, string | number | boolean | null | undefined>;
  runAt?: Date;
}

/**
 * Lightweight, dependency-minimal event emitter writing idempotently into the
 * existing `notification_jobs` transactional outbox (`channel = 'NOTIFY_EVENT'`).
 * Safe to inject into Appointments, Scheduling, Google Calendar, and Auth modules
 * with zero circular dependencies.
 */
@Injectable()
export class NotificationEventsService {
  private readonly logger = new Logger('NotificationEvents');
  private connection: Redis | null = null;
  private dispatchQueue: Queue<NotificationBullJobData> | null = null;

  constructor(private readonly config: ConfigService<Env, true>) {}

  /** Writes one idempotent NOTIFY_EVENT row inside the caller's database transaction. */
  async emitInTx(tx: Tx, input: DomainEventInput): Promise<string> {
    const cleanMeta: Record<string, string | number | boolean | null> = {};
    if (input.metadata) {
      for (const [k, v] of Object.entries(input.metadata)) {
        if (v !== undefined) cleanMeta[k] = v;
      }
    }
    const payload: Prisma.InputJsonObject = {
      ...cleanMeta,
      eventType: input.eventType,
      ...(input.appointmentId ? { appointmentId: input.appointmentId } : {}),
      ...(input.doctorProfileId ? { doctorProfileId: input.doctorProfileId } : {}),
      ...(input.branchId ? { branchId: input.branchId } : {}),
      ...(input.patientId ? { patientId: input.patientId } : {}),
    };

    const existing = await tx.notificationJob.findUnique({
      where: { tenantId_dedupeKey: { tenantId: input.tenantId, dedupeKey: input.dedupeKey } },
      select: { id: true },
    });
    if (existing) return existing.id;

    const created = await tx.notificationJob.create({
      data: {
        tenantId: input.tenantId,
        channel: NOTIFY_OUTBOX_CHANNEL,
        template: input.eventType,
        eventType: input.eventType,
        dedupeKey: input.dedupeKey,
        payload,
        ...(input.runAt ? { runAt: input.runAt } : {}),
      },
      select: { id: true },
    });
    return created.id;
  }

  /** Best-effort post-commit wake-up into BullMQ. Postgres remains the source of truth if Redis is down. */
  kickEvent(tenantId: string, outboxJobId: string, eventType: string): void {
    void this.enqueueBull({ kind: 'event', tenantId, targetId: outboxJobId, eventType }, `evt:${outboxJobId}`);
  }

  kickDelivery(tenantId: string, deliveryId: string, delayMs = 0): void {
    void this.enqueueBull({ kind: 'delivery', tenantId, targetId: deliveryId }, `del:${deliveryId}`, delayMs);
  }

  private async enqueueBull(data: NotificationBullJobData, jobId: string, delayMs = 0): Promise<void> {
    try {
      const queue = this.getQueue();
      await queue.add(data.kind, data, {
        jobId: jobId.replaceAll(':', '-'),
        ...(delayMs > 0 ? { delay: delayMs } : {}),
        attempts: 5,
        backoff: { type: 'exponential', delay: 15_000 },
        removeOnComplete: 500,
        removeOnFail: 1_000,
      });
    } catch (err) {
      // Never fail HTTP commits on Redis hiccups; notification-worker sweeps Postgres outbox rows.
      this.logger.warn(`Failed to kick notification BullMQ job (${data.kind}): ${(err as Error).message}`);
    }
  }

  private getQueue(): Queue<NotificationBullJobData> {
    if (!this.dispatchQueue) {
      this.connection = new Redis(this.config.get('REDIS_URL', { infer: true }), {
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
        lazyConnect: true,
      });
      this.connection.on('error', () => {
        // Logged by enqueue caller when unreachable.
      });
      this.dispatchQueue = new Queue<NotificationBullJobData>(NOTIFICATIONS_DISPATCH_QUEUE, {
        connection: this.connection,
      });
    }
    return this.dispatchQueue;
  }

  async close(): Promise<void> {
    if (this.dispatchQueue) {
      await this.dispatchQueue.close().catch(() => {});
      this.dispatchQueue = null;
    }
    if (this.connection) {
      await this.connection.quit().catch(() => {});
      this.connection = null;
    }
  }
}

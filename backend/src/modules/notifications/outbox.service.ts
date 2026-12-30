import { Injectable } from '@nestjs/common';
import type { Tx } from '../../database/db.service.js';
import type { NotificationOutbox } from './notification.port.js';

export const APPOINTMENT_EVENT_TYPES = [
  'appointment.created',
  'appointment.pending_approval',
  'appointment.approved',
  'appointment.rejected',
  'appointment.reschedule_requested',
  'appointment.rescheduled',
  'appointment.date_changed',
  'appointment.time_changed',
  'appointment.doctor_changed',
  'appointment.branch_changed',
  'appointment.status_changed',
  'appointment.cancelled',
  'appointment.expired',
  'appointment.completed',
  'appointment.no_show',
] as const;

export type AppointmentEventType = (typeof APPOINTMENT_EVENT_TYPES)[number];

export interface AppointmentOutboxEvent {
  tenantId: string;
  appointmentId: string;
  statusLogId: string;
  eventType: AppointmentEventType;
  /** IDs and non-sensitive metadata only; never include raw phone numbers or clinical notes. */
  metadata?: Record<string, string>;
  runAt?: Date;
}

@Injectable()
export class OutboxService implements NotificationOutbox {
  async enqueue(
    tx: Tx,
    job: {
      tenantId: string;
      channel: 'WHATSAPP';
      template: string;
      payload: Record<string, string>;
      dedupeKey: string;
      runAt?: Date;
    },
  ): Promise<void> {
    await tx.notificationJob.createMany({
      data: [
        {
          tenantId: job.tenantId,
          channel: job.channel,
          template: job.template,
          eventType: job.template,
          payload: job.payload,
          dedupeKey: job.dedupeKey,
          ...(job.runAt ? { runAt: job.runAt } : {}),
        },
      ],
      skipDuplicates: true,
    });
  }

  /** Enqueues idempotent INTERNAL and Phase 6 NOTIFY_EVENT outbox rows for an appointment transition. */
  async enqueueAppointmentEvent(tx: Tx, event: AppointmentOutboxEvent): Promise<void> {
    const dedupeKey = `${event.appointmentId}:${event.eventType}:${event.statusLogId}`;
    const payload = {
      ...event.metadata,
      appointmentId: event.appointmentId,
      statusLogId: event.statusLogId,
      eventType: event.eventType,
    };
    const canonicalEvent = event.eventType === 'appointment.approved'
      ? 'appointment.confirmed'
      : event.eventType === 'appointment.created'
        ? 'appointment.requested'
        : event.eventType;
    await tx.notificationJob.createMany({
      data: [
        {
          tenantId: event.tenantId,
          channel: 'INTERNAL',
          template: event.eventType,
          eventType: event.eventType,
          dedupeKey,
          payload,
          ...(event.runAt ? { runAt: event.runAt } : {}),
        },
        {
          tenantId: event.tenantId,
          channel: 'NOTIFY_EVENT',
          template: canonicalEvent,
          eventType: canonicalEvent,
          dedupeKey: `notify:${dedupeKey}`,
          payload: { ...payload, eventType: canonicalEvent },
          ...(event.runAt ? { runAt: event.runAt } : {}),
        },
      ],
      skipDuplicates: true,
    });
  }
}

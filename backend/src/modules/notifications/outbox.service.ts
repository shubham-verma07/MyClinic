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

  /** Enqueues one idempotent INTERNAL outbox event row for an appointment transition. */
  async enqueueAppointmentEvent(tx: Tx, event: AppointmentOutboxEvent): Promise<void> {
    const dedupeKey = `${event.appointmentId}:${event.eventType}:${event.statusLogId}`;
    await tx.notificationJob.createMany({
      data: [
        {
          tenantId: event.tenantId,
          channel: 'INTERNAL',
          template: event.eventType,
          eventType: event.eventType,
          dedupeKey,
          payload: {
            ...event.metadata,
            appointmentId: event.appointmentId,
            statusLogId: event.statusLogId,
            eventType: event.eventType,
          },
          ...(event.runAt ? { runAt: event.runAt } : {}),
        },
      ],
      skipDuplicates: true,
    });
  }
}

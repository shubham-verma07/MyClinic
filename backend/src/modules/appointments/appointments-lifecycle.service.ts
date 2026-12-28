import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AppointmentStatus } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../notifications/outbox.service.js';
import { AvailabilityService } from '../scheduling/availability.service.js';
import { conflictOf, planDay } from '../scheduling/engine.js';
import { loadRules, lockDoctor, timezoneOf } from '../scheduling/rules.js';
import { localDay } from '../scheduling/time.js';
import {
  actorAccessOf, appointmentScopeWhere, canApprove, canManage, type AppointmentActorAccess,
} from './appointment-visibility.js';
import type { RejectAppointmentDto } from './appointments.dto.js';
import { APPOINTMENT_TRANSITIONS } from './appointments.port.js';
import { formatListRow, listSelect, type ListRow } from './appointments.service.js';
import { IdempotencyService } from './idempotency.service.js';

type ApproveResult = { expired: true } | ReturnType<typeof formatListRow>;

function assertTransition(from: AppointmentStatus, to: AppointmentStatus): void {
  if (!APPOINTMENT_TRANSITIONS[from].includes(to)) {
    throw AppError.conflict('INVALID_TRANSITION', `Cannot transition appointment from ${from} to ${to}.`);
  }
}

@Injectable()
export class AppointmentsLifecycleService {
  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly availabilityService: AvailabilityService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async approve(ctx: ClinicContext, id: string, idempotencyKey?: string) {
    const cipher = await this.crypto.forTenant(ctx);
    const { body } = await this.db.tenant(ctx, async (tx) => {
      // Authorize before reading idempotency_records so unauthorized callers cannot replay or probe keys.
      const access = await actorAccessOf(tx, ctx);
      const initial = await tx.appointment.findFirst({
        where: { AND: [{ id, tenantId: ctx.tenantId }, appointmentScopeWhere(access)] },
        select: { id: true, doctorProfile: { select: { membershipId: true } } },
      });
      if (!initial) throw AppError.notFound('Appointment');
      if (!canApprove(access, initial.doctorProfile.membershipId)) {
        throw AppError.forbidden('APPROVAL_FORBIDDEN', 'You do not have permission to decide this appointment.');
      }

      return this.idempotency.run<ApproveResult>(tx, ctx.tenantId, 'appointments.approve', idempotencyKey, { id }, async () => {
        const row = await this.lockAndRead(tx, ctx, access, id);
        if (!canApprove(access, row.doctorProfile.membershipId)) {
          throw AppError.forbidden('APPROVAL_FORBIDDEN', 'You do not have permission to decide this appointment.');
        }
        if (row.status !== 'PENDING_APPROVAL') {
          throw AppError.conflict('INVALID_TRANSITION', `Cannot approve an appointment in status ${row.status}.`);
        }

        const now = new Date();
        if (row.approvalExpiresAt && row.approvalExpiresAt <= now) {
          await this.expireInline(tx, ctx, row, 'Approval window expired before approval.', { trigger: 'approve' });
          // Return instead of throwing so the inline EXPIRED transition commits.
          return { statusCode: 409, body: { expired: true as const } };
        }

        const durationMinutes = Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / 60_000);
        try {
          await this.availabilityService.assertFree(tx, ctx.tenantId, {
            doctorId: row.doctorProfile.id,
            branchId: row.branch.id,
            startsAt: row.startsAt,
            durationMinutes,
            excludeAppointmentId: row.id,
          });
        } catch (e) {
          if (e instanceof AppError && e.code === 'SLOT_TAKEN') {
            const conflict = await this.describeSlotConflict(tx, ctx.tenantId, row);
            throw AppError.conflict('SLOT_CONFLICT', conflict.message, { reason: conflict.reason });
          }
          throw e;
        }

        assertTransition(row.status, 'CONFIRMED');
        const updated = await tx.appointment.update({
          where: { id: row.id },
          data: {
            status: 'CONFIRMED',
            decidedBy: ctx.membershipId,
            decidedAt: now,
            approvalExpiresAt: null,
          },
          select: listSelect,
        });

        const statusLog = await tx.appointmentStatusLog.create({
          data: {
            tenantId: ctx.tenantId,
            appointmentId: row.id,
            fromStatus: row.status,
            toStatus: 'CONFIRMED',
            actorType: 'USER',
            actorId: ctx.userId,
            actorName: ctx.name,
            metadata: {},
          },
        });
        await this.outbox.enqueueAppointmentEvent(tx, {
          tenantId: ctx.tenantId,
          appointmentId: row.id,
          statusLogId: statusLog.id,
          eventType: 'appointment.approved',
          metadata: {
            branchId: updated.branch.id,
            doctorProfileId: updated.doctorProfile.id,
            appointmentNumber: updated.appointmentNumber,
            status: 'CONFIRMED',
            fromStatus: row.status,
          },
        });
        await this.audit.record(tx, ctx, {
          action: 'appointment.approved',
          entityType: 'appointment',
          entityId: row.id,
          tenantId: ctx.tenantId,
          metadata: {
            appointmentNumber: updated.appointmentNumber,
            fromStatus: row.status,
            toStatus: 'CONFIRMED',
          },
        });

        return { statusCode: 200, body: formatListRow(updated, cipher, access) };
      });
    });

    if ('expired' in body && body.expired) {
      throw AppError.conflict('APPOINTMENT_EXPIRED', 'This appointment approval window has expired.');
    }
    return body;
  }

  async reject(ctx: ClinicContext, id: string, dto: RejectAppointmentDto) {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const row = await this.lockAndRead(tx, ctx, access, id);
      if (!canApprove(access, row.doctorProfile.membershipId)) {
        throw AppError.forbidden('APPROVAL_FORBIDDEN', 'You do not have permission to decide this appointment.');
      }

      const now = new Date();
      if (row.status === 'PENDING_APPROVAL') {
        assertTransition(row.status, 'REJECTED');
        const updated = await tx.appointment.update({
          where: { id: row.id },
          data: {
            status: 'REJECTED',
            approvalExpiresAt: null,
            decidedBy: ctx.membershipId,
            decidedAt: now,
            decisionReason: dto.reason,
          },
          select: listSelect,
        });
        await tx.appointmentHold.deleteMany({
          where: { tenantId: ctx.tenantId, appointmentId: row.id },
        });
        const statusLog = await tx.appointmentStatusLog.create({
          data: {
            tenantId: ctx.tenantId,
            appointmentId: row.id,
            fromStatus: row.status,
            toStatus: 'REJECTED',
            actorType: 'USER',
            actorId: ctx.userId,
            actorName: ctx.name,
            reason: dto.reason,
            metadata: {},
          },
        });
        await this.outbox.enqueueAppointmentEvent(tx, {
          tenantId: ctx.tenantId,
          appointmentId: row.id,
          statusLogId: statusLog.id,
          eventType: 'appointment.rejected',
          metadata: {
            branchId: updated.branch.id,
            doctorProfileId: updated.doctorProfile.id,
            appointmentNumber: updated.appointmentNumber,
            status: 'REJECTED',
            fromStatus: row.status,
          },
        });
        await this.audit.record(tx, ctx, {
          action: 'appointment.rejected',
          entityType: 'appointment',
          entityId: row.id,
          tenantId: ctx.tenantId,
          metadata: {
            appointmentNumber: updated.appointmentNumber,
            fromStatus: row.status,
            toStatus: 'REJECTED',
          },
        });
        return formatListRow(updated, cipher, access);
      }

      if (row.status === 'RESCHEDULE_REQUESTED') {
        const req = await tx.appointmentRescheduleRequest.findFirst({
          where: { tenantId: ctx.tenantId, appointmentId: row.id, status: 'PENDING' },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        });
        if (!req) {
          throw AppError.conflict('RESCHEDULE_REQUEST_MISSING', 'No pending reschedule request found for this appointment.');
        }

        await tx.appointmentRescheduleRequest.update({
          where: { id: req.id },
          data: {
            status: 'REJECTED',
            decidedBy: ctx.membershipId,
            decidedAt: now,
            decisionNote: dto.reason,
          },
        });
        if (req.holdId) {
          await this.availabilityService.releaseHold(tx, ctx.tenantId, req.holdId);
        }

        if (req.previousStatus !== 'CONFIRMED' && req.previousStatus !== 'PENDING_APPROVAL') {
          throw AppError.conflict(
            'INVALID_TRANSITION',
            `Cannot restore appointment to invalid previous status ${req.previousStatus}.`,
          );
        }

        if (req.previousStatus === 'PENDING_APPROVAL' && row.approvalExpiresAt && row.approvalExpiresAt <= now) {
          const expired = await this.expireInline(
            tx,
            ctx,
            row,
            'Approval window expired while reschedule request was rejected.',
            { rescheduleRequestId: req.id, previousStatus: req.previousStatus, action: 'reschedule_rejected' },
          );
          return formatListRow(expired, cipher, access);
        }

        const nextStatus = req.previousStatus;
        assertTransition(row.status, nextStatus);
        const updated = await tx.appointment.update({
          where: { id: row.id },
          data: { status: nextStatus },
          select: listSelect,
        });
        const statusLog = await tx.appointmentStatusLog.create({
          data: {
            tenantId: ctx.tenantId,
            appointmentId: row.id,
            fromStatus: row.status,
            toStatus: nextStatus,
            actorType: 'USER',
            actorId: ctx.userId,
            actorName: ctx.name,
            reason: dto.reason,
            metadata: { rescheduleRequestId: req.id, action: 'reschedule_rejected' },
          },
        });
        await this.outbox.enqueueAppointmentEvent(tx, {
          tenantId: ctx.tenantId,
          appointmentId: row.id,
          statusLogId: statusLog.id,
          eventType: 'appointment.rejected',
          metadata: {
            branchId: updated.branch.id,
            doctorProfileId: updated.doctorProfile.id,
            appointmentNumber: updated.appointmentNumber,
            status: nextStatus,
            fromStatus: row.status,
            rescheduleRequestId: req.id,
          },
        });
        await this.audit.record(tx, ctx, {
          action: 'appointment.rejected',
          entityType: 'appointment',
          entityId: row.id,
          tenantId: ctx.tenantId,
          metadata: {
            appointmentNumber: updated.appointmentNumber,
            fromStatus: row.status,
            toStatus: nextStatus,
            rescheduleRequestId: req.id,
          },
        });
        return formatListRow(updated, cipher, access);
      }

      throw AppError.conflict('INVALID_TRANSITION', `Cannot reject an appointment in status ${row.status}.`);
    });
  }

  complete(ctx: ClinicContext, id: string) {
    return this.markOutcome(ctx, id, 'COMPLETED');
  }

  noShow(ctx: ClinicContext, id: string) {
    return this.markOutcome(ctx, id, 'NO_SHOW');
  }

  private async markOutcome(ctx: ClinicContext, id: string, outcome: 'COMPLETED' | 'NO_SHOW') {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const row = await this.lockAndRead(tx, ctx, access, id);
      if (!canManage(access, row.doctorProfile.membershipId)) {
        throw AppError.forbidden('MANAGE_FORBIDDEN', 'You do not have permission to update this appointment.');
      }
      if (row.status !== 'CONFIRMED') {
        throw AppError.conflict(
          'INVALID_TRANSITION',
          `Cannot mark appointment as ${outcome} from status ${row.status}.`,
        );
      }
      assertTransition(row.status, outcome);

      const now = new Date();
      if (row.startsAt > now) {
        throw AppError.conflict(
          'TOO_EARLY',
          'An appointment cannot be marked completed or no-show before its start time.',
        );
      }

      const updated = await tx.appointment.update({
        where: { id: row.id },
        data: outcome === 'COMPLETED'
          ? { status: 'COMPLETED', completedAt: now }
          : { status: 'NO_SHOW', noShowAt: now },
        select: listSelect,
      });

      const statusLog = await tx.appointmentStatusLog.create({
        data: {
          tenantId: ctx.tenantId,
          appointmentId: row.id,
          fromStatus: row.status,
          toStatus: outcome,
          actorType: 'USER',
          actorId: ctx.userId,
          actorName: ctx.name,
          metadata: {},
        },
      });
      const eventType = outcome === 'COMPLETED' ? 'appointment.completed' : 'appointment.no_show';
      await this.outbox.enqueueAppointmentEvent(tx, {
        tenantId: ctx.tenantId,
        appointmentId: row.id,
        statusLogId: statusLog.id,
        eventType,
        metadata: {
          branchId: updated.branch.id,
          doctorProfileId: updated.doctorProfile.id,
          appointmentNumber: updated.appointmentNumber,
          status: outcome,
          fromStatus: row.status,
        },
      });
      await this.audit.record(tx, ctx, {
        action: eventType,
        entityType: 'appointment',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: {
          appointmentNumber: updated.appointmentNumber,
          fromStatus: row.status,
          toStatus: outcome,
        },
      });
      return formatListRow(updated, cipher, access);
    });
  }

  /** Always lock doctor before locking the appointment row to keep lock ordering deadlock-free. */
  private async lockAndRead(tx: Tx, ctx: ClinicContext, access: AppointmentActorAccess, id: string): Promise<ListRow> {
    const initial = await tx.appointment.findFirst({
      where: { AND: [{ id, tenantId: ctx.tenantId }, appointmentScopeWhere(access)] },
      select: { id: true, doctorProfileId: true },
    });
    if (!initial) throw AppError.notFound('Appointment');

    await lockDoctor(tx, ctx.tenantId, initial.doctorProfileId);

    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM appointments
      WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${id}::uuid
      FOR UPDATE
    `;
    if (!locked) throw AppError.notFound('Appointment');

    const row = await tx.appointment.findFirst({
      where: { AND: [{ id, tenantId: ctx.tenantId }, appointmentScopeWhere(access)] },
      select: listSelect,
    });
    if (!row) throw AppError.notFound('Appointment');
    return row;
  }

  private async expireInline(
    tx: Tx,
    ctx: ClinicContext,
    row: ListRow,
    reason: string,
    metadata: Prisma.InputJsonObject = {},
  ): Promise<ListRow> {
    assertTransition(row.status, 'EXPIRED');
    const updated = await tx.appointment.update({
      where: { id: row.id },
      data: { status: 'EXPIRED', approvalExpiresAt: null },
      select: listSelect,
    });
    await tx.appointmentHold.deleteMany({
      where: { tenantId: ctx.tenantId, appointmentId: row.id },
    });
    const statusLog = await tx.appointmentStatusLog.create({
      data: {
        tenantId: ctx.tenantId,
        appointmentId: row.id,
        fromStatus: row.status,
        toStatus: 'EXPIRED',
        actorType: 'SYSTEM',
        actorId: null,
        actorName: null,
        reason,
        metadata,
      },
    });
    await this.outbox.enqueueAppointmentEvent(tx, {
      tenantId: ctx.tenantId,
      appointmentId: row.id,
      statusLogId: statusLog.id,
      eventType: 'appointment.expired',
      metadata: {
        branchId: updated.branch.id,
        doctorProfileId: updated.doctorProfile.id,
        appointmentNumber: updated.appointmentNumber,
        status: 'EXPIRED',
        fromStatus: row.status,
      },
    });
    await this.audit.record(tx, null, {
      action: 'appointment.expired',
      entityType: 'appointment',
      entityId: row.id,
      tenantId: ctx.tenantId,
      metadata: {
        appointmentNumber: updated.appointmentNumber,
        fromStatus: row.status,
        toStatus: 'EXPIRED',
        ...metadata,
      },
    });
    return updated;
  }

  private async describeSlotConflict(
    tx: Tx,
    tenantId: string,
    row: ListRow,
  ): Promise<{ reason: string; message: string }> {
    const day = localDay(row.startsAt, await timezoneOf(tx, tenantId));
    const rules = (
      await loadRules(tx, tenantId, [row.doctorProfile.id], day, day, { appointmentId: row.id })
    ).get(row.doctorProfile.id);
    const code = rules
      ? conflictOf(rules, planDay(rules, day), { start: row.startsAt, end: row.endsAt, branchId: row.branch.id })
      : null;
    switch (code) {
      case 'INACTIVE':
        return { reason: code, message: 'Cannot approve: the doctor is no longer accepting appointments.' };
      case 'LEAVE':
        return { reason: code, message: 'Cannot approve: the doctor is on approved leave during this slot.' };
      case 'HOLIDAY':
        return { reason: code, message: 'Cannot approve: the clinic or branch is closed for a holiday on this date.' };
      case 'OUTSIDE_HOURS':
        return { reason: code, message: "Cannot approve: this slot is no longer within the doctor's working hours." };
      default:
        return {
          reason: 'CONFLICT',
          message: 'Cannot approve: this slot conflicts with another appointment, hold, or schedule rule.',
        };
    }
  }
}

import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AppointmentStatus } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { GoogleCalendarQueueService } from '../google-calendar/google-calendar.queue.js';
import { OutboxService } from '../notifications/outbox.service.js';
import { scheduleFeedbackForCompletedAppointmentTx } from '../operations/feedback.service.js';
import { QueueEventsService } from '../operations/queue-events.service.js';
import { matchWaitlistForReleasedSlotTx } from '../operations/waiting-list.service.js';
import { AvailabilityService } from '../scheduling/availability.service.js';
import { conflictOf, planDay } from '../scheduling/engine.js';
import { loadRules, lockDoctor, OCCUPYING, timezoneOf } from '../scheduling/rules.js';
import { settingsOf, type SchedulingRules } from '../scheduling/settings.js';
import { addDays, localDay } from '../scheduling/time.js';
import type { AppointmentEventType } from '../notifications/outbox.service.js';
import {
  actorAccessOf, appointmentScopeWhere, assertBranchAllowed, canApprove, canManage, type AppointmentActorAccess,
} from './appointment-visibility.js';
import type {
  ApproveRescheduleDto, CancelAppointmentDto, RejectAppointmentDto, RescheduleRequestDto, SuggestAlternativeDto,
} from './appointments.dto.js';
import { APPOINTMENT_TRANSITIONS } from './appointments.port.js';
import {
  formatListRow, listSelect, rescheduleSelect, resolveAppointmentType, rethrowSlotError, type ListRow,
} from './appointments.service.js';
import { IdempotencyService } from './idempotency.service.js';

type ApproveResult = { expired: true } | ReturnType<typeof formatListRow>;
type ApproveRescheduleResult = { rescheduleExpired: true } | ReturnType<typeof formatListRow>;

function actorRoleOf(access: AppointmentActorAccess, asPatient?: boolean): string {
  if (asPatient) return 'PATIENT';
  if (access.roles.includes('CLINIC_ADMIN')) return 'CLINIC_ADMIN';
  if (access.roles.includes('RECEPTIONIST')) return 'RECEPTIONIST';
  return 'DOCTOR';
}

function assertTransition(from: AppointmentStatus, to: AppointmentStatus): void {
  if (!APPOINTMENT_TRANSITIONS[from].includes(to)) {
    throw AppError.conflict('INVALID_TRANSITION', `Cannot transition appointment from ${from} to ${to}.`);
  }
}

function localTimeKey(instant: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(instant);
}

/**
 * Classifies a reschedule update into the single most specific patient-facing event
 * so one update emits ONE clear notification instead of spamming multiple messages.
 */
export function classifyRescheduleEvent(params: {
  timezone: string;
  previousBranchId: string;
  newBranchId: string;
  previousDoctorId: string;
  newDoctorId: string;
  previousStartsAt: Date;
  newStartsAt: Date;
}): AppointmentEventType {
  const doctorChanged = params.previousDoctorId !== params.newDoctorId;
  const branchChanged = params.previousBranchId !== params.newBranchId;
  const dateChanged = localDay(params.previousStartsAt, params.timezone) !== localDay(params.newStartsAt, params.timezone);
  const timeChanged = localTimeKey(params.previousStartsAt, params.timezone) !== localTimeKey(params.newStartsAt, params.timezone);
  const flags = [doctorChanged, branchChanged, dateChanged, timeChanged].filter(Boolean).length;
  if (flags === 1) {
    if (doctorChanged) return 'appointment.doctor_changed';
    if (branchChanged) return 'appointment.branch_changed';
    if (dateChanged) return 'appointment.date_changed';
    if (timeChanged) return 'appointment.time_changed';
  }
  return 'appointment.rescheduled';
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
    private readonly calendarQueue: GoogleCalendarQueueService,
    private readonly queueEvents: QueueEventsService,
  ) {}

  async approve(ctx: ClinicContext, id: string, idempotencyKey?: string) {
    const cipher = await this.crypto.forTenant(ctx);
    let dispatchJob: { syncJobId: string; doctorProfileId: string; appointmentId: string } | null = null;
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

        // Purge expired holds first so stale hold rows never cause false approval conflicts.
        await tx.appointmentHold.deleteMany({
          where: { tenantId: ctx.tenantId, doctorProfileId: row.doctorProfile.id, expiresAt: { lte: now } },
        });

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
            const conflict = await this.describeSlotConflict(tx, ctx.tenantId, row, undefined, now);
            throw AppError.conflict('SLOT_CONFLICT', conflict.message, {
              reason: conflict.reason,
              alternativeSlots: conflict.alternativeSlots,
            });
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
        const syncJobId = await this.calendarQueue.enqueueInTx(tx, {
          tenantId: ctx.tenantId,
          doctorProfileId: updated.doctorProfile.id,
          appointmentId: row.id,
          jobType: 'EVENT_CREATE',
          dedupeKey: `appt-create:${row.id}:${statusLog.id}`,
          payload: { appointmentNumber: updated.appointmentNumber },
        });
        if (syncJobId) {
          dispatchJob = { syncJobId, doctorProfileId: updated.doctorProfile.id, appointmentId: row.id };
        }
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
    this.fireCalendarJob(ctx.tenantId, dispatchJob, 'EVENT_CREATE');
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

  async rescheduleRequest(ctx: ClinicContext, id: string, dto: RescheduleRequestDto) {
    const cipher = await this.crypto.forTenant(ctx);
    let dispatchJob: { syncJobId: string; doctorProfileId: string; appointmentId: string } | null = null;
    const result = await this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const row = await this.lockAndRead(tx, ctx, access, id, dto.doctorId);
      if (row.status !== 'PENDING_APPROVAL' && row.status !== 'CONFIRMED') {
        throw AppError.conflict('INVALID_TRANSITION', `Cannot reschedule an appointment in status ${row.status}.`);
      }

      const { settings, appointmentType, durationMinutes } = await this.resolveTargetBranchAndDuration(
        tx,
        ctx.tenantId,
        access,
        row,
        dto.branchId,
        dto.appointmentType,
      );

      const isPrivileged = !dto.asPatient && (
        access.roles.includes('CLINIC_ADMIN')
        || (access.roles.includes('RECEPTIONIST') && access.approvesAppointments)
      );
      const targetDoctorId = dto.doctorId ?? row.doctorProfile.id;
      let targetDoctorName = row.doctorProfile.membership.displayName;
      if (targetDoctorId !== row.doctorProfile.id) {
        if (!isPrivileged) {
          throw AppError.forbidden('DOCTOR_CHANGE_FORBIDDEN', 'Only clinic admins or authorized receptionists can reassign the doctor.');
        }
        const targetDoctor = await tx.doctorProfile.findFirst({
          where: { id: targetDoctorId, tenantId: ctx.tenantId, isActive: true, membership: { status: 'ACTIVE' } },
          select: { id: true, membership: { select: { displayName: true } } },
        });
        if (!targetDoctor) {
          throw AppError.notFound('Doctor');
        }
        targetDoctorName = targetDoctor.membership.displayName;
      }

      if (row.rescheduleCount >= settings.maxReschedulesPerAppointment) {
        throw AppError.conflict(
          'MAX_RESCHEDULES_REACHED',
          `This appointment has already reached the maximum of ${settings.maxReschedulesPerAppointment} reschedule(s).`,
        );
      }

      if (!isPrivileged && settings.reschedulePolicy === 'NONE') {
        throw AppError.forbidden('RESCHEDULE_DISABLED', 'Rescheduling is disabled by clinic policy.');
      }

      const now = new Date();
      if (row.status === 'PENDING_APPROVAL' && row.approvalExpiresAt && row.approvalExpiresAt <= now) {
        await this.expireInline(tx, ctx, row, 'Approval window expired before rescheduling.', {
          trigger: 'reschedule_request',
        });
        // Return instead of throwing so the inline EXPIRED transition commits.
        return { expired: true as const };
      }

      const applyDirectly = isPrivileged
        ? (dto.direct === true || (dto.direct === undefined && settings.reschedulePolicy === 'DIRECT'))
        : settings.reschedulePolicy === 'DIRECT';

      const initiatedByRole = actorRoleOf(access, dto.asPatient);
      if (!applyDirectly) {
        return this.createPendingReschedule(tx, ctx, cipher, access, row, settings, {
          branchId: dto.branchId,
          doctorId: targetDoctorId,
          startsAt: new Date(dto.startsAt),
          durationMinutes,
          reason: dto.reason ?? null,
          initiatedByRole,
          action: 'reschedule_requested',
        });
      }

      await tx.appointmentHold.deleteMany({
        where: { tenantId: ctx.tenantId, doctorProfileId: targetDoctorId, expiresAt: { lte: now } },
      });

      const slot = await this.availabilityService.assertFree(tx, ctx.tenantId, {
        doctorId: targetDoctorId,
        branchId: dto.branchId,
        startsAt: new Date(dto.startsAt),
        durationMinutes,
        excludeAppointmentId: row.id,
      });

      // Remove any open holds belonging to this appointment before moving it so no orphan hold remains.
      await tx.appointmentHold.deleteMany({
        where: { tenantId: ctx.tenantId, appointmentId: row.id },
      });
      const qCancelled = await tx.queueEntry.updateMany({
        where: { tenantId: ctx.tenantId, appointmentId: row.id, status: { in: ['SCHEDULED', 'CHECKED_IN', 'WAITING', 'CALLED', 'SKIPPED'] } },
        data: { status: 'CANCELLED', cancelledAt: now, version: { increment: 1 } },
      });
      if (qCancelled.count > 0) {
        this.queueEvents.emit({
          tenantId: ctx.tenantId,
          branchId: row.branch.id,
          doctorProfileId: row.doctorProfile.id,
          queueEntryId: row.id,
          event: 'queue.cancelled',
        });
      }
      await tx.noShowReview.updateMany({
        where: { tenantId: ctx.tenantId, appointmentId: row.id, status: { in: ['ELIGIBLE_FOR_REVIEW', 'PENDING_REVIEW'] } },
        data: { status: 'CANCELLED_BEFORE_DEADLINE', reviewedBy: ctx.membershipId, reviewedAt: now },
      });

      const timezone = await timezoneOf(tx, ctx.tenantId);
      const confirmsPending = row.status === 'PENDING_APPROVAL'
        && !dto.asPatient
        && canApprove(access, row.doctorProfile.membershipId);
      const nextStatus: AppointmentStatus = row.status === 'CONFIRMED' || confirmsPending
        ? 'CONFIRMED'
        : 'PENDING_APPROVAL';

      const rescheduleRequest = await tx.appointmentRescheduleRequest.create({
        data: {
          tenantId: ctx.tenantId,
          appointmentId: row.id,
          status: 'APPROVED',
          previousStatus: row.status,
          initiatedByRole,
          requestedBy: ctx.membershipId,
          previousBranchId: row.branch.id,
          previousDoctorProfileId: row.doctorProfile.id,
          previousStartsAt: row.startsAt,
          previousEndsAt: row.endsAt,
          proposedBranchId: slot.branchId,
          proposedDoctorProfileId: targetDoctorId,
          proposedStartsAt: slot.startsAt,
          proposedEndsAt: slot.endsAt,
          holdId: null,
          reason: dto.reason ?? null,
          decidedBy: ctx.membershipId,
          decidedAt: now,
          decisionNote: null,
          expiresAt: null,
        },
        select: rescheduleSelect,
      });

      const updated = await tx.appointment
        .update({
          where: { id: row.id },
          data: {
            branchId: slot.branchId,
            doctorProfileId: targetDoctorId,
            startsAt: slot.startsAt,
            endsAt: slot.endsAt,
            ...(dto.appointmentType !== undefined ? { appointmentType } : {}),
            status: nextStatus,
            rescheduleCount: { increment: 1 },
            ...(confirmsPending
              ? {
                  approvalExpiresAt: null,
                  decidedBy: ctx.membershipId,
                  decidedAt: now,
                }
              : {}),
          },
          select: listSelect,
        })
        .catch(rethrowSlotError);

      const changeEvent = classifyRescheduleEvent({
        timezone,
        previousBranchId: row.branch.id,
        newBranchId: slot.branchId,
        previousDoctorId: row.doctorProfile.id,
        newDoctorId: targetDoctorId,
        previousStartsAt: row.startsAt,
        newStartsAt: slot.startsAt,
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
          reason: dto.reason ?? null,
          metadata: {
            action: 'rescheduled',
            changeEvent,
            rescheduleRequestId: rescheduleRequest.id,
            direct: true,
            previousBranchId: row.branch.id,
            previousBranchName: row.branch.name,
            previousDoctorProfileId: row.doctorProfile.id,
            previousDoctorName: row.doctorProfile.membership.displayName,
            previousStartsAt: row.startsAt.toISOString(),
            previousEndsAt: row.endsAt.toISOString(),
            newBranchId: slot.branchId,
            newBranchName: updated.branch.name,
            newDoctorProfileId: targetDoctorId,
            newDoctorName: targetDoctorName,
            newStartsAt: slot.startsAt.toISOString(),
            newEndsAt: slot.endsAt.toISOString(),
          },
        },
      });
      await this.outbox.enqueueAppointmentEvent(tx, {
        tenantId: ctx.tenantId,
        appointmentId: row.id,
        statusLogId: statusLog.id,
        eventType: changeEvent,
        metadata: {
          branchId: updated.branch.id,
          doctorProfileId: updated.doctorProfile.id,
          appointmentNumber: updated.appointmentNumber,
          status: nextStatus,
          fromStatus: row.status,
          rescheduleRequestId: rescheduleRequest.id,
          oldStartsAt: row.startsAt.toISOString(),
          newStartsAt: slot.startsAt.toISOString(),
          oldBranchName: row.branch.name,
          newBranchName: updated.branch.name,
          oldDoctorName: row.doctorProfile.membership.displayName,
          newDoctorName: updated.doctorProfile.membership.displayName,
        },
      });
      if (nextStatus === 'CONFIRMED') {
        const syncJobId = await this.calendarQueue.enqueueInTx(tx, {
          tenantId: ctx.tenantId,
          doctorProfileId: updated.doctorProfile.id,
          appointmentId: row.id,
          jobType: 'EVENT_UPDATE',
          dedupeKey: `appt-update:${row.id}:${statusLog.id}`,
          payload: { appointmentNumber: updated.appointmentNumber },
        });
        if (syncJobId) {
          dispatchJob = { syncJobId, doctorProfileId: updated.doctorProfile.id, appointmentId: row.id };
        }
      }
      // Offer the old released slot to eligible waiting-list entries when moved to a new slot.
      if (row.startsAt.getTime() !== slot.startsAt.getTime() || row.doctorProfile.id !== updated.doctorProfile.id) {
        await matchWaitlistForReleasedSlotTx(
          tx,
          this.availabilityService,
          this.outbox,
          this.audit,
          {
            tenantId: ctx.tenantId,
            branchId: row.branch.id,
            doctorProfileId: row.doctorProfile.id,
            startsAt: row.startsAt,
            endsAt: row.endsAt,
            trigger: 'appointment_rescheduled',
          },
          now,
        );
      }
      await this.audit.record(tx, ctx, {
        action: 'appointment.rescheduled',
        entityType: 'appointment',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: {
          appointmentNumber: updated.appointmentNumber,
          fromStatus: row.status,
          toStatus: nextStatus,
          rescheduleRequestId: rescheduleRequest.id,
          direct: true,
        },
      });

      return { ...formatListRow(updated, cipher, access), rescheduleRequest };
    });

    if ('expired' in result && result.expired) {
      throw AppError.conflict('APPOINTMENT_EXPIRED', 'This appointment approval window has expired.');
    }
    this.fireCalendarJob(ctx.tenantId, dispatchJob, 'EVENT_UPDATE');
    return result;
  }

  async suggestAlternative(ctx: ClinicContext, id: string, dto: SuggestAlternativeDto) {
    const cipher = await this.crypto.forTenant(ctx);
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const row = await this.lockAndRead(tx, ctx, access, id);
      if (!canApprove(access, row.doctorProfile.membershipId)) {
        throw AppError.forbidden('APPROVAL_FORBIDDEN', 'You do not have permission to suggest an alternative for this appointment.');
      }
      if (row.status !== 'PENDING_APPROVAL' && row.status !== 'CONFIRMED') {
        throw AppError.conflict('INVALID_TRANSITION', `Cannot suggest an alternative for an appointment in status ${row.status}.`);
      }

      const { settings, durationMinutes } = await this.resolveTargetBranchAndDuration(
        tx,
        ctx.tenantId,
        access,
        row,
        dto.branchId,
        dto.appointmentType,
      );

      return this.createPendingReschedule(tx, ctx, cipher, access, row, settings, {
        branchId: dto.branchId,
        doctorId: dto.doctorId ?? row.doctorProfile.id,
        startsAt: new Date(dto.startsAt),
        durationMinutes,
        reason: dto.reason ?? null,
        initiatedByRole: actorRoleOf(access),
        action: 'alternative_suggested',
      });
    });
  }

  async approveReschedule(ctx: ClinicContext, id: string, dto: ApproveRescheduleDto, idempotencyKey?: string) {
    const cipher = await this.crypto.forTenant(ctx);
    const note = dto.note ?? null;
    let dispatchJob: { syncJobId: string; doctorProfileId: string; appointmentId: string } | null = null;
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

      return this.idempotency.run<ApproveRescheduleResult>(
        tx,
        ctx.tenantId,
        'appointments.approve_reschedule',
        idempotencyKey,
        { id, note },
        async () => {
          const row = await this.lockAndRead(tx, ctx, access, id);
          if (!canApprove(access, row.doctorProfile.membershipId)) {
            throw AppError.forbidden('APPROVAL_FORBIDDEN', 'You do not have permission to decide this appointment.');
          }
          if (row.status !== 'RESCHEDULE_REQUESTED') {
            throw AppError.conflict('INVALID_TRANSITION', `Cannot approve a reschedule for an appointment in status ${row.status}.`);
          }

          const req = await tx.appointmentRescheduleRequest.findFirst({
            where: { tenantId: ctx.tenantId, appointmentId: row.id, status: 'PENDING' },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          });
          if (!req) {
            throw AppError.conflict('RESCHEDULE_REQUEST_MISSING', 'No pending reschedule request found for this appointment.');
          }

          assertBranchAllowed(access, req.proposedBranchId);

          const now = new Date();
          if (req.expiresAt && req.expiresAt <= now) {
            await tx.appointmentRescheduleRequest.update({
              where: { id: req.id },
              data: {
                status: 'CANCELLED',
                decidedBy: null,
                decidedAt: now,
                decisionNote: 'Reschedule request expired before approval.',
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
              await this.expireInline(
                tx,
                ctx,
                row,
                'Approval window expired while reschedule request expired.',
                { rescheduleRequestId: req.id, previousStatus: req.previousStatus, action: 'reschedule_expired' },
              );
            } else {
              assertTransition(row.status, req.previousStatus);
              await tx.appointment.update({
                where: { id: row.id },
                data: { status: req.previousStatus },
              });
              await tx.appointmentStatusLog.create({
                data: {
                  tenantId: ctx.tenantId,
                  appointmentId: row.id,
                  fromStatus: row.status,
                  toStatus: req.previousStatus,
                  actorType: 'SYSTEM',
                  actorId: null,
                  actorName: null,
                  reason: 'Reschedule request expired before approval.',
                  metadata: { rescheduleRequestId: req.id, action: 'reschedule_expired' },
                },
              });
              await this.audit.record(tx, null, {
                action: 'appointment.reschedule_expired',
                entityType: 'appointment',
                entityId: row.id,
                tenantId: ctx.tenantId,
                metadata: {
                  appointmentNumber: row.appointmentNumber,
                  fromStatus: row.status,
                  toStatus: req.previousStatus,
                  rescheduleRequestId: req.id,
                },
              });
            }
            // Return instead of throwing so the inline expiry/restoration commits.
            return { statusCode: 409, body: { rescheduleExpired: true as const } };
          }

          if (req.holdId) {
            await this.availabilityService.releaseHold(tx, ctx.tenantId, req.holdId);
          }
          await tx.appointmentHold.deleteMany({
            where: { tenantId: ctx.tenantId, doctorProfileId: row.doctorProfile.id, expiresAt: { lte: now } },
          });

          const targetDoctorId = req.proposedDoctorProfileId ?? row.doctorProfile.id;
          if (targetDoctorId !== row.doctorProfile.id) {
            await lockDoctor(tx, ctx.tenantId, targetDoctorId);
          }
          const durationMinutes = Math.round((req.proposedEndsAt.getTime() - req.proposedStartsAt.getTime()) / 60_000);
          try {
            await this.availabilityService.assertFree(tx, ctx.tenantId, {
              doctorId: targetDoctorId,
              branchId: req.proposedBranchId,
              startsAt: req.proposedStartsAt,
              durationMinutes,
              excludeAppointmentId: row.id,
              excludeHoldId: req.holdId ?? undefined,
            });
          } catch (e) {
            if (e instanceof AppError && e.code === 'SLOT_TAKEN') {
              const conflict = await this.describeSlotConflict(tx, ctx.tenantId, row, {
                branchId: req.proposedBranchId,
                startsAt: req.proposedStartsAt,
                endsAt: req.proposedEndsAt,
              });
              throw AppError.conflict('SLOT_CONFLICT', conflict.message, { reason: conflict.reason });
            }
            throw e;
          }

          assertTransition(row.status, 'CONFIRMED');
          await tx.appointmentRescheduleRequest.update({
            where: { id: req.id },
            data: {
              status: 'APPROVED',
              decidedBy: ctx.membershipId,
              decidedAt: now,
              decisionNote: note,
            },
          });

          const updated = await tx.appointment
            .update({
              where: { id: row.id },
              data: {
                branchId: req.proposedBranchId,
                doctorProfileId: targetDoctorId,
                startsAt: req.proposedStartsAt,
                endsAt: req.proposedEndsAt,
                status: 'CONFIRMED',
                rescheduleCount: { increment: 1 },
                approvalExpiresAt: null,
                decidedBy: ctx.membershipId,
                decidedAt: now,
              },
              select: listSelect,
            })
            .catch(rethrowSlotError);

          const timezone = await timezoneOf(tx, ctx.tenantId);
          const changeEvent = classifyRescheduleEvent({
            timezone,
            previousBranchId: req.previousBranchId,
            newBranchId: req.proposedBranchId,
            previousDoctorId: req.previousDoctorProfileId ?? row.doctorProfile.id,
            newDoctorId: targetDoctorId,
            previousStartsAt: req.previousStartsAt,
            newStartsAt: req.proposedStartsAt,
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
              reason: note ?? req.reason,
              metadata: {
                changeEvent,
                rescheduleRequestId: req.id,
                previousBranchId: req.previousBranchId,
                previousBranchName: row.branch.name,
                previousDoctorProfileId: req.previousDoctorProfileId ?? row.doctorProfile.id,
                previousDoctorName: row.doctorProfile.membership.displayName,
                previousStartsAt: req.previousStartsAt.toISOString(),
                previousEndsAt: req.previousEndsAt.toISOString(),
                newBranchId: req.proposedBranchId,
                newBranchName: updated.branch.name,
                newDoctorProfileId: targetDoctorId,
                newDoctorName: updated.doctorProfile.membership.displayName,
                newStartsAt: req.proposedStartsAt.toISOString(),
                newEndsAt: req.proposedEndsAt.toISOString(),
              },
            },
          });
          await this.outbox.enqueueAppointmentEvent(tx, {
            tenantId: ctx.tenantId,
            appointmentId: row.id,
            statusLogId: statusLog.id,
            eventType: changeEvent,
            metadata: {
              branchId: updated.branch.id,
              doctorProfileId: updated.doctorProfile.id,
              appointmentNumber: updated.appointmentNumber,
              status: 'CONFIRMED',
              fromStatus: row.status,
              rescheduleRequestId: req.id,
              oldStartsAt: req.previousStartsAt.toISOString(),
              newStartsAt: req.proposedStartsAt.toISOString(),
              oldBranchName: row.branch.name,
              newBranchName: updated.branch.name,
              oldDoctorName: row.doctorProfile.membership.displayName,
              newDoctorName: updated.doctorProfile.membership.displayName,
            },
          });
          const syncJobId = await this.calendarQueue.enqueueInTx(tx, {
            tenantId: ctx.tenantId,
            doctorProfileId: updated.doctorProfile.id,
            appointmentId: row.id,
            jobType: 'EVENT_UPDATE',
            dedupeKey: `appt-update:${row.id}:${statusLog.id}`,
            payload: { appointmentNumber: updated.appointmentNumber },
          });
          if (syncJobId) {
            dispatchJob = { syncJobId, doctorProfileId: updated.doctorProfile.id, appointmentId: row.id };
          }
          await this.audit.record(tx, ctx, {
            action: 'appointment.rescheduled',
            entityType: 'appointment',
            entityId: row.id,
            tenantId: ctx.tenantId,
            metadata: {
              appointmentNumber: updated.appointmentNumber,
              fromStatus: row.status,
              toStatus: 'CONFIRMED',
              rescheduleRequestId: req.id,
            },
          });

          return { statusCode: 200, body: formatListRow(updated, cipher, access) };
        },
      );
    });

    if ('rescheduleExpired' in body && body.rescheduleExpired) {
      throw AppError.conflict('RESCHEDULE_EXPIRED', 'This reschedule request has expired.');
    }
    this.fireCalendarJob(ctx.tenantId, dispatchJob, 'EVENT_UPDATE');
    return body;
  }

  /**
   * Patient self-service reschedule from a trusted external channel (e.g. WhatsApp).
   * Enforces tenant ownership, doctor lock, reschedule policy/limits, slot availability,
   * outbox `appointment.rescheduled` (cancels old reminders & schedules new ones), and calendar sync.
   */
  async rescheduleExternalBooking(
    tenantId: string,
    input: {
      appointmentId: string;
      patientId: string;
      branchId: string;
      startsAt: Date;
      reason?: string;
      idempotencyKey: string;
    },
  ) {
    let dispatchJob: { syncJobId: string; doctorProfileId: string; appointmentId: string } | null = null;
    const { body } = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      this.idempotency.run(
        tx,
        tenantId,
        'appointments.external.reschedule',
        input.idempotencyKey,
        { appointmentId: input.appointmentId, patientId: input.patientId, branchId: input.branchId, startsAt: input.startsAt.toISOString() },
        async () => {
          const initial = await tx.appointment.findFirst({
            where: { id: input.appointmentId, tenantId, patientId: input.patientId },
            select: { id: true, doctorProfileId: true },
          });
          if (!initial) throw AppError.notFound('Appointment');

          await lockDoctor(tx, tenantId, initial.doctorProfileId);
          const [locked] = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM appointments
            WHERE tenant_id = ${tenantId}::uuid AND id = ${input.appointmentId}::uuid AND patient_id = ${input.patientId}::uuid
            FOR UPDATE
          `;
          if (!locked) throw AppError.notFound('Appointment');

          const row = await tx.appointment.findFirst({
            where: { id: input.appointmentId, tenantId, patientId: input.patientId },
            select: listSelect,
          });
          if (!row) throw AppError.notFound('Appointment');
          if (row.status !== 'PENDING_APPROVAL' && row.status !== 'CONFIRMED') {
            throw AppError.conflict('INVALID_TRANSITION', `Cannot reschedule an appointment in status ${row.status}.`);
          }

          const settings = await settingsOf(tx, tenantId);
          const timezone = await timezoneOf(tx, tenantId);
          if (settings.reschedulePolicy === 'NONE') {
            throw AppError.forbidden('RESCHEDULE_DISABLED', 'Rescheduling is disabled by clinic policy.');
          }
          if (row.rescheduleCount >= settings.maxReschedulesPerAppointment) {
            throw AppError.conflict(
              'MAX_RESCHEDULES_REACHED',
              `This appointment has already reached the maximum of ${settings.maxReschedulesPerAppointment} reschedule(s).`,
            );
          }

          const now = new Date();
          const durationMinutes = Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / 60_000);
          await tx.appointmentHold.deleteMany({
            where: { tenantId, doctorProfileId: row.doctorProfile.id, expiresAt: { lte: now } },
          });

          const slot = await this.availabilityService.assertFree(tx, tenantId, {
            doctorId: row.doctorProfile.id,
            branchId: input.branchId,
            startsAt: input.startsAt,
            durationMinutes,
            excludeAppointmentId: row.id,
          });

          if (settings.reschedulePolicy === 'APPROVAL') {
            assertTransition(row.status, 'RESCHEDULE_REQUESTED');
            const expiresAt = new Date(now.getTime() + settings.approvalExpiryMinutes * 60_000);
            const hold = await tx.appointmentHold
              .create({
                data: {
                  tenantId,
                  doctorProfileId: row.doctorProfile.id,
                  branchId: slot.branchId,
                  appointmentId: row.id,
                  kind: 'RESCHEDULE',
                  startsAt: slot.startsAt,
                  endsAt: slot.endsAt,
                  expiresAt,
                },
                select: { id: true },
              })
              .catch(rethrowSlotError);

            const rescheduleRequest = await tx.appointmentRescheduleRequest.create({
              data: {
                tenantId,
                appointmentId: row.id,
                status: 'PENDING',
                previousStatus: row.status,
                initiatedByRole: 'PATIENT',
                requestedBy: null,
                previousBranchId: row.branch.id,
                previousStartsAt: row.startsAt,
                previousEndsAt: row.endsAt,
                proposedBranchId: slot.branchId,
                proposedStartsAt: slot.startsAt,
                proposedEndsAt: slot.endsAt,
                holdId: hold.id,
                reason: input.reason ?? 'Patient requested reschedule via WhatsApp',
                expiresAt,
              },
              select: { id: true },
            });

            const updated = await tx.appointment.update({
              where: { id: row.id },
              data: { status: 'RESCHEDULE_REQUESTED' },
              select: listSelect,
            });
            const statusLog = await tx.appointmentStatusLog.create({
              data: {
                tenantId,
                appointmentId: row.id,
                fromStatus: row.status,
                toStatus: 'RESCHEDULE_REQUESTED',
                actorType: 'SYSTEM',
                actorId: null,
                actorName: 'WhatsApp Bot',
                reason: input.reason ?? 'Patient requested reschedule via WhatsApp',
                metadata: { rescheduleRequestId: rescheduleRequest.id },
              },
            });
            await this.outbox.enqueueAppointmentEvent(tx, {
              tenantId,
              appointmentId: row.id,
              statusLogId: statusLog.id,
              eventType: 'appointment.reschedule_requested',
              metadata: {
                branchId: updated.branch.id,
                doctorProfileId: updated.doctorProfile.id,
                appointmentNumber: updated.appointmentNumber,
                status: 'RESCHEDULE_REQUESTED',
                fromStatus: row.status,
                rescheduleRequestId: rescheduleRequest.id,
              },
            });
            await this.audit.record(tx, null, {
              action: 'appointment.reschedule_requested',
              entityType: 'appointment',
              entityId: row.id,
              tenantId,
              metadata: { appointmentNumber: updated.appointmentNumber, source: 'WHATSAPP' },
            });
            return {
              statusCode: 200,
              body: {
                id: updated.id,
                appointmentNumber: updated.appointmentNumber,
                status: updated.status,
                statusLogId: statusLog.id,
                startsAt: slot.startsAt,
                endsAt: slot.endsAt,
                doctorName: updated.doctorProfile.membership.displayName,
                branchName: updated.branch.name,
                timezone,
              },
            };
          }

          await tx.appointmentHold.deleteMany({
            where: { tenantId, appointmentId: row.id },
          });
          const nextStatus: AppointmentStatus = row.status === 'CONFIRMED' ? 'CONFIRMED' : 'PENDING_APPROVAL';
          const rescheduleRequest = await tx.appointmentRescheduleRequest.create({
            data: {
              tenantId,
              appointmentId: row.id,
              status: 'APPROVED',
              previousStatus: row.status,
              initiatedByRole: 'PATIENT',
              requestedBy: null,
              previousBranchId: row.branch.id,
              previousDoctorProfileId: row.doctorProfile.id,
              previousStartsAt: row.startsAt,
              previousEndsAt: row.endsAt,
              proposedBranchId: slot.branchId,
              proposedDoctorProfileId: row.doctorProfile.id,
              proposedStartsAt: slot.startsAt,
              proposedEndsAt: slot.endsAt,
              holdId: null,
              reason: input.reason ?? 'Patient rescheduled via WhatsApp',
              decidedBy: null,
              decidedAt: now,
              decisionNote: null,
              expiresAt: null,
            },
            select: { id: true },
          });
          const updated = await tx.appointment
            .update({
              where: { id: row.id },
              data: {
                branchId: slot.branchId,
                startsAt: slot.startsAt,
                endsAt: slot.endsAt,
                status: nextStatus,
                rescheduleCount: { increment: 1 },
              },
              select: listSelect,
            })
            .catch(rethrowSlotError);
          const statusLog = await tx.appointmentStatusLog.create({
            data: {
              tenantId,
              appointmentId: row.id,
              fromStatus: row.status,
              toStatus: nextStatus,
              actorType: 'SYSTEM',
              actorId: null,
              actorName: 'WhatsApp Bot',
              reason: input.reason ?? 'Patient rescheduled via WhatsApp',
              metadata: {
                action: 'rescheduled',
                rescheduleRequestId: rescheduleRequest.id,
                direct: true,
                previousStartsAt: row.startsAt.toISOString(),
                newStartsAt: slot.startsAt.toISOString(),
              },
            },
          });
          await this.outbox.enqueueAppointmentEvent(tx, {
            tenantId,
            appointmentId: row.id,
            statusLogId: statusLog.id,
            eventType: 'appointment.rescheduled',
            metadata: {
              branchId: updated.branch.id,
              doctorProfileId: updated.doctorProfile.id,
              appointmentNumber: updated.appointmentNumber,
              status: nextStatus,
              fromStatus: row.status,
              rescheduleRequestId: rescheduleRequest.id,
              oldStartsAt: row.startsAt.toISOString(),
              newStartsAt: slot.startsAt.toISOString(),
              oldBranchName: row.branch.name,
              newBranchName: updated.branch.name,
              oldDoctorName: row.doctorProfile.membership.displayName,
              newDoctorName: updated.doctorProfile.membership.displayName,
            },
          });
          if (nextStatus === 'CONFIRMED') {
            const syncJobId = await this.calendarQueue.enqueueInTx(tx, {
              tenantId,
              doctorProfileId: updated.doctorProfile.id,
              appointmentId: row.id,
              jobType: 'EVENT_UPDATE',
              dedupeKey: `appt-update:${row.id}:${statusLog.id}`,
              payload: { appointmentNumber: updated.appointmentNumber },
            });
            if (syncJobId) {
              dispatchJob = { syncJobId, doctorProfileId: updated.doctorProfile.id, appointmentId: row.id };
            }
          }
          await this.audit.record(tx, null, {
            action: 'appointment.rescheduled',
            entityType: 'appointment',
            entityId: row.id,
            tenantId,
            metadata: { appointmentNumber: updated.appointmentNumber, source: 'WHATSAPP', direct: true },
          });
          return {
            statusCode: 200,
            body: {
              id: updated.id,
              appointmentNumber: updated.appointmentNumber,
              status: updated.status,
              statusLogId: statusLog.id,
              startsAt: updated.startsAt,
              endsAt: updated.endsAt,
              doctorName: updated.doctorProfile.membership.displayName,
              branchName: updated.branch.name,
              timezone,
            },
          };
        },
      ),
    );

    this.fireCalendarJob(tenantId, dispatchJob, 'EVENT_UPDATE');
    return body;
  }

  /**
   * Patient self-service cancellation from a trusted external channel (e.g. WhatsApp).
   * Enforces tenant ownership, doctor lock, patient cancellation cutoff, outbox cancellation
   * (cancels pending reminders & sends confirmation), calendar sync, and audit logging.
   */
  async cancelExternalBooking(
    tenantId: string,
    input: {
      appointmentId: string;
      patientId: string;
      reason?: string;
      idempotencyKey: string;
    },
  ) {
    let dispatchJob: { syncJobId: string; doctorProfileId: string; appointmentId: string } | null = null;
    const { body } = await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      this.idempotency.run(
        tx,
        tenantId,
        'appointments.external.cancel',
        input.idempotencyKey,
        { appointmentId: input.appointmentId, patientId: input.patientId },
        async () => {
          const initial = await tx.appointment.findFirst({
            where: { id: input.appointmentId, tenantId, patientId: input.patientId },
            select: { id: true, doctorProfileId: true },
          });
          if (!initial) throw AppError.notFound('Appointment');

          await lockDoctor(tx, tenantId, initial.doctorProfileId);
          const [locked] = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM appointments
            WHERE tenant_id = ${tenantId}::uuid AND id = ${input.appointmentId}::uuid AND patient_id = ${input.patientId}::uuid
            FOR UPDATE
          `;
          if (!locked) throw AppError.notFound('Appointment');

          const row = await tx.appointment.findFirst({
            where: { id: input.appointmentId, tenantId, patientId: input.patientId },
            select: listSelect,
          });
          if (!row) throw AppError.notFound('Appointment');
          if (row.status !== 'PENDING_APPROVAL' && row.status !== 'CONFIRMED' && row.status !== 'RESCHEDULE_REQUESTED') {
            throw AppError.conflict('INVALID_TRANSITION', `Cannot cancel an appointment in status ${row.status}.`);
          }
          assertTransition(row.status, 'CANCELLED');

          const now = new Date();
          const settings = await settingsOf(tx, tenantId);
          const timezone = await timezoneOf(tx, tenantId);
          if (row.startsAt.getTime() - now.getTime() < settings.patientCancelCutoffMinutes * 60_000) {
            throw AppError.conflict(
              'CANCEL_CUTOFF_PASSED',
              `Appointments cannot be cancelled within ${settings.patientCancelCutoffMinutes} minute(s) of start time.`,
            );
          }

          const reason = input.reason ?? 'Cancelled by patient via WhatsApp';
          await tx.appointmentHold.deleteMany({ where: { tenantId, appointmentId: row.id } });
          await tx.appointmentRescheduleRequest.updateMany({
            where: { tenantId, appointmentId: row.id, status: 'PENDING' },
            data: { status: 'CANCELLED', decidedBy: null, decidedAt: now, decisionNote: reason },
          });
          const updated = await tx.appointment.update({
            where: { id: row.id },
            data: {
              status: 'CANCELLED',
              cancelledBy: null,
              cancelledAt: now,
              cancellationReason: reason,
              approvalExpiresAt: null,
            },
            select: listSelect,
          });
          await tx.appointmentCancellation.create({
            data: {
              tenantId,
              appointmentId: row.id,
              cancelledByRole: 'PATIENT',
              cancelledBy: null,
              reason,
            },
          });
          const statusLog = await tx.appointmentStatusLog.create({
            data: {
              tenantId,
              appointmentId: row.id,
              fromStatus: row.status,
              toStatus: 'CANCELLED',
              actorType: 'SYSTEM',
              actorId: null,
              actorName: 'WhatsApp Bot',
              reason,
              metadata: { cancelledByRole: 'PATIENT', source: 'WHATSAPP' },
            },
          });
          await this.outbox.enqueueAppointmentEvent(tx, {
            tenantId,
            appointmentId: row.id,
            statusLogId: statusLog.id,
            eventType: 'appointment.cancelled',
            metadata: {
              branchId: updated.branch.id,
              doctorProfileId: updated.doctorProfile.id,
              appointmentNumber: updated.appointmentNumber,
              status: 'CANCELLED',
              fromStatus: row.status,
              cancelledByRole: 'PATIENT',
            },
          });
          const syncJobId = await this.calendarQueue.enqueueInTx(tx, {
            tenantId,
            doctorProfileId: updated.doctorProfile.id,
            appointmentId: row.id,
            jobType: 'EVENT_CANCEL',
            dedupeKey: `appt-cancel:${row.id}:${statusLog.id}`,
            payload: { appointmentNumber: updated.appointmentNumber },
          });
          if (syncJobId) {
            dispatchJob = { syncJobId, doctorProfileId: updated.doctorProfile.id, appointmentId: row.id };
          }
          await this.audit.record(tx, null, {
            action: 'appointment.cancelled',
            entityType: 'appointment',
            entityId: row.id,
            tenantId,
            metadata: { appointmentNumber: updated.appointmentNumber, source: 'WHATSAPP', cancelledByRole: 'PATIENT' },
          });
          return {
            statusCode: 200,
            body: {
              id: updated.id,
              appointmentNumber: updated.appointmentNumber,
              status: updated.status,
              statusLogId: statusLog.id,
              startsAt: updated.startsAt,
              doctorName: updated.doctorProfile.membership.displayName,
              branchName: updated.branch.name,
              timezone,
            },
          };
        },
      ),
    );
    this.fireCalendarJob(tenantId, dispatchJob, 'EVENT_CANCEL');
    return body;
  }

  async cancel(ctx: ClinicContext, id: string, dto: CancelAppointmentDto) {
    const cipher = await this.crypto.forTenant(ctx);
    let dispatchJob: { syncJobId: string; doctorProfileId: string; appointmentId: string } | null = null;
    const cancelled = await this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const row = await this.lockAndRead(tx, ctx, access, id);
      if (row.status !== 'PENDING_APPROVAL' && row.status !== 'CONFIRMED' && row.status !== 'RESCHEDULE_REQUESTED') {
        throw AppError.conflict('INVALID_TRANSITION', `Cannot cancel an appointment in status ${row.status}.`);
      }
      assertTransition(row.status, 'CANCELLED');

      const now = new Date();
      if (dto.asPatient === true) {
        const settings = await settingsOf(tx, ctx.tenantId);
        if (row.startsAt.getTime() - now.getTime() < settings.patientCancelCutoffMinutes * 60_000) {
          throw AppError.conflict(
            'CANCEL_CUTOFF_PASSED',
            `Appointments cannot be cancelled within ${settings.patientCancelCutoffMinutes} minute(s) of start time.`,
          );
        }
      }

      const cancelledByRole = actorRoleOf(access, dto.asPatient);
      await tx.appointmentHold.deleteMany({
        where: { tenantId: ctx.tenantId, appointmentId: row.id },
      });
      const qCancelled = await tx.queueEntry.updateMany({
        where: { tenantId: ctx.tenantId, appointmentId: row.id, status: { in: ['SCHEDULED', 'CHECKED_IN', 'WAITING', 'CALLED', 'SKIPPED'] } },
        data: { status: 'CANCELLED', cancelledAt: now, version: { increment: 1 } },
      });
      if (qCancelled.count > 0) {
        this.queueEvents.emit({
          tenantId: ctx.tenantId,
          branchId: row.branch.id,
          doctorProfileId: row.doctorProfile.id,
          queueEntryId: row.id,
          event: 'queue.cancelled',
        });
      }
      await tx.noShowReview.updateMany({
        where: { tenantId: ctx.tenantId, appointmentId: row.id, status: { in: ['ELIGIBLE_FOR_REVIEW', 'PENDING_REVIEW'] } },
        data: { status: 'CANCELLED_BEFORE_DEADLINE', reviewedBy: ctx.membershipId, reviewedAt: now },
      });
      await tx.appointmentRescheduleRequest.updateMany({
        where: { tenantId: ctx.tenantId, appointmentId: row.id, status: 'PENDING' },
        data: {
          status: 'CANCELLED',
          decidedBy: ctx.membershipId,
          decidedAt: now,
          decisionNote: dto.reason,
        },
      });

      const updated = await tx.appointment.update({
        where: { id: row.id },
        data: {
          status: 'CANCELLED',
          cancelledBy: ctx.membershipId,
          cancelledAt: now,
          cancellationReason: dto.reason,
          approvalExpiresAt: null,
        },
        select: listSelect,
      });
      await tx.appointmentCancellation.create({
        data: {
          tenantId: ctx.tenantId,
          appointmentId: row.id,
          cancelledByRole,
          cancelledBy: ctx.membershipId,
          reason: dto.reason,
        },
      });

      const statusLog = await tx.appointmentStatusLog.create({
        data: {
          tenantId: ctx.tenantId,
          appointmentId: row.id,
          fromStatus: row.status,
          toStatus: 'CANCELLED',
          actorType: 'USER',
          actorId: ctx.userId,
          actorName: ctx.name,
          reason: dto.reason,
          metadata: { cancelledByRole },
        },
      });
      await this.outbox.enqueueAppointmentEvent(tx, {
        tenantId: ctx.tenantId,
        appointmentId: row.id,
        statusLogId: statusLog.id,
        eventType: 'appointment.cancelled',
        metadata: {
          branchId: updated.branch.id,
          doctorProfileId: updated.doctorProfile.id,
          appointmentNumber: updated.appointmentNumber,
          status: 'CANCELLED',
          fromStatus: row.status,
          cancelledByRole,
        },
      });
      const syncJobId = await this.calendarQueue.enqueueInTx(tx, {
        tenantId: ctx.tenantId,
        doctorProfileId: updated.doctorProfile.id,
        appointmentId: row.id,
        jobType: 'EVENT_CANCEL',
        dedupeKey: `appt-cancel:${row.id}:${statusLog.id}`,
        payload: { appointmentNumber: updated.appointmentNumber },
      });
      if (syncJobId) {
        dispatchJob = { syncJobId, doctorProfileId: updated.doctorProfile.id, appointmentId: row.id };
      }
      await this.audit.record(tx, ctx, {
        action: 'appointment.cancelled',
        entityType: 'appointment',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: {
          appointmentNumber: updated.appointmentNumber,
          fromStatus: row.status,
          toStatus: 'CANCELLED',
          cancelledByRole,
        },
      });

      // Automatically match the released slot against eligible waiting-list entries using AvailabilityService.
      await matchWaitlistForReleasedSlotTx(
        tx,
        this.availabilityService,
        this.outbox,
        this.audit,
        {
          tenantId: ctx.tenantId,
          branchId: updated.branch.id,
          doctorProfileId: updated.doctorProfile.id,
          startsAt: row.startsAt,
          endsAt: row.endsAt,
          trigger: 'appointment_cancelled',
        },
        now,
      );

      return formatListRow(updated, cipher, access);
    });
    this.fireCalendarJob(ctx.tenantId, dispatchJob, 'EVENT_CANCEL');
    return cancelled;
  }

  private fireCalendarJob(
    tenantId: string,
    job: { syncJobId: string; doctorProfileId: string; appointmentId: string } | null,
    jobType: 'EVENT_CREATE' | 'EVENT_UPDATE' | 'EVENT_CANCEL',
  ): void {
    if (!job) return;
    void this.calendarQueue
      .dispatchToBullMq({
        syncJobId: job.syncJobId,
        tenantId,
        doctorProfileId: job.doctorProfileId,
        appointmentId: job.appointmentId,
        jobType,
      })
      .catch(() => {});
  }

  private async resolveTargetBranchAndDuration(
    tx: Tx,
    tenantId: string,
    access: AppointmentActorAccess,
    row: ListRow,
    branchId: string,
    rawAppointmentType?: string | null,
  ): Promise<{ settings: SchedulingRules; appointmentType: string | null; durationMinutes: number | undefined }> {
    assertBranchAllowed(access, branchId);
    const branch = await tx.branch.findFirst({
      where: { id: branchId, tenantId },
      select: { id: true, isActive: true },
    });
    if (!branch) throw AppError.notFound('Branch');
    if (!branch.isActive) throw AppError.conflict('BRANCH_INACTIVE', 'This branch is inactive.');

    if (rawAppointmentType === undefined) {
      return {
        settings: await settingsOf(tx, tenantId),
        appointmentType: row.appointmentType,
        durationMinutes: Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / 60_000),
      };
    }
    return resolveAppointmentType(tx, tenantId, rawAppointmentType);
  }

  private async createPendingReschedule(
    tx: Tx,
    ctx: ClinicContext,
    cipher: Awaited<ReturnType<CryptoService['forTenant']>>,
    access: AppointmentActorAccess,
    row: ListRow,
    settings: SchedulingRules,
    input: {
      branchId: string;
      doctorId?: string;
      startsAt: Date;
      durationMinutes: number | undefined;
      reason: string | null;
      initiatedByRole: string;
      action: 'reschedule_requested' | 'alternative_suggested';
    },
  ) {
    assertTransition(row.status, 'RESCHEDULE_REQUESTED');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + settings.approvalExpiryMinutes * 60_000);
    const targetDoctorId = input.doctorId ?? row.doctorProfile.id;

    await tx.appointmentHold.deleteMany({
      where: { tenantId: ctx.tenantId, doctorProfileId: targetDoctorId, expiresAt: { lte: now } },
    });

    const slot = await this.availabilityService.assertFree(tx, ctx.tenantId, {
      doctorId: targetDoctorId,
      branchId: input.branchId,
      startsAt: input.startsAt,
      durationMinutes: input.durationMinutes,
      excludeAppointmentId: row.id,
    });

    const hold = await tx.appointmentHold
      .create({
        data: {
          tenantId: ctx.tenantId,
          doctorProfileId: targetDoctorId,
          branchId: slot.branchId,
          appointmentId: row.id,
          kind: 'RESCHEDULE',
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          expiresAt,
        },
        select: { id: true },
      })
      .catch(rethrowSlotError);

    const rescheduleRequest = await tx.appointmentRescheduleRequest.create({
      data: {
        tenantId: ctx.tenantId,
        appointmentId: row.id,
        status: 'PENDING',
        previousStatus: row.status,
        initiatedByRole: input.initiatedByRole,
        requestedBy: ctx.membershipId,
        previousBranchId: row.branch.id,
        previousDoctorProfileId: row.doctorProfile.id,
        previousStartsAt: row.startsAt,
        previousEndsAt: row.endsAt,
        proposedBranchId: slot.branchId,
        proposedDoctorProfileId: targetDoctorId,
        proposedStartsAt: slot.startsAt,
        proposedEndsAt: slot.endsAt,
        holdId: hold.id,
        reason: input.reason,
        expiresAt,
      },
      select: rescheduleSelect,
    });

    // Preserve approvalExpiresAt paused so reject / expired approve-reschedule knows if PENDING_APPROVAL lapsed.
    const updated = await tx.appointment.update({
      where: { id: row.id },
      data: { status: 'RESCHEDULE_REQUESTED' },
      select: listSelect,
    });

    const statusLog = await tx.appointmentStatusLog.create({
      data: {
        tenantId: ctx.tenantId,
        appointmentId: row.id,
        fromStatus: row.status,
        toStatus: 'RESCHEDULE_REQUESTED',
        actorType: 'USER',
        actorId: ctx.userId,
        actorName: ctx.name,
        reason: input.reason,
        metadata: {
          action: input.action,
          rescheduleRequestId: rescheduleRequest.id,
          previousBranchId: row.branch.id,
          previousStartsAt: row.startsAt.toISOString(),
          previousEndsAt: row.endsAt.toISOString(),
          proposedBranchId: slot.branchId,
          proposedStartsAt: slot.startsAt.toISOString(),
          proposedEndsAt: slot.endsAt.toISOString(),
        },
      },
    });
    await this.outbox.enqueueAppointmentEvent(tx, {
      tenantId: ctx.tenantId,
      appointmentId: row.id,
      statusLogId: statusLog.id,
      eventType: 'appointment.reschedule_requested',
      metadata: {
        branchId: updated.branch.id,
        doctorProfileId: updated.doctorProfile.id,
        appointmentNumber: updated.appointmentNumber,
        status: 'RESCHEDULE_REQUESTED',
        fromStatus: row.status,
        rescheduleRequestId: rescheduleRequest.id,
      },
    });
    await this.audit.record(tx, ctx, {
      action: 'appointment.reschedule_requested',
      entityType: 'appointment',
      entityId: row.id,
      tenantId: ctx.tenantId,
      metadata: {
        appointmentNumber: updated.appointmentNumber,
        fromStatus: row.status,
        toStatus: 'RESCHEDULE_REQUESTED',
        rescheduleRequestId: rescheduleRequest.id,
        action: input.action,
      },
    });

    return { ...formatListRow(updated, cipher, access), rescheduleRequest };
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

      await tx.appointmentReminder.updateMany({
        where: { tenantId: ctx.tenantId, appointmentId: row.id, status: 'SCHEDULED' },
        data: {
          status: 'CANCELLED',
          cancelledReason: outcome === 'COMPLETED' ? 'Appointment completed' : 'Appointment marked no-show',
          processedAt: now,
        },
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
      if (outcome === 'COMPLETED') {
        await scheduleFeedbackForCompletedAppointmentTx(tx, ctx.tenantId, row.id, now);
      }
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

  /** Always lock doctor(s) in sorted UUID order before locking the appointment row to keep lock ordering deadlock-free. */
  private async lockAndRead(
    tx: Tx,
    ctx: ClinicContext,
    access: AppointmentActorAccess,
    id: string,
    extraDoctorId?: string,
  ): Promise<ListRow> {
    const initial = await tx.appointment.findFirst({
      where: { AND: [{ id, tenantId: ctx.tenantId }, appointmentScopeWhere(access)] },
      select: { id: true, doctorProfileId: true },
    });
    if (!initial) throw AppError.notFound('Appointment');

    const doctorIds = extraDoctorId && extraDoctorId !== initial.doctorProfileId
      ? [initial.doctorProfileId, extraDoctorId].sort()
      : [initial.doctorProfileId];
    for (const dId of doctorIds) {
      await lockDoctor(tx, ctx.tenantId, dId);
    }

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
    target?: { branchId: string; startsAt: Date; endsAt: Date },
    now = new Date(),
  ): Promise<{ reason: string; message: string; alternativeSlots: { branchId: string; startsAt: string; endsAt: string }[] }> {
    const startsAt = target?.startsAt ?? row.startsAt;
    const endsAt = target?.endsAt ?? row.endsAt;
    const branchId = target?.branchId ?? row.branch.id;
    const durationMinutes = Math.max(5, Math.round((endsAt.getTime() - startsAt.getTime()) / 60_000));
    const timezone = await timezoneOf(tx, tenantId);
    const day = localDay(startsAt, timezone);
    const altFrom = localDay(now, timezone);
    const altTo = addDays(altFrom, 6);
    const altRes = await this.availabilityService
      .find(tx, tenantId, row.doctorProfile.id, { from: altFrom, to: altTo, branchIds: [branchId], duration: durationMinutes })
      .catch(() => null);
    const alternativeSlots = (altRes?.days ?? [])
      .flatMap((d) => d.slots)
      .slice(0, 5)
      .map((s) => ({
        branchId: s.branchId,
        startsAt: s.startsAt.toISOString(),
        endsAt: s.endsAt.toISOString(),
      }));

    if (startsAt < now) {
      return {
        reason: 'PAST_START',
        message: "Cannot approve: this appointment's start time has already passed. Suggest an alternative slot or reject the request.",
        alternativeSlots,
      };
    }

    const rules = (
      await loadRules(tx, tenantId, [row.doctorProfile.id], day, day, { appointmentId: row.id })
    ).get(row.doctorProfile.id);
    const code = rules
      ? conflictOf(rules, planDay(rules, day), { start: startsAt, end: endsAt, branchId })
      : null;
    if (code === 'INACTIVE') {
      return { reason: code, message: 'Cannot approve: the doctor is no longer accepting appointments.', alternativeSlots };
    }
    if (code === 'LEAVE') {
      return { reason: code, message: 'Cannot approve: the doctor is on approved leave during this slot.', alternativeSlots };
    }
    if (code === 'HOLIDAY') {
      return { reason: code, message: 'Cannot approve: the clinic or branch is closed for a holiday on this date.', alternativeSlots };
    }
    if (code === 'OUTSIDE_HOURS') {
      return { reason: code, message: "Cannot approve: this slot is no longer within the doctor's working hours.", alternativeSlots };
    }

    const bufferMs = (rules?.bufferMinutes ?? 0) * 60_000;
    const bufferedEnd = new Date(endsAt.getTime() + bufferMs);
    const externalOverlap = rules?.externalBusy?.some(
      (b) => startsAt < b.end && b.start < bufferedEnd,
    );
    if (externalOverlap) {
      return {
        reason: 'EXTERNAL_BUSY',
        message: 'Cannot approve: this slot overlaps a busy event on the doctor Google Calendar.',
        alternativeSlots,
      };
    }

    const [overlappingAppt, overlappingHold] = await Promise.all([
      tx.appointment.findFirst({
        where: {
          tenantId,
          doctorProfileId: row.doctorProfile.id,
          id: { not: row.id },
          status: { in: OCCUPYING },
          startsAt: { lt: bufferedEnd },
          endsAt: { gt: new Date(startsAt.getTime() - bufferMs) },
        },
        select: { id: true, appointmentNumber: true },
      }),
      tx.appointmentHold.findFirst({
        where: {
          tenantId,
          doctorProfileId: row.doctorProfile.id,
          expiresAt: { gt: now },
          startsAt: { lt: bufferedEnd },
          endsAt: { gt: new Date(startsAt.getTime() - bufferMs) },
        },
        select: { id: true, kind: true },
      }),
    ]);
    if (overlappingAppt) {
      return {
        reason: 'APPOINTMENT_OVERLAP',
        message: `Cannot approve: this slot overlaps another active appointment (${overlappingAppt.appointmentNumber}).`,
        alternativeSlots,
      };
    }
    if (overlappingHold) {
      return {
        reason: 'ACTIVE_HOLD',
        message: 'Cannot approve: this slot is currently reserved by an active hold.',
        alternativeSlots,
      };
    }
    return {
      reason: 'SCHEDULE_MISMATCH',
      message: "Cannot approve: this slot no longer matches the doctor's slot interval or duration rules.",
      alternativeSlots,
    };
  }
}

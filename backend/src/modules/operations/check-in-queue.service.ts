import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { CheckInMethod, QueuePriority, QueueStatus } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../notifications/outbox.service.js';
import { actorAccessOf, assertBranchAllowed } from '../appointments/appointment-visibility.js';
import { APPOINTMENT_TRANSITIONS } from '../appointments/appointments.port.js';
import { settingsOf } from '../scheduling/settings.js';
import { scheduleFeedbackForCompletedAppointmentTx } from './feedback.service.js';
import { timezoneOf } from '../scheduling/rules.js';
import { localDay } from '../scheduling/time.js';
import type {
  CallNextDto, ChangeQueuePriorityDto, CheckInDto, CheckOutDto, QueueActionDto, QueueQuery, SelfCheckInDto,
} from './operations.dto.js';
import { QueueEventsService } from './queue-events.service.js';

export const QUEUE_TRANSITIONS: Record<QueueStatus, readonly QueueStatus[]> = {
  SCHEDULED: ['CHECKED_IN', 'WAITING', 'CANCELLED', 'NO_SHOW'],
  CHECKED_IN: ['WAITING', 'CALLED', 'CANCELLED', 'NO_SHOW'],
  WAITING: ['CALLED', 'CANCELLED', 'NO_SHOW'],
  CALLED: ['IN_CONSULTATION', 'WAITING', 'CANCELLED', 'NO_SHOW'],
  IN_CONSULTATION: ['COMPLETED', 'WAITING'],
  COMPLETED: [],
  CANCELLED: [],
  NO_SHOW: [],
};

function priorityRank(p: QueuePriority): number {
  if (p === 'EMERGENCY') return 0;
  if (p === 'PRIORITY') return 1;
  return 2;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function dayToKey(day: string): string {
  return day.replaceAll('-', '');
}

export async function nextQueueNumber(
  tx: Tx,
  tenantId: string,
  branchId: string,
  doctorProfileId: string,
  dateKey: string,
): Promise<number> {
  const [row] = await tx.$queryRaw<{ last_value: number }[]>`
    INSERT INTO queue_sequences (tenant_id, branch_id, doctor_profile_id, date_key, last_value)
    VALUES (${tenantId}::uuid, ${branchId}::uuid, ${doctorProfileId}::uuid, ${dateKey}, 1)
    ON CONFLICT (tenant_id, branch_id, doctor_profile_id, date_key)
    DO UPDATE SET last_value = queue_sequences.last_value + 1
    RETURNING last_value
  `;
  return row.last_value;
}

export function formatQueueNumber(num: number): string {
  return String(num).padStart(3, '0');
}

@Injectable()
export class CheckInQueueService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly events: QueueEventsService,
  ) {}

  async issueCheckInToken(ctx: ClinicContext, appointmentId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const appt = await tx.appointment.findFirst({
        where: { id: appointmentId, tenantId: ctx.tenantId },
        select: { id: true, branchId: true, status: true },
      });
      if (!appt) throw AppError.notFound('Appointment');
      assertBranchAllowed(access, appt.branchId);
      if (appt.status !== 'CONFIRMED') {
        throw AppError.conflict('CHECK_IN_NOT_ELIGIBLE', 'Only confirmed appointments can receive a self check-in token.');
      }
      const token = randomBytes(24).toString('base64url');
      await tx.appointment.update({
        where: { id: appt.id },
        data: { checkInTokenHash: hashToken(token) },
      });
      return { appointmentId: appt.id, token };
    });
  }

  async checkIn(ctx: ClinicContext, appointmentId: string, dto: CheckInDto) {
    const result = await this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const appt = await tx.appointment.findFirst({
        where: { id: appointmentId, tenantId: ctx.tenantId },
        select: { id: true, branchId: true, status: true },
      });
      if (!appt) throw AppError.notFound('Appointment');
      assertBranchAllowed(access, appt.branchId);
      return this.performCheckInTx(tx, {
        tenantId: ctx.tenantId,
        appointmentId,
        method: dto.method ?? 'RECEPTION',
        allowLate: Boolean(dto.allowLate),
        notes: dto.notes?.trim() || null,
        actor: ctx,
        staffMembershipId: ctx.membershipId,
      });
    });
    this.events.emit({
      tenantId: ctx.tenantId,
      branchId: result.queueEntry.branchId,
      doctorProfileId: result.queueEntry.doctorProfileId,
      queueEntryId: result.queueEntry.id,
      event: 'queue.checked_in',
    });
    return result;
  }

  async selfCheckIn(tenantId: string, dto: SelfCheckInDto) {
    const result = await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const settings = await settingsOf(tx, tenantId);
      if (!settings.selfCheckInEnabled) {
        throw AppError.forbidden('SELF_CHECK_IN_DISABLED', 'Self check-in is not enabled for this clinic.');
      }
      const appt = await tx.appointment.findFirst({
        where: { id: dto.appointmentId, tenantId },
        select: { id: true, checkInTokenHash: true },
      });
      if (!appt || !appt.checkInTokenHash) {
        throw AppError.forbidden('INVALID_CHECK_IN_TOKEN', 'Check-in token is invalid.');
      }
      const expected = Buffer.from(appt.checkInTokenHash, 'hex');
      const actual = Buffer.from(hashToken(dto.token), 'hex');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        throw AppError.forbidden('INVALID_CHECK_IN_TOKEN', 'Check-in token is invalid.');
      }
      return this.performCheckInTx(tx, {
        tenantId,
        appointmentId: appt.id,
        method: dto.method ?? 'SELF_LINK',
        allowLate: false,
        notes: null,
        actor: null,
        staffMembershipId: null,
      });
    });
    this.events.emit({
      tenantId,
      branchId: result.queueEntry.branchId,
      doctorProfileId: result.queueEntry.doctorProfileId,
      queueEntryId: result.queueEntry.id,
      event: 'queue.checked_in',
    });
    return result;
  }

  async performCheckInTx(
    tx: Tx,
    params: {
      tenantId: string;
      appointmentId: string;
      method: CheckInMethod;
      allowLate: boolean;
      notes: string | null;
      actor: ClinicContext | null;
      staffMembershipId: string | null;
      now?: Date;
    },
  ) {
    const now = params.now ?? new Date();
    const appt = await tx.appointment.findFirst({
      where: { id: params.appointmentId, tenantId: params.tenantId },
      select: {
        id: true,
        appointmentNumber: true,
        branchId: true,
        doctorProfileId: true,
        patientId: true,
        status: true,
        priority: true,
        startsAt: true,
        checkIn: { select: { id: true } },
        queueEntry: { select: { id: true, status: true, queueNumber: true } },
      },
    });
    if (!appt) throw AppError.notFound('Appointment');
    if (appt.checkIn) {
      throw AppError.conflict('ALREADY_CHECKED_IN', 'This patient is already checked in for this appointment.');
    }
    if (appt.status !== 'CONFIRMED') {
      throw AppError.conflict('CHECK_IN_NOT_ELIGIBLE', `Cannot check in an appointment in status ${appt.status}.`);
    }

    const settings = await settingsOf(tx, params.tenantId);
    const earlyOpenAt = new Date(appt.startsAt.getTime() - settings.earlyCheckInMinutes * 60_000);
    const lateCutoffAt = new Date(appt.startsAt.getTime() + settings.lateGraceMinutes * 60_000);
    const isEarly = now < earlyOpenAt;
    const isLate = now > lateCutoffAt;

    if (isEarly && !params.staffMembershipId) {
      throw AppError.conflict(
        'TOO_EARLY_FOR_CHECK_IN',
        `Check-in opens ${settings.earlyCheckInMinutes} minute(s) before your appointment.`,
      );
    }
    if (isLate && !params.allowLate) {
      throw AppError.conflict(
        'CHECK_IN_WINDOW_PASSED',
        `The ${settings.lateGraceMinutes}-minute check-in grace period has passed. Ask reception for late arrival assistance.`,
      );
    }

    const timezone = await timezoneOf(tx, params.tenantId);
    const dateKey = dayToKey(localDay(appt.startsAt, timezone));
    const queueNumber = await nextQueueNumber(tx, params.tenantId, appt.branchId, appt.doctorProfileId, dateKey);

    const checkIn = await tx.patientCheckIn.create({
      data: {
        tenantId: params.tenantId,
        appointmentId: appt.id,
        patientId: appt.patientId,
        branchId: appt.branchId,
        method: params.method,
        checkedInAt: now,
        checkedInBy: params.staffMembershipId,
        isEarly,
        isLate,
        previousQueueStatus: appt.queueEntry?.status ?? 'SCHEDULED',
        notes: params.notes,
      },
    });

    const queueEntry = await tx.queueEntry.upsert({
      where: { tenantId_appointmentId: { tenantId: params.tenantId, appointmentId: appt.id } },
      create: {
        tenantId: params.tenantId,
        branchId: appt.branchId,
        doctorProfileId: appt.doctorProfileId,
        appointmentId: appt.id,
        patientId: appt.patientId,
        dateKey,
        queueNumber,
        priority: appt.priority,
        status: 'WAITING',
        arrivalAt: now,
      },
      update: {
        status: 'WAITING',
        arrivalAt: now,
        version: { increment: 1 },
      },
    });

    if (isLate) {
      await tx.noShowReview.updateMany({
        where: { tenantId: params.tenantId, appointmentId: appt.id, status: { in: ['ELIGIBLE_FOR_REVIEW', 'PENDING_REVIEW'] } },
        data: { status: 'LATE_ARRIVAL', reviewedBy: params.staffMembershipId, reviewedAt: now },
      });
    }

    await this.audit.record(tx, params.actor, {
      action: isLate ? 'no_show.late_arrival' : 'appointment.checked_in',
      entityType: 'patient_check_in',
      entityId: checkIn.id,
      tenantId: params.tenantId,
      metadata: {
        appointmentNumber: appt.appointmentNumber,
        method: params.method,
        queueNumber,
        isLate,
        isEarly,
      },
    });

    await this.outbox.enqueue(tx, {
      tenantId: params.tenantId,
      channel: 'WHATSAPP',
      template: 'queue.checked_in',
      dedupeKey: `queue-checkin:${checkIn.id}`,
      payload: {
        appointmentId: appt.id,
        queueNumber: formatQueueNumber(queueEntry.queueNumber),
        eventType: 'queue.checked_in',
      },
    });

    return {
      checkIn: {
        id: checkIn.id,
        appointmentId: checkIn.appointmentId,
        method: checkIn.method,
        checkedInAt: checkIn.checkedInAt.toISOString(),
        isEarly: checkIn.isEarly,
        isLate: checkIn.isLate,
      },
      queueEntry: {
        id: queueEntry.id,
        branchId: queueEntry.branchId,
        doctorProfileId: queueEntry.doctorProfileId,
        queueNumber: queueEntry.queueNumber,
        queueLabel: formatQueueNumber(queueEntry.queueNumber),
        status: queueEntry.status,
        priority: queueEntry.priority,
        arrivalAt: queueEntry.arrivalAt.toISOString(),
      },
    };
  }

  async getCheckIn(ctx: ClinicContext, appointmentId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const appt = await tx.appointment.findFirst({
        where: { id: appointmentId, tenantId: ctx.tenantId },
        select: { id: true, branchId: true, checkIn: true, queueEntry: true },
      });
      if (!appt) throw AppError.notFound('Appointment');
      assertBranchAllowed(access, appt.branchId);
      return {
        checkIn: appt.checkIn,
        queueEntry: appt.queueEntry
          ? { ...appt.queueEntry, queueLabel: formatQueueNumber(appt.queueEntry.queueNumber) }
          : null,
      };
    });
  }

  async checkOut(ctx: ClinicContext, appointmentId: string, dto: CheckOutDto) {
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const appt = await tx.appointment.findFirst({
        where: { id: appointmentId, tenantId: ctx.tenantId },
        select: { id: true, branchId: true, appointmentNumber: true, checkIn: { select: { id: true } } },
      });
      if (!appt) throw AppError.notFound('Appointment');
      assertBranchAllowed(access, appt.branchId);
      if (!appt.checkIn) throw AppError.conflict('NOT_CHECKED_IN', 'Patient has not checked in yet.');
      const updated = await tx.patientCheckIn.update({
        where: { id: appt.checkIn.id },
        data: { checkedOutAt: now, checkedOutBy: ctx.membershipId, ...(dto.notes ? { notes: dto.notes.trim() } : {}) },
      });
      await this.audit.record(tx, ctx, {
        action: 'appointment.checked_out',
        entityType: 'patient_check_in',
        entityId: updated.id,
        tenantId: ctx.tenantId,
        metadata: { appointmentNumber: appt.appointmentNumber },
      });
      return updated;
    });
  }

  async listQueue(ctx: ClinicContext, q: QueueQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      if (q.branchId) assertBranchAllowed(access, q.branchId);
      const timezone = await timezoneOf(tx, ctx.tenantId);
      const day = q.date ?? localDay(new Date(), timezone);
      const dateKey = dayToKey(day);
      const settings = await settingsOf(tx, ctx.tenantId);

      // Doctors see only their own queue unless they also hold CLINIC_ADMIN or RECEPTIONIST.
      const readsAll = access.roles.includes('CLINIC_ADMIN') || access.roles.includes('RECEPTIONIST');
      const ownDoc = !readsAll
        ? await tx.doctorProfile.findFirst({ where: { tenantId: ctx.tenantId, membershipId: access.membershipId }, select: { id: true } })
        : null;
      const doctorOnly = !readsAll;
      const rows = await tx.queueEntry.findMany({
        where: {
          tenantId: ctx.tenantId,
          dateKey,
          ...(access.branchIds ? { branchId: { in: access.branchIds } } : {}),
          ...(q.branchId ? { branchId: q.branchId } : {}),
          ...(doctorOnly ? { doctorProfileId: ownDoc?.id ?? '00000000-0000-0000-0000-000000000000' } : q.doctorId ? { doctorProfileId: q.doctorId } : {}),
          ...(q.status ? { status: q.status } : {}),
          ...(q.priority ? { priority: q.priority } : {}),
          ...(q.appointmentType === 'WALK_IN' ? { appointment: { isWalkIn: true } } : {}),
          ...(q.appointmentType === 'BOOKED' ? { appointment: { isWalkIn: false } } : {}),
        },
        include: {
          patient: { select: { id: true, fullName: true, phoneLast4: true } },
          branch: { select: { id: true, name: true } },
          doctorProfile: {
            select: {
              id: true,
              consultationMinutes: true,
              membership: { select: { displayName: true } },
            },
          },
          appointment: {
            select: {
              id: true,
              appointmentNumber: true,
              startsAt: true,
              endsAt: true,
              isWalkIn: true,
              status: true,
              visitReason: true,
            },
          },
        },
      });

      const sorted = [...rows].sort((a, b) => {
        if (settings.queuePriorityFirst) {
          const pDiff = priorityRank(a.priority) - priorityRank(b.priority);
          if (pDiff !== 0) return pDiff;
        }
        return a.arrivalAt.getTime() - b.arrivalAt.getTime() || a.queueNumber - b.queueNumber;
      });

      const waitingAheadByDoctor = new Map<string, number>();
      const items = sorted.map((r) => {
        const ahead = waitingAheadByDoctor.get(r.doctorProfileId) ?? 0;
        const isWaiting = r.status === 'WAITING' || r.status === 'CHECKED_IN';
        const consultMins = r.doctorProfile.consultationMinutes ?? null;
        const position = isWaiting ? ahead + 1 : null;
        const estimatedWaitMinutes = isWaiting && consultMins ? ahead * consultMins : null;
        if (isWaiting || r.status === 'CALLED' || r.status === 'IN_CONSULTATION') {
          waitingAheadByDoctor.set(r.doctorProfileId, ahead + 1);
        }
        const waitMinutes = Math.max(
          0,
          Math.round((((r.consultationStartedAt ?? r.completedAt ?? new Date()).getTime()) - r.arrivalAt.getTime()) / 60_000),
        );
        return {
          id: r.id,
          queueNumber: r.queueNumber,
          queueLabel: formatQueueNumber(r.queueNumber),
          status: r.status,
          priority: r.priority,
          priorityReason: r.priorityReason,
          version: r.version,
          date: day,
          position,
          patientsAhead: isWaiting ? ahead : null,
          estimatedWaitMinutes,
          waitingMinutes: waitMinutes,
          arrivalAt: r.arrivalAt.toISOString(),
          calledAt: r.calledAt?.toISOString() ?? null,
          consultationStartedAt: r.consultationStartedAt?.toISOString() ?? null,
          completedAt: r.completedAt?.toISOString() ?? null,
          patient: {
            id: r.patient.id,
            fullName: r.patient.fullName,
            phoneMasked: r.patient.phoneLast4 ? `••••${r.patient.phoneLast4}` : null,
          },
          branch: r.branch,
          doctor: {
            id: r.doctorProfile.id,
            displayName: r.doctorProfile.membership.displayName,
          },
          appointment: {
            id: r.appointment.id,
            appointmentNumber: r.appointment.appointmentNumber,
            startsAt: r.appointment.startsAt.toISOString(),
            endsAt: r.appointment.endsAt.toISOString(),
            status: r.appointment.status,
            isWalkIn: r.appointment.isWalkIn,
            visitReason: r.appointment.visitReason,
          },
        };
      });

      return { date: day, timezone, queuePriorityFirst: settings.queuePriorityFirst, items };
    });
  }

  async getDoctorQueue(ctx: ClinicContext, doctorId: string, q: QueueQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const readsAll = access.roles.includes('CLINIC_ADMIN') || access.roles.includes('RECEPTIONIST');
      if (!readsAll) {
        const ownDoc = await tx.doctorProfile.findFirst({ where: { tenantId: ctx.tenantId, membershipId: access.membershipId }, select: { id: true } });
        if (ownDoc?.id !== doctorId) throw AppError.notFound('Doctor queue');
      }
      return this.listQueue(ctx, { ...q, doctorId });
    });
  }

  async callNext(ctx: ClinicContext, dto: CallNextDto) {
    const now = new Date();
    const updated = await this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      assertBranchAllowed(access, dto.branchId);
      const readsAll = access.roles.includes('CLINIC_ADMIN') || access.roles.includes('RECEPTIONIST');
      if (!readsAll) {
        const ownDoc = await tx.doctorProfile.findFirst({ where: { tenantId: ctx.tenantId, membershipId: access.membershipId }, select: { id: true } });
        if (ownDoc?.id !== dto.doctorId) {
          throw AppError.forbidden('QUEUE_FORBIDDEN', 'You can only call patients from your own queue.');
        }
      }
      const timezone = await timezoneOf(tx, ctx.tenantId);
      const dateKey = dayToKey(dto.date ?? localDay(now, timezone));
      const settings = await settingsOf(tx, ctx.tenantId);

      // Atomic FOR UPDATE SKIP LOCKED prevents two staff members from calling the same patient.
      const orderSql = settings.queuePriorityFirst
        ? `CASE priority WHEN 'EMERGENCY' THEN 0 WHEN 'PRIORITY' THEN 1 ELSE 2 END ASC, arrival_at ASC, queue_number ASC`
        : `arrival_at ASC, queue_number ASC`;

      const [next] = await tx.$queryRawUnsafe<{ id: string; queue_number: number; appointment_id: string }[]>(
        `SELECT id, queue_number, appointment_id
         FROM queue_entries
         WHERE tenant_id = $1::uuid
           AND branch_id = $2::uuid
           AND doctor_profile_id = $3::uuid
           AND date_key = $4
           AND status = 'WAITING'
         ORDER BY ${orderSql}
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        ctx.tenantId,
        dto.branchId,
        dto.doctorId,
        dateKey,
      );
      if (!next) {
        throw AppError.conflict('QUEUE_EMPTY', 'No waiting patients are currently available to call.');
      }

      const row = await tx.queueEntry.update({
        where: { id: next.id },
        data: { status: 'CALLED', calledAt: now, calledBy: ctx.membershipId, version: { increment: 1 } },
      });
      await this.audit.record(tx, ctx, {
        action: 'queue.called',
        entityType: 'queue_entry',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: { queueNumber: row.queueNumber },
      });
      await this.outbox.enqueue(tx, {
        tenantId: ctx.tenantId,
        channel: 'WHATSAPP',
        template: 'queue.called',
        dedupeKey: `queue-called:${row.id}:${row.version}`,
        payload: { appointmentId: row.appointmentId, queueNumber: formatQueueNumber(row.queueNumber), eventType: 'queue.called' },
      });
      return row;
    });

    this.events.emit({
      tenantId: ctx.tenantId,
      branchId: updated.branchId,
      doctorProfileId: updated.doctorProfileId,
      queueEntryId: updated.id,
      event: 'queue.called',
    });
    return { ...updated, queueLabel: formatQueueNumber(updated.queueNumber) };
  }

  async transition(
    ctx: ClinicContext,
    id: string,
    nextStatus: 'CALLED' | 'IN_CONSULTATION' | 'COMPLETED' | 'WAITING',
    dto: QueueActionDto,
  ) {
    const now = new Date();
    const updated = await this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const existing = await tx.queueEntry.findFirst({
        where: { id, tenantId: ctx.tenantId },
        include: { appointment: { select: { id: true, status: true, appointmentNumber: true } } },
      });
      if (!existing) throw AppError.notFound('Queue entry');
      assertBranchAllowed(access, existing.branchId);
      const readsAll = access.roles.includes('CLINIC_ADMIN') || access.roles.includes('RECEPTIONIST');
      if (!readsAll) {
        const ownDoc = await tx.doctorProfile.findFirst({ where: { tenantId: ctx.tenantId, membershipId: access.membershipId }, select: { id: true } });
        if (ownDoc?.id !== existing.doctorProfileId) {
          throw AppError.forbidden('QUEUE_FORBIDDEN', 'You can only update your own assigned patients.');
        }
      }
      if (dto.expectedVersion !== undefined && existing.version !== dto.expectedVersion) {
        throw AppError.conflict('QUEUE_CONFLICT', 'This queue entry was updated by someone else. Refresh and try again.');
      }
      if (!QUEUE_TRANSITIONS[existing.status as QueueStatus].includes(nextStatus)) {
        throw AppError.conflict('INVALID_QUEUE_TRANSITION', `Cannot transition queue entry from ${existing.status} to ${nextStatus}.`);
      }

      const res = await tx.queueEntry.updateMany({
        where: { id: existing.id, tenantId: ctx.tenantId, version: existing.version },
        data: {
          status: nextStatus,
          ...(nextStatus === 'CALLED' ? { calledAt: now, calledBy: ctx.membershipId } : {}),
          ...(nextStatus === 'IN_CONSULTATION' ? { consultationStartedAt: now } : {}),
          ...(nextStatus === 'COMPLETED' ? { completedAt: now } : {}),
          version: { increment: 1 },
        },
      });
      if (res.count === 0) {
        throw AppError.conflict('QUEUE_CONFLICT', 'Queue entry was modified concurrently.');
      }

      if (nextStatus === 'COMPLETED' && APPOINTMENT_TRANSITIONS[existing.appointment.status].includes('COMPLETED')) {
        await tx.appointment.update({
          where: { id: existing.appointment.id },
          data: { status: 'COMPLETED', completedAt: now },
        });
        const statusLog = await tx.appointmentStatusLog.create({
          data: {
            tenantId: ctx.tenantId,
            appointmentId: existing.appointment.id,
            fromStatus: existing.appointment.status,
            toStatus: 'COMPLETED',
            actorType: 'USER',
            actorId: ctx.userId,
            actorName: ctx.name,
            reason: 'Consultation completed via patient queue.',
          },
        });
        await this.outbox.enqueueAppointmentEvent(tx, {
          tenantId: ctx.tenantId,
          appointmentId: existing.appointment.id,
          statusLogId: statusLog.id,
          eventType: 'appointment.completed',
          metadata: {
            branchId: existing.branchId,
            doctorProfileId: existing.doctorProfileId,
            appointmentNumber: existing.appointment.appointmentNumber,
            status: 'COMPLETED',
            fromStatus: existing.appointment.status,
          },
        });
        await scheduleFeedbackForCompletedAppointmentTx(tx, ctx.tenantId, existing.appointment.id, now);
      }

      const auditAction = nextStatus === 'CALLED'
        ? 'queue.called'
        : nextStatus === 'IN_CONSULTATION'
          ? 'queue.consultation_started'
          : nextStatus === 'COMPLETED'
            ? 'queue.completed'
            : 'queue.returned_to_waiting';
      await this.audit.record(tx, ctx, {
        action: auditAction,
        entityType: 'queue_entry',
        entityId: existing.id,
        tenantId: ctx.tenantId,
        metadata: { queueNumber: existing.queueNumber, fromStatus: existing.status, toStatus: nextStatus, ...(dto.reason ? { reason: dto.reason } : {}) },
      });

      return tx.queueEntry.findUniqueOrThrow({ where: { id: existing.id } });
    });

    const eventMap = {
      CALLED: 'queue.called',
      IN_CONSULTATION: 'queue.consultation_started',
      COMPLETED: 'queue.completed',
      WAITING: 'queue.returned_to_waiting',
    } as const;
    this.events.emit({
      tenantId: ctx.tenantId,
      branchId: updated.branchId,
      doctorProfileId: updated.doctorProfileId,
      queueEntryId: updated.id,
      event: eventMap[nextStatus],
    });
    return { ...updated, queueLabel: formatQueueNumber(updated.queueNumber) };
  }

  async changePriority(ctx: ClinicContext, id: string, dto: ChangeQueuePriorityDto) {
    const updated = await this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const existing = await tx.queueEntry.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!existing) throw AppError.notFound('Queue entry');
      assertBranchAllowed(access, existing.branchId);
      if (dto.expectedVersion !== undefined && existing.version !== dto.expectedVersion) {
        throw AppError.conflict('QUEUE_CONFLICT', 'Queue entry was modified concurrently.');
      }
      // Preserves original arrivalAt! Only priority and audit reason change.
      const row = await tx.queueEntry.update({
        where: { id: existing.id },
        data: { priority: dto.priority, priorityReason: dto.priorityReason.trim(), version: { increment: 1 } },
      });
      await tx.appointment.update({
        where: { id: existing.appointmentId },
        data: { priority: dto.priority },
      });
      await this.audit.record(tx, ctx, {
        action: 'queue.priority_changed',
        entityType: 'queue_entry',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: { fromPriority: existing.priority, toPriority: dto.priority, reason: dto.priorityReason.trim() },
      });
      return row;
    });
    this.events.emit({
      tenantId: ctx.tenantId,
      branchId: updated.branchId,
      doctorProfileId: updated.doctorProfileId,
      queueEntryId: updated.id,
      event: 'queue.priority_changed',
    });
    return { ...updated, queueLabel: formatQueueNumber(updated.queueNumber) };
  }
}

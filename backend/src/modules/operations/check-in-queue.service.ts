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
import { timezoneOf } from '../scheduling/rules.js';
import { addDays, localDay } from '../scheduling/time.js';
import { scheduleFeedbackForCompletedAppointmentTx } from './feedback.service.js';
import type {
  CallNextDto, ChangeQueuePriorityDto, CheckInDto, CheckOutDto, QueueActionDto,
  QueueQuery, ReorderQueueDto, SelfCheckInDto,
} from './operations.dto.js';
import { effectiveQueueConfigTx, generateOpaqueToken, hashOpaqueToken } from './queue-config.service.js';
import { QueueEventsService, type QueueEventType } from './queue-events.service.js';
import {
  estimateWaitTime, formatTokenCode, localMinuteOf,
  type BreakWindow, type ShiftWindow,
} from './queue-wait-estimator.js';

export const QUEUE_TRANSITIONS: Record<QueueStatus, readonly QueueStatus[]> = {
  SCHEDULED: ['CHECKED_IN', 'WAITING', 'CANCELLED', 'NO_SHOW'],
  CHECKED_IN: ['WAITING', 'CALLED', 'SKIPPED', 'CANCELLED', 'NO_SHOW'],
  WAITING: ['CALLED', 'SKIPPED', 'CANCELLED', 'NO_SHOW'],
  CALLED: ['IN_CONSULTATION', 'WAITING', 'SKIPPED', 'CANCELLED', 'NO_SHOW'],
  SKIPPED: ['WAITING', 'CALLED', 'CANCELLED', 'NO_SHOW'],
  IN_CONSULTATION: ['COMPLETED', 'WAITING', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
  NO_SHOW: [],
};

export function priorityRank(p: QueuePriority): number {
  if (p === 'EMERGENCY') return 0;
  if (p === 'PRIORITY') return 1;
  return 2;
}

export function dayToKey(day: string): string {
  return day.replaceAll('-', '');
}

export function isoWeekdayOf(day: string): number {
  const d = new Date(`${day}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

export async function nextQueueNumber(
  tx: Tx,
  tenantId: string,
  branchId: string,
  doctorProfileId: string,
  sequenceKey: string,
): Promise<number> {
  const [row] = await tx.$queryRaw<{ last_value: number }[]>`
    INSERT INTO queue_sequences (tenant_id, branch_id, doctor_profile_id, date_key, last_value)
    VALUES (${tenantId}::uuid, ${branchId}::uuid, ${doctorProfileId}::uuid, ${sequenceKey}, 1)
    ON CONFLICT (tenant_id, branch_id, doctor_profile_id, date_key)
    DO UPDATE SET last_value = queue_sequences.last_value + 1
    RETURNING last_value
  `;
  return row.last_value;
}

export function formatQueueNumber(num: number): string {
  return String(num).padStart(3, '0');
}

export async function loadDoctorWaitContext(
  tx: Tx,
  tenantId: string,
  doctorIds: string[],
  branchIds: string[],
  day: string,
  now: Date,
  useObservedDuration: boolean,
): Promise<{
  observedByDoctor: Map<string, number[]>;
  shiftsByKey: Map<string, ShiftWindow[]>;
  breaksByDoctor: Map<string, BreakWindow[]>;
}> {
  const observedByDoctor = new Map<string, number[]>();
  const shiftsByKey = new Map<string, ShiftWindow[]>();
  const breaksByDoctor = new Map<string, BreakWindow[]>();
  if (doctorIds.length === 0) return { observedByDoctor, shiftsByKey, breaksByDoctor };

  const uniqueDocs = [...new Set(doctorIds)];
  const uniqueBranches = [...new Set(branchIds)];
  const weekday = isoWeekdayOf(day);
  const since = new Date(now.getTime() - 14 * 86_400_000);
  const dayDate = new Date(`${day}T00:00:00.000Z`);

  const [completed, schedules] = await Promise.all([
    useObservedDuration
      ? tx.queueEntry.findMany({
          where: {
            tenantId,
            doctorProfileId: { in: uniqueDocs },
            status: 'COMPLETED',
            consultationStartedAt: { not: null },
            completedAt: { gte: since },
          },
          select: { doctorProfileId: true, consultationStartedAt: true, completedAt: true },
          orderBy: { completedAt: 'desc' },
          take: 250,
        })
      : Promise.resolve([]),
    tx.doctorSchedule.findMany({
      where: {
        tenantId,
        doctorProfileId: { in: uniqueDocs },
        effectiveFrom: { lte: dayDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: dayDate } }],
      },
      orderBy: { effectiveFrom: 'desc' },
      include: {
        sessions: {
          where: { weekday, branchId: { in: uniqueBranches } },
          select: {
            branchId: true,
            startMinute: true,
            endMinute: true,
            breaks: { select: { startMinute: true, endMinute: true } },
          },
        },
      },
    }),
  ]);

  for (const row of completed) {
    if (!row.consultationStartedAt || !row.completedAt) continue;
    const mins = (row.completedAt.getTime() - row.consultationStartedAt.getTime()) / 60_000;
    if (mins < 2 || mins > 120) continue;
    const list = observedByDoctor.get(row.doctorProfileId) ?? [];
    if (list.length < 40) list.push(mins);
    observedByDoctor.set(row.doctorProfileId, list);
  }

  const seenDocSched = new Set<string>();
  for (const sched of schedules) {
    if (seenDocSched.has(sched.doctorProfileId)) continue;
    seenDocSched.add(sched.doctorProfileId);
    for (const s of sched.sessions) {
      const k = `${s.branchId}:${sched.doctorProfileId}`;
      const list = shiftsByKey.get(k) ?? [];
      list.push({ startMin: s.startMinute, endMin: s.endMinute });
      shiftsByKey.set(k, list);
      if (s.breaks.length > 0) {
        const bList = breaksByDoctor.get(sched.doctorProfileId) ?? [];
        for (const br of s.breaks) bList.push({ startMin: br.startMinute, endMin: br.endMinute });
        breaksByDoctor.set(sched.doctorProfileId, bList);
      }
    }
  }

  return { observedByDoctor, shiftsByKey, breaksByDoctor };
}

type QueueTransitionTarget =
  | 'CALLED'
  | 'IN_CONSULTATION'
  | 'COMPLETED'
  | 'SKIPPED'
  | 'CANCELLED'
  | 'NO_SHOW'
  | 'WAITING';

@Injectable()
export class CheckInQueueService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly events: QueueEventsService,
  ) {}

  private async recordHistoryTx(
    tx: Tx,
    params: {
      tenantId: string;
      queueEntryId: string;
      fromStatus: QueueStatus | null;
      toStatus: QueueStatus;
      action: string;
      actor: ClinicContext | null;
      reason?: string | null;
      metadata?: Record<string, string | number | boolean | null>;
    },
  ) {
    await tx.queueTokenHistory.create({
      data: {
        tenantId: params.tenantId,
        queueEntryId: params.queueEntryId,
        fromStatus: params.fromStatus,
        toStatus: params.toStatus,
        action: params.action,
        actorType: params.actor ? 'USER' : 'SYSTEM',
        actorId: params.actor?.userId ?? null,
        actorName: params.actor?.name ?? null,
        reason: params.reason?.trim() || null,
        metadata: params.metadata ?? {},
      },
    });
  }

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
      const { raw, hash } = generateOpaqueToken(24);
      await tx.appointment.update({
        where: { id: appt.id },
        data: { checkInTokenHash: hash },
      });
      return { appointmentId: appt.id, token: raw };
    });
  }

  async issueTrackingLink(ctx: ClinicContext, queueEntryId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const entry = await tx.queueEntry.findFirst({
        where: { id: queueEntryId, tenantId: ctx.tenantId },
        select: { id: true, branchId: true, status: true, tokenCode: true, queueNumber: true },
      });
      if (!entry) throw AppError.notFound('Queue entry');
      assertBranchAllowed(access, entry.branchId);
      const { raw, hash } = generateOpaqueToken(24);
      await tx.queueEntry.update({
        where: { id: entry.id },
        data: { publicTokenHash: hash },
      });
      await this.recordHistoryTx(tx, {
        tenantId: ctx.tenantId,
        queueEntryId: entry.id,
        fromStatus: entry.status,
        toStatus: entry.status,
        action: 'queue.tracking_link_issued',
        actor: ctx,
      });
      await this.audit.record(tx, ctx, {
        action: 'queue.tracking_link_issued',
        entityType: 'queue_entry',
        entityId: entry.id,
        tenantId: ctx.tenantId,
        metadata: { tokenCode: entry.tokenCode || formatQueueNumber(entry.queueNumber) },
      });
      return {
        queueEntryId: entry.id,
        tokenCode: entry.tokenCode || formatTokenCode('T', entry.queueNumber, 3),
        token: raw,
        path: `/q/${raw}`,
      };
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
      const { timingSafeEqual } = await import('node:crypto');
      const expected = Buffer.from(appt.checkInTokenHash, 'hex');
      const actual = Buffer.from(hashOpaqueToken(dto.token), 'hex');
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
        queueEntry: { select: { id: true, status: true, queueNumber: true, tokenCode: true } },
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
    const [queueCfg, roomCfg, sessionRow] = await Promise.all([
      effectiveQueueConfigTx(tx, params.tenantId, appt.branchId),
      tx.queueDoctorRoom.findUnique({
        where: {
          tenantId_branchId_doctorProfileId: {
            tenantId: params.tenantId,
            branchId: appt.branchId,
            doctorProfileId: appt.doctorProfileId,
          },
        },
        select: { consultationRoom: true, tokenPrefix: true, isActive: true },
      }),
      tx.queueSession.findUnique({
        where: {
          tenantId_branchId_doctorProfileId_dateKey: {
            tenantId: params.tenantId,
            branchId: appt.branchId,
            doctorProfileId: appt.doctorProfileId,
            dateKey,
          },
        },
        select: { id: true, status: true, consultationRoom: true },
      }),
    ]);

    if (sessionRow?.status === 'CLOSED') {
      throw AppError.conflict('QUEUE_CLOSED', 'This doctor queue is closed for the selected day.');
    }

    const sequenceKey = queueCfg.resetPolicy === 'NEVER' ? 'ALLDAYS1' : dateKey;
    const queueNumber = await nextQueueNumber(tx, params.tenantId, appt.branchId, appt.doctorProfileId, sequenceKey);
    const effectivePrefix = (roomCfg?.isActive && roomCfg.tokenPrefix) ? roomCfg.tokenPrefix : queueCfg.tokenPrefix;
    const tokenCode = formatTokenCode(effectivePrefix, queueNumber, queueCfg.numberPadding);
    const consultationRoom = sessionRow?.consultationRoom ?? (roomCfg?.isActive ? roomCfg.consultationRoom : null) ?? null;
    const tracking = generateOpaqueToken(24);

    // Ensure a daily queue session record exists for this branch + doctor + day.
    if (!sessionRow) {
      await tx.queueSession.createMany({
        data: [{
          tenantId: params.tenantId,
          branchId: appt.branchId,
          doctorProfileId: appt.doctorProfileId,
          dateKey,
          status: 'OPEN',
          consultationRoom,
          openedAt: now,
          updatedBy: params.staffMembershipId,
        }],
        skipDuplicates: true,
      });
    }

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
        tokenCode,
        publicTokenHash: tracking.hash,
        consultationRoom,
        priority: appt.priority,
        status: 'WAITING',
        arrivalAt: now,
      },
      update: {
        status: 'WAITING',
        arrivalAt: now,
        consultationRoom,
        ...(appt.queueEntry?.tokenCode ? {} : { tokenCode }),
        version: { increment: 1 },
      },
    });

    await this.recordHistoryTx(tx, {
      tenantId: params.tenantId,
      queueEntryId: queueEntry.id,
      fromStatus: appt.queueEntry?.status ?? null,
      toStatus: 'WAITING',
      action: 'queue.token_issued',
      actor: params.actor,
      reason: params.notes,
      metadata: { tokenCode: queueEntry.tokenCode, method: params.method, isLate, isEarly },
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
        tokenCode: queueEntry.tokenCode,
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
        queueNumber: queueEntry.tokenCode || formatQueueNumber(queueEntry.queueNumber),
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
        tokenCode: queueEntry.tokenCode || formatTokenCode('T', queueEntry.queueNumber, 3),
        consultationRoom: queueEntry.consultationRoom,
        status: queueEntry.status,
        priority: queueEntry.priority,
        arrivalAt: queueEntry.arrivalAt.toISOString(),
        trackingPath: queueCfg.patientAccessEnabled ? `/q/${tracking.raw}` : null,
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
          ? {
              ...appt.queueEntry,
              queueLabel: formatQueueNumber(appt.queueEntry.queueNumber),
              tokenCode: appt.queueEntry.tokenCode || formatTokenCode('T', appt.queueEntry.queueNumber, 3),
            }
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
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      if (q.branchId) assertBranchAllowed(access, q.branchId);
      const timezone = await timezoneOf(tx, ctx.tenantId);
      const day = q.date ?? localDay(now, timezone);
      const dateKey = dayToKey(day);
      const [settings, queueCfg] = await Promise.all([
        settingsOf(tx, ctx.tenantId),
        effectiveQueueConfigTx(tx, ctx.tenantId, q.branchId),
      ]);

      const readsAll = access.roles.includes('CLINIC_ADMIN') || access.roles.includes('RECEPTIONIST');
      const ownDoc = !readsAll
        ? await tx.doctorProfile.findFirst({ where: { tenantId: ctx.tenantId, membershipId: access.membershipId }, select: { id: true } })
        : null;
      const doctorOnly = !readsAll;
      const search = q.search?.trim().toLowerCase() ?? '';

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
              specialization: true,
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

      const docIds = rows.map((r) => r.doctorProfileId);
      const brIds = rows.map((r) => r.branchId);
      const [waitCtx, sessions] = await Promise.all([
        loadDoctorWaitContext(tx, ctx.tenantId, docIds, brIds, day, now, queueCfg.useObservedDuration),
        docIds.length > 0
          ? tx.queueSession.findMany({
              where: { tenantId: ctx.tenantId, dateKey, doctorProfileId: { in: [...new Set(docIds)] } },
              select: { branchId: true, doctorProfileId: true, status: true, consultationRoom: true },
            })
          : Promise.resolve([]),
      ]);
      const sessionMap = new Map(sessions.map((s) => [`${s.branchId}:${s.doctorProfileId}`, s]));

      const sorted = [...rows].sort((a, b) => {
        if (settings.queuePriorityFirst) {
          const pDiff = priorityRank(a.priority) - priorityRank(b.priority);
          if (pDiff !== 0) return pDiff;
        }
        return (
          a.manualOrderOffset - b.manualOrderOffset
          || a.arrivalAt.getTime() - b.arrivalAt.getTime()
          || a.queueNumber - b.queueNumber
        );
      });

      const activeAheadByKey = new Map<string, { status: 'CHECKED_IN' | 'WAITING' | 'CALLED' | 'IN_CONSULTATION'; consultationStartedAt: Date | null }[]>();
      // Seed IN_CONSULTATION and CALLED rows first so WAITING items account for the patient currently inside.
      for (const r of sorted) {
        if (r.status === 'IN_CONSULTATION' || r.status === 'CALLED') {
          const k = `${r.branchId}:${r.doctorProfileId}`;
          const list = activeAheadByKey.get(k) ?? [];
          list.push({ status: r.status, consultationStartedAt: r.consultationStartedAt });
          activeAheadByKey.set(k, list);
        }
      }

      const currentLocalMinute = day === localDay(now, timezone) ? localMinuteOf(now, timezone) : undefined;
      const items = sorted.map((r) => {
        const k = `${r.branchId}:${r.doctorProfileId}`;
        const aheadItems = activeAheadByKey.get(k) ?? [];
        const isWaiting = r.status === 'WAITING' || r.status === 'CHECKED_IN';
        const aheadCount = isWaiting ? aheadItems.length : 0;
        const estimate = isWaiting
          ? estimateWaitTime({
              aheadItems,
              baseDurationMinutes: r.doctorProfile.consultationMinutes ?? queueCfg.defaultConsultationMinutes,
              observedDurationsMinutes: waitCtx.observedByDoctor.get(r.doctorProfileId),
              useObservedDuration: queueCfg.useObservedDuration,
              minObservedSamples: queueCfg.minObservedSamples,
              now,
              currentLocalMinute,
              shifts: waitCtx.shiftsByKey.get(k),
              breaks: waitCtx.breaksByDoctor.get(r.doctorProfileId),
            })
          : null;
        if (isWaiting) {
          aheadItems.push({ status: r.status as 'CHECKED_IN' | 'WAITING', consultationStartedAt: null });
          activeAheadByKey.set(k, aheadItems);
        }
        const waitMinutes = Math.max(
          0,
          Math.round((((r.consultationStartedAt ?? r.completedAt ?? now).getTime()) - r.arrivalAt.getTime()) / 60_000),
        );
        const sess = sessionMap.get(k);
        const tokenCode = r.tokenCode || formatTokenCode(queueCfg.tokenPrefix, r.queueNumber, queueCfg.numberPadding);
        return {
          id: r.id,
          queueNumber: r.queueNumber,
          queueLabel: formatQueueNumber(r.queueNumber),
          tokenCode,
          status: r.status,
          statusNote: r.statusNote,
          priority: r.priority,
          priorityReason: r.priorityReason,
          manualOrderOffset: r.manualOrderOffset,
          consultationRoom: r.consultationRoom ?? sess?.consultationRoom ?? null,
          sessionStatus: sess?.status ?? 'OPEN',
          recallCount: r.recallCount,
          lastRecalledAt: r.lastRecalledAt?.toISOString() ?? null,
          hasTrackingLink: Boolean(r.publicTokenHash),
          version: r.version,
          date: day,
          position: isWaiting ? aheadCount + 1 : null,
          patientsAhead: isWaiting ? aheadCount : null,
          estimatedWaitMinutes: estimate?.estimatedWaitMinutes ?? null,
          estimatedWait: estimate,
          waitingMinutes: waitMinutes,
          arrivalAt: r.arrivalAt.toISOString(),
          calledAt: r.calledAt?.toISOString() ?? null,
          consultationStartedAt: r.consultationStartedAt?.toISOString() ?? null,
          completedAt: r.completedAt?.toISOString() ?? null,
          skippedAt: r.skippedAt?.toISOString() ?? null,
          cancelledAt: r.cancelledAt?.toISOString() ?? null,
          noShowAt: r.noShowAt?.toISOString() ?? null,
          patient: {
            id: r.patient.id,
            fullName: r.patient.fullName,
            phoneMasked: r.patient.phoneLast4 ? `••••${r.patient.phoneLast4}` : null,
          },
          branch: r.branch,
          doctor: {
            id: r.doctorProfile.id,
            displayName: r.doctorProfile.membership.displayName,
            specialization: r.doctorProfile.specialization,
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

      const filtered = search
        ? items.filter((item) =>
            item.tokenCode.toLowerCase().includes(search)
            || item.patient.fullName.toLowerCase().includes(search)
            || item.appointment.appointmentNumber.toLowerCase().includes(search))
        : items;

      return {
        date: day,
        timezone,
        queuePriorityFirst: settings.queuePriorityFirst,
        lastUpdatedAt: now.toISOString(),
        items: filtered,
      };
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

  async history(ctx: ClinicContext, queueEntryId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const entry = await tx.queueEntry.findFirst({
        where: { id: queueEntryId, tenantId: ctx.tenantId },
        select: { id: true, branchId: true, doctorProfileId: true },
      });
      if (!entry) throw AppError.notFound('Queue entry');
      assertBranchAllowed(access, entry.branchId);
      const readsAll = access.roles.includes('CLINIC_ADMIN') || access.roles.includes('RECEPTIONIST');
      if (!readsAll) {
        const ownDoc = await tx.doctorProfile.findFirst({ where: { tenantId: ctx.tenantId, membershipId: access.membershipId }, select: { id: true } });
        if (ownDoc?.id !== entry.doctorProfileId) throw AppError.notFound('Queue entry');
      }
      return tx.queueTokenHistory.findMany({
        where: { tenantId: ctx.tenantId, queueEntryId },
        orderBy: { createdAt: 'desc' },
      });
    });
  }

  async eligibleAppointments(ctx: ClinicContext, q: { date?: string; branchId?: string; doctorId?: string }) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      if (q.branchId) assertBranchAllowed(access, q.branchId);
      const readsAll = access.roles.includes('CLINIC_ADMIN') || access.roles.includes('RECEPTIONIST');
      const ownDoc = !readsAll
        ? await tx.doctorProfile.findFirst({ where: { tenantId: ctx.tenantId, membershipId: access.membershipId }, select: { id: true } })
        : null;
      const timezone = await timezoneOf(tx, ctx.tenantId);
      const day = q.date ?? localDay(new Date(), timezone);
      const rows = await tx.appointment.findMany({
        where: {
          tenantId: ctx.tenantId,
          status: 'CONFIRMED',
          startsAt: { gte: new Date(`${day}T00:00:00Z`), lt: new Date(`${addDays(day, 1)}T00:00:00Z`) },
          queueEntry: { is: null },
          ...(access.branchIds ? { branchId: { in: access.branchIds } } : {}),
          ...(q.branchId ? { branchId: q.branchId } : {}),
          ...(!readsAll ? { doctorProfileId: ownDoc?.id ?? '00000000-0000-0000-0000-000000000000' } : q.doctorId ? { doctorProfileId: q.doctorId } : {}),
        },
        orderBy: { startsAt: 'asc' },
        take: 100,
        include: {
          patient: { select: { id: true, fullName: true, phoneLast4: true } },
          branch: { select: { id: true, name: true } },
          doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
        },
      });
      return {
        date: day,
        timezone,
        items: rows.map((r) => ({
          id: r.id,
          appointmentNumber: r.appointmentNumber,
          startsAt: r.startsAt.toISOString(),
          endsAt: r.endsAt.toISOString(),
          isWalkIn: r.isWalkIn,
          priority: r.priority,
          patient: { id: r.patient.id, fullName: r.patient.fullName, phoneMasked: r.patient.phoneLast4 ? `••••${r.patient.phoneLast4}` : null },
          branch: r.branch,
          doctor: { id: r.doctorProfile.id, displayName: r.doctorProfile.membership.displayName },
        })),
      };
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
      const [settings, sess] = await Promise.all([
        settingsOf(tx, ctx.tenantId),
        tx.queueSession.findUnique({
          where: {
            tenantId_branchId_doctorProfileId_dateKey: {
              tenantId: ctx.tenantId,
              branchId: dto.branchId,
              doctorProfileId: dto.doctorId,
              dateKey,
            },
          },
          select: { status: true },
        }),
      ]);
      if (sess?.status === 'PAUSED' || sess?.status === 'CLOSED') {
        throw AppError.conflict('QUEUE_NOT_OPEN', `Queue is currently ${sess.status.toLowerCase()}. Reopen it before calling the next token.`);
      }

      // Atomic FOR UPDATE SKIP LOCKED prevents two staff members from calling the same patient.
      const orderSql = settings.queuePriorityFirst
        ? `CASE priority WHEN 'EMERGENCY' THEN 0 WHEN 'PRIORITY' THEN 1 ELSE 2 END ASC, manual_order_offset ASC, arrival_at ASC, queue_number ASC`
        : `manual_order_offset ASC, arrival_at ASC, queue_number ASC`;

      const [next] = await tx.$queryRawUnsafe<{ id: string; queue_number: number; token_code: string; appointment_id: string }[]>(
        `SELECT id, queue_number, token_code, appointment_id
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
      await this.recordHistoryTx(tx, {
        tenantId: ctx.tenantId,
        queueEntryId: row.id,
        fromStatus: 'WAITING',
        toStatus: 'CALLED',
        action: 'queue.called',
        actor: ctx,
      });
      await this.audit.record(tx, ctx, {
        action: 'queue.called',
        entityType: 'queue_entry',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: { queueNumber: row.queueNumber, tokenCode: row.tokenCode },
      });
      await this.outbox.enqueue(tx, {
        tenantId: ctx.tenantId,
        channel: 'WHATSAPP',
        template: 'queue.called',
        dedupeKey: `queue-called:${row.id}:${row.version}`,
        payload: {
          appointmentId: row.appointmentId,
          queueNumber: row.tokenCode || formatQueueNumber(row.queueNumber),
          eventType: 'queue.called',
        },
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
    return { ...updated, queueLabel: formatQueueNumber(updated.queueNumber), tokenCode: updated.tokenCode || formatTokenCode('T', updated.queueNumber, 3) };
  }

  async recall(ctx: ClinicContext, id: string, dto: QueueActionDto) {
    const now = new Date();
    const updated = await this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const existing = await tx.queueEntry.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!existing) throw AppError.notFound('Queue entry');
      assertBranchAllowed(access, existing.branchId);
      const readsAll = access.roles.includes('CLINIC_ADMIN') || access.roles.includes('RECEPTIONIST');
      if (!readsAll) {
        const ownDoc = await tx.doctorProfile.findFirst({ where: { tenantId: ctx.tenantId, membershipId: access.membershipId }, select: { id: true } });
        if (ownDoc?.id !== existing.doctorProfileId) throw AppError.forbidden('QUEUE_FORBIDDEN', 'You can only recall your own patients.');
      }
      if (existing.status !== 'CALLED' && existing.status !== 'SKIPPED') {
        throw AppError.conflict('INVALID_QUEUE_TRANSITION', 'Only CALLED or SKIPPED tokens can be re-called.');
      }
      const row = await tx.queueEntry.update({
        where: { id: existing.id },
        data: {
          status: 'CALLED',
          calledAt: now,
          calledBy: ctx.membershipId,
          recallCount: { increment: 1 },
          lastRecalledAt: now,
          ...(dto.reason ? { statusNote: dto.reason.trim() } : {}),
          version: { increment: 1 },
        },
      });
      await this.recordHistoryTx(tx, {
        tenantId: ctx.tenantId,
        queueEntryId: row.id,
        fromStatus: existing.status,
        toStatus: 'CALLED',
        action: 'queue.recalled',
        actor: ctx,
        reason: dto.reason,
        metadata: { recallCount: row.recallCount },
      });
      await this.audit.record(tx, ctx, {
        action: 'queue.recalled',
        entityType: 'queue_entry',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: { tokenCode: row.tokenCode, recallCount: row.recallCount },
      });
      return row;
    });
    this.events.emit({
      tenantId: ctx.tenantId,
      branchId: updated.branchId,
      doctorProfileId: updated.doctorProfileId,
      queueEntryId: updated.id,
      event: 'queue.recalled',
    });
    return { ...updated, queueLabel: formatQueueNumber(updated.queueNumber), tokenCode: updated.tokenCode || formatTokenCode('T', updated.queueNumber, 3) };
  }

  async transition(ctx: ClinicContext, id: string, nextStatus: QueueTransitionTarget, dto: QueueActionDto) {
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
          ...(nextStatus === 'SKIPPED' ? { skippedAt: now } : {}),
          ...(nextStatus === 'CANCELLED' ? { cancelledAt: now } : {}),
          ...(nextStatus === 'NO_SHOW' ? { noShowAt: now } : {}),
          ...(dto.reason !== undefined ? { statusNote: dto.reason.trim() || null } : {}),
          version: { increment: 1 },
        },
      });
      if (res.count === 0) {
        throw AppError.conflict('QUEUE_CONFLICT', 'Queue entry was modified concurrently.');
      }

      if (nextStatus === 'COMPLETED') {
        const queueCfg = await effectiveQueueConfigTx(tx, ctx.tenantId, existing.branchId);
        if (queueCfg.syncAppointmentOnComplete && APPOINTMENT_TRANSITIONS[existing.appointment.status].includes('COMPLETED')) {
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
      }

      const auditActionMap = {
        CALLED: 'queue.called',
        IN_CONSULTATION: 'queue.consultation_started',
        COMPLETED: 'queue.completed',
        SKIPPED: 'queue.skipped',
        CANCELLED: 'queue.cancelled',
        NO_SHOW: 'queue.no_show',
        WAITING: 'queue.returned_to_waiting',
      } as const;
      const action = auditActionMap[nextStatus];
      await this.recordHistoryTx(tx, {
        tenantId: ctx.tenantId,
        queueEntryId: existing.id,
        fromStatus: existing.status,
        toStatus: nextStatus,
        action,
        actor: ctx,
        reason: dto.reason,
      });
      await this.audit.record(tx, ctx, {
        action,
        entityType: 'queue_entry',
        entityId: existing.id,
        tenantId: ctx.tenantId,
        metadata: {
          queueNumber: existing.queueNumber,
          tokenCode: existing.tokenCode,
          fromStatus: existing.status,
          toStatus: nextStatus,
          ...(dto.reason ? { reason: dto.reason } : {}),
        },
      });

      return tx.queueEntry.findUniqueOrThrow({ where: { id: existing.id } });
    });

    const eventMap: Record<QueueTransitionTarget, QueueEventType> = {
      CALLED: 'queue.called',
      IN_CONSULTATION: 'queue.consultation_started',
      COMPLETED: 'queue.completed',
      SKIPPED: 'queue.skipped',
      CANCELLED: 'queue.cancelled',
      NO_SHOW: 'queue.no_show',
      WAITING: 'queue.returned_to_waiting',
    };
    this.events.emit({
      tenantId: ctx.tenantId,
      branchId: updated.branchId,
      doctorProfileId: updated.doctorProfileId,
      queueEntryId: updated.id,
      event: eventMap[nextStatus],
    });
    return { ...updated, queueLabel: formatQueueNumber(updated.queueNumber), tokenCode: updated.tokenCode || formatTokenCode('T', updated.queueNumber, 3) };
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
      await this.recordHistoryTx(tx, {
        tenantId: ctx.tenantId,
        queueEntryId: row.id,
        fromStatus: existing.status,
        toStatus: row.status,
        action: 'queue.priority_changed',
        actor: ctx,
        reason: dto.priorityReason,
        metadata: { fromPriority: existing.priority, toPriority: dto.priority },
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
    return { ...updated, queueLabel: formatQueueNumber(updated.queueNumber), tokenCode: updated.tokenCode || formatTokenCode('T', updated.queueNumber, 3) };
  }

  async reorder(ctx: ClinicContext, id: string, dto: ReorderQueueDto) {
    const updated = await this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const existing = await tx.queueEntry.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!existing) throw AppError.notFound('Queue entry');
      assertBranchAllowed(access, existing.branchId);
      if (dto.expectedVersion !== undefined && existing.version !== dto.expectedVersion) {
        throw AppError.conflict('QUEUE_CONFLICT', 'Queue entry was modified concurrently.');
      }
      if (existing.status !== 'WAITING' && existing.status !== 'CHECKED_IN') {
        throw AppError.conflict('INVALID_QUEUE_TRANSITION', 'Only waiting tokens can be repositioned.');
      }
      const row = await tx.queueEntry.update({
        where: { id: existing.id },
        data: { manualOrderOffset: dto.manualOrderOffset, version: { increment: 1 } },
      });
      await this.recordHistoryTx(tx, {
        tenantId: ctx.tenantId,
        queueEntryId: row.id,
        fromStatus: existing.status,
        toStatus: row.status,
        action: 'queue.reordered',
        actor: ctx,
        reason: dto.reason,
        metadata: { fromOffset: existing.manualOrderOffset, toOffset: dto.manualOrderOffset },
      });
      await this.audit.record(tx, ctx, {
        action: 'queue.reordered',
        entityType: 'queue_entry',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: { fromOffset: existing.manualOrderOffset, toOffset: dto.manualOrderOffset, reason: dto.reason.trim() },
      });
      return row;
    });
    this.events.emit({
      tenantId: ctx.tenantId,
      branchId: updated.branchId,
      doctorProfileId: updated.doctorProfileId,
      queueEntryId: updated.id,
      event: 'queue.reordered',
    });
    return { ...updated, queueLabel: formatQueueNumber(updated.queueNumber), tokenCode: updated.tokenCode || formatTokenCode('T', updated.queueNumber, 3) };
  }
}

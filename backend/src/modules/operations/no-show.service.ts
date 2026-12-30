import { Injectable } from '@nestjs/common';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import { DbService } from '../../database/db.service.js';
import type { AppointmentStatus } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../notifications/outbox.service.js';
import { actorAccessOf, assertBranchAllowed } from '../appointments/appointment-visibility.js';
import { APPOINTMENT_TRANSITIONS } from '../appointments/appointments.port.js';
import { settingsOf } from '../scheduling/settings.js';
import { timezoneOf } from '../scheduling/rules.js';
import { addDays, localDay } from '../scheduling/time.js';
import type { ConfirmNoShowDto, ExcuseNoShowDto, NoShowAnalyticsQuery, NoShowReviewQuery } from './operations.dto.js';
import { QueueEventsService } from './queue-events.service.js';

const BATCH = 100;

/**
 * Background sweep called by `appointments-worker.ts`.
 * Flags confirmed, un-checked-in appointments past `noShowGraceMinutes` as ELIGIBLE_FOR_REVIEW.
 * Never silently marks appointments as confirmed NO_SHOW.
 */
export async function flagEligibleNoShowsForClinic(
  db: DbService,
  audit: AuditService,
  tenantId: string,
  now = new Date(),
): Promise<number> {
  const settings = await db.tenant({ tenantId, userId: '' }, (tx) => settingsOf(tx, tenantId));
  const graceMs = Math.max(5, settings.noShowGraceMinutes) * 60_000;
  const cutoff = new Date(now.getTime() - graceMs);

  const candidates = await db.tenant({ tenantId, userId: '' }, (tx) =>
    tx.appointment.findMany({
      where: {
        tenantId,
        status: 'CONFIRMED',
        startsAt: { lte: cutoff },
        checkIn: { is: null },
        noShowReview: { is: null },
      },
      orderBy: { startsAt: 'asc' },
      take: BATCH,
      select: { id: true, appointmentNumber: true, startsAt: true },
    }),
  );

  let flagged = 0;
  for (const appt of candidates) {
    const eligibleAt = new Date(appt.startsAt.getTime() + graceMs);
    const created = await db.tenant({ tenantId, userId: '' }, async (tx) => {
      const inserted = await tx.noShowReview.createMany({
        data: [{
          tenantId,
          appointmentId: appt.id,
          status: 'ELIGIBLE_FOR_REVIEW',
          eligibleAt,
          gracePeriodMinutes: settings.noShowGraceMinutes,
        }],
        skipDuplicates: true,
      });
      if (inserted.count === 1) {
        const review = await tx.noShowReview.findUnique({
          where: { tenantId_appointmentId: { tenantId, appointmentId: appt.id } },
          select: { id: true },
        });
        if (review) {
          await audit.record(tx, null, {
            action: 'no_show.flagged',
            entityType: 'no_show_review',
            entityId: review.id,
            tenantId,
            metadata: { appointmentNumber: appt.appointmentNumber, gracePeriodMinutes: settings.noShowGraceMinutes },
          });
        }
        return true;
      }
      return false;
    });
    if (created) flagged += 1;
  }
  return flagged;
}

@Injectable()
export class NoShowService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly events: QueueEventsService,
  ) {}

  async listReviews(ctx: ClinicContext, q: NoShowReviewQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      if (q.branchId) assertBranchAllowed(access, q.branchId);
      const timezone = await timezoneOf(tx, ctx.tenantId);
      const dayRange = q.date
        ? {
            gte: new Date(`${q.date}T00:00:00Z`),
            lt: new Date(`${addDays(q.date, 1)}T00:00:00Z`),
          }
        : undefined;

      const where = {
        tenantId: ctx.tenantId,
        ...(q.status ? { status: q.status } : {}),
        appointment: {
          ...(access.branchIds ? { branchId: { in: access.branchIds } } : {}),
          ...(q.branchId ? { branchId: q.branchId } : {}),
          ...(q.doctorId ? { doctorProfileId: q.doctorId } : {}),
          ...(dayRange ? { startsAt: dayRange } : {}),
        },
      };
      const [total, rows] = await Promise.all([
        tx.noShowReview.count({ where }),
        tx.noShowReview.findMany({
          where,
          orderBy: [{ eligibleAt: 'desc' }],
          ...toSkipTake(q),
          include: {
            appointment: {
              select: {
                id: true,
                appointmentNumber: true,
                startsAt: true,
                endsAt: true,
                status: true,
                isWalkIn: true,
                patient: { select: { id: true, fullName: true, phoneLast4: true } },
                branch: { select: { id: true, name: true } },
                doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
                checkIn: { select: { checkedInAt: true, isLate: true, method: true } },
              },
            },
          },
        }),
      ]);
      return toPage(
        rows.map((r) => ({
          id: r.id,
          appointmentId: r.appointmentId,
          status: r.status,
          reason: r.reason,
          notes: r.notes,
          eligibleAt: r.eligibleAt.toISOString(),
          gracePeriodMinutes: r.gracePeriodMinutes,
          reviewedBy: r.reviewedBy,
          reviewedAt: r.reviewedAt?.toISOString() ?? null,
          followUpSentAt: r.followUpSentAt?.toISOString() ?? null,
          timezone,
          appointment: {
            id: r.appointment.id,
            appointmentNumber: r.appointment.appointmentNumber,
            startsAt: r.appointment.startsAt.toISOString(),
            endsAt: r.appointment.endsAt.toISOString(),
            status: r.appointment.status,
            isWalkIn: r.appointment.isWalkIn,
            patientName: r.appointment.patient.fullName,
            patientPhoneMasked: r.appointment.patient.phoneLast4 ? `••••${r.appointment.patient.phoneLast4}` : null,
            branch: r.appointment.branch,
            doctor: {
              id: r.appointment.doctorProfile.id,
              displayName: r.appointment.doctorProfile.membership.displayName,
            },
            checkedInAt: r.appointment.checkIn?.checkedInAt.toISOString() ?? null,
            isLate: r.appointment.checkIn?.isLate ?? false,
          },
        })),
        total,
        q,
      );
    });
  }

  async markPendingReview(ctx: ClinicContext, appointmentId: string) {
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const appt = await tx.appointment.findFirst({
        where: { id: appointmentId, tenantId: ctx.tenantId },
        select: { id: true, branchId: true, startsAt: true, status: true },
      });
      if (!appt) throw AppError.notFound('Appointment');
      assertBranchAllowed(access, appt.branchId);
      if (appt.status !== 'CONFIRMED') {
        throw AppError.conflict('INVALID_STATUS', `Only CONFIRMED appointments can enter no-show review (got ${appt.status}).`);
      }
      const settings = await settingsOf(tx, ctx.tenantId);
      const eligibleAt = new Date(appt.startsAt.getTime() + settings.noShowGraceMinutes * 60_000);
      const review = await tx.noShowReview.upsert({
        where: { tenantId_appointmentId: { tenantId: ctx.tenantId, appointmentId } },
        create: {
          tenantId: ctx.tenantId,
          appointmentId,
          status: 'PENDING_REVIEW',
          eligibleAt,
          gracePeriodMinutes: settings.noShowGraceMinutes,
          reviewedBy: ctx.membershipId,
          reviewedAt: now,
        },
        update: {
          status: 'PENDING_REVIEW',
          reviewedBy: ctx.membershipId,
          reviewedAt: now,
        },
      });
      return review;
    });
  }

  async confirmNoShow(ctx: ClinicContext, appointmentId: string, dto: ConfirmNoShowDto) {
    const now = new Date();
    const out = await this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const appt = await tx.appointment.findFirst({
        where: { id: appointmentId, tenantId: ctx.tenantId },
        select: {
          id: true,
          appointmentNumber: true,
          branchId: true,
          doctorProfileId: true,
          status: true,
          startsAt: true,
          checkIn: { select: { id: true } },
        },
      });
      if (!appt) throw AppError.notFound('Appointment');
      assertBranchAllowed(access, appt.branchId);
      if (appt.checkIn) {
        throw AppError.conflict('PATIENT_ALREADY_CHECKED_IN', 'Cannot mark a checked-in patient as NO_SHOW.');
      }
      if (!APPOINTMENT_TRANSITIONS[appt.status as AppointmentStatus].includes('NO_SHOW')) {
        throw AppError.conflict('INVALID_TRANSITION', `Cannot mark appointment in status ${appt.status} as NO_SHOW.`);
      }
      const settings = await settingsOf(tx, ctx.tenantId);
      const eligibleAt = new Date(appt.startsAt.getTime() + settings.noShowGraceMinutes * 60_000);

      await tx.appointment.update({
        where: { id: appt.id },
        data: { status: 'NO_SHOW', noShowAt: now },
      });
      const queueUpdate = await tx.queueEntry.updateMany({
        where: { tenantId: ctx.tenantId, appointmentId: appt.id, status: { in: ['SCHEDULED', 'CHECKED_IN', 'WAITING', 'CALLED', 'SKIPPED'] } },
        data: { status: 'NO_SHOW', noShowAt: now, version: { increment: 1 } },
      });
      const statusLog = await tx.appointmentStatusLog.create({
        data: {
          tenantId: ctx.tenantId,
          appointmentId: appt.id,
          fromStatus: appt.status,
          toStatus: 'NO_SHOW',
          actorType: 'USER',
          actorId: ctx.userId,
          actorName: ctx.name,
          reason: dto.notes?.trim() || dto.reason,
          metadata: { noShowReason: dto.reason },
        },
      });
      const review = await tx.noShowReview.upsert({
        where: { tenantId_appointmentId: { tenantId: ctx.tenantId, appointmentId: appt.id } },
        create: {
          tenantId: ctx.tenantId,
          appointmentId: appt.id,
          status: 'CONFIRMED_NO_SHOW',
          reason: dto.reason,
          notes: dto.notes?.trim() || null,
          eligibleAt,
          gracePeriodMinutes: settings.noShowGraceMinutes,
          reviewedBy: ctx.membershipId,
          reviewedAt: now,
          followUpSentAt: now,
        },
        update: {
          status: 'CONFIRMED_NO_SHOW',
          reason: dto.reason,
          notes: dto.notes?.trim() || null,
          reviewedBy: ctx.membershipId,
          reviewedAt: now,
          followUpSentAt: now,
        },
      });
      await this.outbox.enqueueAppointmentEvent(tx, {
        tenantId: ctx.tenantId,
        appointmentId: appt.id,
        statusLogId: statusLog.id,
        eventType: 'appointment.no_show',
        metadata: {
          branchId: appt.branchId,
          doctorProfileId: appt.doctorProfileId,
          appointmentNumber: appt.appointmentNumber,
          status: 'NO_SHOW',
          fromStatus: appt.status,
          reason: dto.reason,
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'no_show.confirmed',
        entityType: 'no_show_review',
        entityId: review.id,
        tenantId: ctx.tenantId,
        metadata: { appointmentNumber: appt.appointmentNumber, reason: dto.reason },
      });
      return { review, queueUpdated: queueUpdate.count > 0, branchId: appt.branchId, doctorProfileId: appt.doctorProfileId, appointmentId: appt.id };
    });
    if (out.queueUpdated) {
      this.events.emit({
        tenantId: ctx.tenantId,
        branchId: out.branchId,
        doctorProfileId: out.doctorProfileId,
        queueEntryId: out.appointmentId,
        event: 'queue.no_show',
      });
    }
    return out.review;
  }

  async excuseNoShow(ctx: ClinicContext, appointmentId: string, dto: ExcuseNoShowDto) {
    const now = new Date();
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      const appt = await tx.appointment.findFirst({
        where: { id: appointmentId, tenantId: ctx.tenantId },
        select: { id: true, appointmentNumber: true, branchId: true, startsAt: true, status: true },
      });
      if (!appt) throw AppError.notFound('Appointment');
      assertBranchAllowed(access, appt.branchId);
      const settings = await settingsOf(tx, ctx.tenantId);
      const eligibleAt = new Date(appt.startsAt.getTime() + settings.noShowGraceMinutes * 60_000);
      const review = await tx.noShowReview.upsert({
        where: { tenantId_appointmentId: { tenantId: ctx.tenantId, appointmentId: appt.id } },
        create: {
          tenantId: ctx.tenantId,
          appointmentId: appt.id,
          status: 'EXCUSED_ABSENCE',
          notes: dto.notes.trim(),
          eligibleAt,
          gracePeriodMinutes: settings.noShowGraceMinutes,
          reviewedBy: ctx.membershipId,
          reviewedAt: now,
        },
        update: {
          status: 'EXCUSED_ABSENCE',
          notes: dto.notes.trim(),
          reviewedBy: ctx.membershipId,
          reviewedAt: now,
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'no_show.excused',
        entityType: 'no_show_review',
        entityId: review.id,
        tenantId: ctx.tenantId,
        metadata: { appointmentNumber: appt.appointmentNumber },
      });
      return review;
    });
  }

  async analytics(ctx: ClinicContext, q: NoShowAnalyticsQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const access = await actorAccessOf(tx, ctx);
      if (q.branchId) assertBranchAllowed(access, q.branchId);
      const timezone = await timezoneOf(tx, ctx.tenantId);
      const today = localDay(new Date(), timezone);
      const fromDay = q.from ?? addDays(today, -30);
      const toDay = q.to ?? today;

      const appts = await tx.appointment.findMany({
        where: {
          tenantId: ctx.tenantId,
          status: { in: ['CONFIRMED', 'COMPLETED', 'NO_SHOW'] },
          startsAt: {
            gte: new Date(`${fromDay}T00:00:00Z`),
            lt: new Date(`${addDays(toDay, 1)}T00:00:00Z`),
          },
          ...(access.branchIds ? { branchId: { in: access.branchIds } } : {}),
          ...(q.branchId ? { branchId: q.branchId } : {}),
          ...(q.doctorId ? { doctorProfileId: q.doctorId } : {}),
        },
        select: {
          id: true,
          status: true,
          startsAt: true,
          branch: { select: { id: true, name: true } },
          doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
          noShowReview: { select: { status: true } },
          checkIn: { select: { isLate: true } },
        },
      });

      const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);
      const byDoctor = new Map<string, { doctorId: string; displayName: string; eligible: number; confirmedNoShows: number; excused: number; lateArrivals: number }>();
      const byBranch = new Map<string, { branchId: string; name: string; eligible: number; confirmedNoShows: number; excused: number; lateArrivals: number }>();
      const byDay = new Map<string, { date: string; eligible: number; confirmedNoShows: number }>();

      let confirmedNoShows = 0;
      let excusedAbsences = 0;
      let lateArrivals = 0;

      for (const a of appts) {
        const isExcused = a.noShowReview?.status === 'EXCUSED_ABSENCE';
        const isConfirmedNoShow = a.status === 'NO_SHOW' && !isExcused;
        const isLate = Boolean(a.checkIn?.isLate || a.noShowReview?.status === 'LATE_ARRIVAL');
        if (isConfirmedNoShow) confirmedNoShows += 1;
        if (isExcused) excusedAbsences += 1;
        if (isLate) lateArrivals += 1;

        const dKey = a.doctorProfile.id;
        const dRow = byDoctor.get(dKey) ?? { doctorId: dKey, displayName: a.doctorProfile.membership.displayName, eligible: 0, confirmedNoShows: 0, excused: 0, lateArrivals: 0 };
        dRow.eligible += 1;
        if (isConfirmedNoShow) dRow.confirmedNoShows += 1;
        if (isExcused) dRow.excused += 1;
        if (isLate) dRow.lateArrivals += 1;
        byDoctor.set(dKey, dRow);

        const bKey = a.branch.id;
        const bRow = byBranch.get(bKey) ?? { branchId: bKey, name: a.branch.name, eligible: 0, confirmedNoShows: 0, excused: 0, lateArrivals: 0 };
        bRow.eligible += 1;
        if (isConfirmedNoShow) bRow.confirmedNoShows += 1;
        if (isExcused) bRow.excused += 1;
        if (isLate) bRow.lateArrivals += 1;
        byBranch.set(bKey, bRow);

        const day = localDay(a.startsAt, timezone);
        const dayRow = byDay.get(day) ?? { date: day, eligible: 0, confirmedNoShows: 0 };
        dayRow.eligible += 1;
        if (isConfirmedNoShow) dayRow.confirmedNoShows += 1;
        byDay.set(day, dayRow);
      }

      return {
        range: { from: fromDay, to: toDay, timezone },
        totals: {
          eligibleAppointments: appts.length,
          confirmedNoShows,
          excusedAbsences,
          lateArrivals,
          noShowRatePercent: pct(confirmedNoShows, appts.length),
        },
        byDoctor: Array.from(byDoctor.values()).map((r) => ({ ...r, noShowRatePercent: pct(r.confirmedNoShows, r.eligible) })),
        byBranch: Array.from(byBranch.values()).map((r) => ({ ...r, noShowRatePercent: pct(r.confirmedNoShows, r.eligible) })),
        byDay: Array.from(byDay.values()).sort((a, b) => a.date.localeCompare(b.date)).map((r) => ({ ...r, noShowRatePercent: pct(r.confirmedNoShows, r.eligible) })),
      };
    });
  }
}

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';
import { DbService, type TenantScope, type Tx } from '../../database/db.service.js';
import { conflictOf, freeSlots, planDay, type ConflictReason, type DayPlan, type DoctorRules, type Slot } from './engine.js';
import { calendarSyncHealthOf, loadRules, lockDoctor, OCCUPYING, timezoneOf } from './rules.js';
import type { AvailabilityQuery } from './scheduling.dto.js';
import { addDays, daysBetween, eachDay, localDay } from './time.js';
import { chooseBranches, findDoctor, visibilityOf } from './visibility.js';

const MAX_DAYS = 31;
const HOLD_MINUTES = 10;
/** Conflicts are looked for among this many upcoming appointments, soonest first. */
const CONFLICT_SCAN = 500;

export interface WantedSlot { doctorId: string; branchId: string; startsAt: Date; durationMinutes?: number }

export interface Conflict {
  appointmentId: string;
  startsAt: Date;
  endsAt: Date;
  status: string;
  reason: ConflictReason;
  doctor: { id: string; displayName: string };
  branch: { id: string; name: string };
}

/**
 * The one door to free times. `forDoctor` answers "what is free?"; that answer is outdated as
 * soon as it is sent. `assertFree` repeats the question under the doctor's lock and is
 * what a booking must call, in the same transaction, right before it writes.
 */
@Injectable()
export class AvailabilityService {
  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  forDoctor(ctx: ClinicContext, doctorId: string, q: AvailabilityQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const doctor = await findDoctor(tx, ctx, doctorId);
      const branchIds = doctor.membershipId === ctx.membershipId && !q.branchId ? undefined : chooseBranches(await visibilityOf(tx, ctx), q.branchId);
      return this.find(tx, ctx.tenantId, doctorId, { ...q, branchIds });
    });
  }

  /** Without a signed-in person, for callers that have already chosen the clinic, such as a chatbot. */
  async find(tx: Tx, tenantId: string, doctorId: string, q: { from?: string; to?: string; branchIds?: string[]; duration?: number }) {
    const now = new Date();
    const timezone = await timezoneOf(tx, tenantId);
    const from = q.from ?? localDay(now, timezone);
    const to = q.to ?? addDays(from, 6);
    if (to < from) throw AppError.badRequest('INVALID_DATES', 'The last day must not be before the first day.');
    if (daysBetween(from, to) >= MAX_DAYS) throw AppError.badRequest('RANGE_TOO_LONG', `Ask for at most ${MAX_DAYS} days at a time.`);
    const rules = (await loadRules(tx, tenantId, [doctorId], from, to)).get(doctorId);
    if (!rules) throw AppError.notFound('Doctor');
    const staleMinutes = this.config?.get?.('GOOGLE_STALE_SYNC_MINUTES', { infer: true }) ?? 30;
    const calendarSync = (await calendarSyncHealthOf(tx, tenantId, [doctorId], staleMinutes, now)).get(doctorId) ?? null;
    const blockForSync = Boolean(calendarSync && calendarSync.isStale && calendarSync.unavailablePolicy === 'BLOCK');
    const days = eachDay(from, to).map((day) => {
      const plan = planDay(rules, day);
      return {
        date: day,
        status: plan.status,
        slots: blockForSync
          ? []
          : freeSlots(rules, plan, { now, branchIds: q.branchIds, durationMinutes: q.duration }),
      };
    });
    return { doctorId, timezone, from, to, calendarSync, days };
  }

  /**
   * Locks the doctor until the transaction ends and checks the slot against committed data.
   * Two requests for the same slot take turns, so the second one sees the first one's row.
   */
  async assertFree(
    tx: Tx,
    tenantId: string,
    wanted: WantedSlot & { excludeAppointmentId?: string; excludeHoldId?: string },
  ): Promise<Slot> {
    await lockDoctor(tx, tenantId, wanted.doctorId);
    const now = new Date();
    const staleMinutes = this.config?.get?.('GOOGLE_STALE_SYNC_MINUTES', { infer: true }) ?? 30;
    const calHealth = (await calendarSyncHealthOf(tx, tenantId, [wanted.doctorId], staleMinutes, now)).get(wanted.doctorId);
    if (calHealth && calHealth.isStale && calHealth.unavailablePolicy === 'BLOCK') {
      throw AppError.conflict(
        'CALENDAR_UNAVAILABLE',
        calHealth.warning ?? 'Doctor Google Calendar sync is unavailable; booking is paused.',
      );
    }
    const day = localDay(wanted.startsAt, await timezoneOf(tx, tenantId));
    const rules = (
      await loadRules(tx, tenantId, [wanted.doctorId], day, day, {
        appointmentId: wanted.excludeAppointmentId,
        holdId: wanted.excludeHoldId,
      })
    ).get(wanted.doctorId);
    if (!rules) throw AppError.notFound('Doctor');
    const slot = freeSlots(rules, planDay(rules, day), { now, branchIds: [wanted.branchId], durationMinutes: wanted.durationMinutes })
      .find((s) => s.startsAt.getTime() === wanted.startsAt.getTime());
    if (!slot) throw AppError.conflict('SLOT_TAKEN', 'This time is no longer free. Choose another one.');
    return slot;
  }

  /** Reserves a slot for a few minutes while somebody completes a booking. */
  hold(scope: TenantScope, wanted: WantedSlot): Promise<{ id: string; startsAt: Date; endsAt: Date; expiresAt: Date }> {
    const { tenantId } = scope;
    return this.db.tenant(scope, async (tx) => {
      await lockDoctor(tx, tenantId, wanted.doctorId);
      // Expired holds no longer count, but their rows would still trip the overlap constraint
      await tx.appointmentHold.deleteMany({ where: { tenantId, doctorProfileId: wanted.doctorId, expiresAt: { lte: new Date() } } });
      const { startsAt, endsAt, branchId } = await this.assertFree(tx, tenantId, wanted);
      return tx.appointmentHold.create({
        data: { tenantId, doctorProfileId: wanted.doctorId, branchId, startsAt, endsAt, expiresAt: new Date(Date.now() + HOLD_MINUTES * 60_000) },
        select: { id: true, startsAt: true, endsAt: true, expiresAt: true },
      });
    });
  }

  /** In a booking: release the hold, then `assertFree`, then insert, all in one transaction. */
  async releaseHold(tx: Tx, tenantId: string, holdId: string): Promise<void> {
    await tx.appointmentHold.deleteMany({ where: { id: holdId, tenantId } });
  }

  /** Upcoming appointments that leave, a holiday or changed hours have overtaken. */
  conflicts(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      // By branch, not by doctor: appointments of somebody who is no longer a doctor here matter most
      const { branchIds } = await visibilityOf(tx, ctx);
      const items = await this.findConflicts(tx, ctx.tenantId, branchIds ? { branchId: { in: branchIds } } : {});
      return { items, total: items.length };
    });
  }

  /**
   * Calculated on every read: nothing to keep up to date, and an appointment that moves
   * drops out by itself. Appointments are never changed here.
   */
  async findConflicts(tx: Tx, tenantId: string, where: object, until?: Date): Promise<Conflict[]> {
    // shortcut: only the next 500 appointments of the clinic are checked, page through them if clinics grow past that
    const appointments = await tx.appointment.findMany({
      where: { tenantId, status: { in: OCCUPYING }, endsAt: { gt: new Date() }, ...(until ? { startsAt: { lt: until } } : {}), AND: [where] },
      orderBy: { startsAt: 'asc' }, take: CONFLICT_SCAN,
      select: {
        id: true, startsAt: true, endsAt: true, status: true, doctorProfileId: true, branch: { select: { id: true, name: true } },
        doctorProfile: { select: { membership: { select: { displayName: true } } } },
      },
    });
    if (appointments.length === 0) return [];
    const timezone = await timezoneOf(tx, tenantId);
    const [first, last] = [appointments[0], appointments[appointments.length - 1]].map((a) => localDay(a.startsAt, timezone));
    const rules = await loadRules(tx, tenantId, [...new Set(appointments.map((a) => a.doctorProfileId))], first, last);
    const plans = new Map<string, DayPlan>();
    const planOf = (doctorId: string, r: DoctorRules, day: string) => {
      const key = `${doctorId} ${day}`;
      const plan = plans.get(key) ?? planDay(r, day);
      plans.set(key, plan);
      return plan;
    };
    return appointments.flatMap((a) => {
      const r = rules.get(a.doctorProfileId)!;
      const reason = conflictOf(r, planOf(a.doctorProfileId, r, localDay(a.startsAt, timezone)), { start: a.startsAt, end: a.endsAt, branchId: a.branch.id });
      return reason === null ? [] : [{
        appointmentId: a.id, startsAt: a.startsAt, endsAt: a.endsAt, status: a.status, reason, branch: a.branch,
        doctor: { id: a.doctorProfileId, displayName: a.doctorProfile.membership.displayName },
      }];
    });
  }
}

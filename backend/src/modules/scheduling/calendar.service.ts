import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import type { Env } from '../../config/env.js';
import { DbService } from '../../database/db.service.js';
import type { AppointmentStatus } from '../../generated/prisma/enums.js';
import { holidayFallsOn, planDay } from './engine.js';
import { calendarSyncHealthOf, loadRules, OCCUPYING, timezoneOf } from './rules.js';
import type { CalendarQuery } from './scheduling.dto.js';
import { addDays, eachDay, formatTime, localDay, localMinute, MINUTES_PER_DAY, toDate, toInstant, weekdayOf, type Day } from './time.js';
import { chooseBranches, visibilityOf } from './visibility.js';

const SHOWN: AppointmentStatus[] = [...OCCUPYING, 'COMPLETED', 'NO_SHOW'];
export type CalendarView = 'day' | 'week' | 'month';

function periodOf(view: CalendarView, date: Day): [Day, Day] {
  if (view === 'day') return [date, date];
  if (view === 'week') return [addDays(date, 1 - weekdayOf(date)), addDays(date, 7 - weekdayOf(date))];
  const first = `${date.slice(0, 7)}-01`;
  return [first, addDays(`${addDays(first, 31).slice(0, 7)}-01`, -1)];
}

/** Read model for the calendar. Appointments appear as occupied time only: no patient, for nobody. */
@Injectable()
export class CalendarService {
  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  get(ctx: ClinicContext, view: CalendarView, q: CalendarQuery) {
    const { tenantId } = ctx;
    return this.db.tenant(ctx, async (tx) => {
      const timezone = await timezoneOf(tx, tenantId);
      const today = localDay(new Date(), timezone);
      const [from, to] = periodOf(view, q.date ?? today);
      const visibility = await visibilityOf(tx, ctx);
      const branchIds = chooseBranches(visibility, q.branchId);
      const where = {
        AND: [visibility.where, q.doctorId ? { id: q.doctorId } : {}, q.branchId ? { membership: { branches: { some: { branchId: q.branchId } } } } : {}],
      };
      const total = await tx.doctorProfile.count({ where });
      if (q.doctorId && !q.branchId && total === 0) throw AppError.notFound('Doctor');
      const doctors = await tx.doctorProfile.findMany({
        where, orderBy: [{ membership: { displayName: 'asc' } }, { id: 'asc' }], ...toSkipTake(q),
        select: { id: true, specialization: true, membershipId: true, membership: { select: { displayName: true } } },
      });
      const ids = doctors.map((d) => d.id);
      const rules = await loadRules(tx, tenantId, ids, from, to);
      const staleMinutes = this.config?.get?.('GOOGLE_STALE_SYNC_MINUTES', { infer: true }) ?? 30;
      const syncHealth = await calendarSyncHealthOf(tx, tenantId, ids, staleMinutes);
      const [start, end] = [toInstant(from, 0, timezone), toInstant(to, MINUTES_PER_DAY, timezone)];
      const statuses: AppointmentStatus[] = q.includeCancelled ? [...SHOWN, 'CANCELLED'] : SHOWN;
      // A month of a busy clinic has tens of thousands of appointments: there the number per day is enough
      const appointments = view === 'month' ? [] : await tx.appointment.findMany({
        where: { tenantId, doctorProfileId: { in: ids }, status: { in: statuses }, branchId: branchIds && { in: branchIds }, startsAt: { gte: start, lt: end } },
        orderBy: { startsAt: 'asc' },
        select: { id: true, appointmentNumber: true, source: true, doctorProfileId: true, branchId: true, startsAt: true, endsAt: true, status: true },
      });
      const externalBusy = ids.length === 0 ? [] : await tx.externalCalendarBusyPeriod.findMany({
        where: { tenantId, doctorProfileId: { in: ids }, startsAt: { lt: end }, endsAt: { gt: start } },
        orderBy: { startsAt: 'asc' },
        select: {
          id: true,
          doctorProfileId: true,
          startsAt: true,
          endsAt: true,
          isAllDay: true,
          externalEvent: { select: { id: true, hasPrivateVisibility: true, titleSummary: true } },
        },
      });
      const openConflicts = ids.length === 0 ? [] : await tx.calendarConflict.findMany({
        where: { tenantId, doctorProfileId: { in: ids }, status: 'OPEN', appointmentStartsAt: { gte: start, lt: end } },
        select: {
          id: true,
          doctorProfileId: true,
          appointmentId: true,
          externalEventId: true,
          kind: true,
          status: true,
          appointmentStartsAt: true,
          externalStartsAt: true,
          externalEndsAt: true,
        },
      });
      const counts = view !== 'month' ? [] : await tx.$queryRaw<{ doctorId: string; day: Day; count: number }[]>`
        SELECT doctor_profile_id AS "doctorId", to_char(starts_at AT TIME ZONE ${timezone}, 'YYYY-MM-DD') AS day, count(*)::int AS count
        FROM appointments
        WHERE tenant_id = ${tenantId}::uuid AND doctor_profile_id = ANY(${ids}::uuid[]) AND status::text = ANY(${statuses}::text[])
          AND starts_at >= ${start} AND starts_at < ${end} AND (${!branchIds} OR branch_id = ANY(${branchIds ?? []}::uuid[]))
        GROUP BY 1, 2`;
      const branches = await tx.branch.findMany({ where: { tenantId, id: branchIds && { in: branchIds } }, select: { id: true, name: true } });
      const branchName = new Map(branches.map((b) => [b.id, b.name]));
      const holidays = await tx.clinicHoliday.findMany({
        where: {
          tenantId, isActive: true, date: { lte: toDate(to) },
          AND: [{ OR: [{ isAnnual: true }, { date: { gte: toDate(from) } }] }, branchIds ? { OR: [{ branchId: null }, { branchId: { in: branchIds } }] } : {}],
        },
        orderBy: { name: 'asc' },
      });
      const days = eachDay(from, to);
      const times = (r: { start: number; end: number }) => ({ start: formatTime(r.start), end: formatTime(r.end) });

      const items = doctors.map((d) => {
        const r = rules.get(d.id)!;
        const own = d.membershipId === ctx.membershipId && !q.branchId;
        const isDoctorOwner = d.membershipId === ctx.membershipId;
        const inView = (branchId: string) => own || !branchIds || branchIds.includes(branchId);
        const occupied = appointments.filter((a) => a.doctorProfileId === d.id).map((a) => ({ ...a, date: localDay(a.startsAt, timezone) }));
        const perDay = new Map(counts.filter((c) => c.doctorId === d.id).map((c) => [c.day, c.count]));
        const docExternal = externalBusy.filter((b) => b.doctorProfileId === d.id);
        const docConflicts = openConflicts.filter((c) => c.doctorProfileId === d.id);
        const health = syncHealth.get(d.id) ?? null;
        return {
          id: d.id, displayName: d.membership.displayName, specialization: d.specialization,
          googleSync: health ? {
            status: health.status,
            lastSyncAt: health.lastSyncAt,
            isStale: health.isStale,
            warning: health.warning,
          } : null,
          days: days.map((day) => {
            const plan = planDay(r, day);
            const ofDay = occupied.filter((a) => a.date === day);
            const dayStart = toInstant(day, 0, timezone);
            const dayEnd = toInstant(day, MINUTES_PER_DAY, timezone);
            const extOfDay = view === 'month' ? [] : docExternal.filter((b) => b.startsAt < dayEnd && b.endsAt > dayStart);
            const extCount = docExternal.filter((b) => b.startsAt < dayEnd && b.endsAt > dayStart).length;
            const conflictsOfDay = docConflicts.filter((c) => localDay(c.appointmentStartsAt, timezone) === day);
            return {
              date: day, status: plan.status,
              override: plan.schedule?.kind === 'OVERRIDE' ? { note: plan.schedule.note } : null,
              sessions: plan.sessions.filter((s) => inView(s.branchId)).map((s) => ({
                ...times(s), branch: { id: s.branchId, name: branchName.get(s.branchId) ?? '' }, holiday: s.holiday,
                breaks: s.breaks.map((b) => ({ ...times(b), kind: b.kind, label: b.label })),
              })),
              leaves: plan.leaves.map(times),
              appointmentCount: perDay.get(day) ?? ofDay.length,
              externalBusyCount: extCount,
              conflictCount: conflictsOfDay.length,
              externalBusy: extOfDay.map((b) => {
                const clippedStart = b.startsAt < dayStart ? dayStart : b.startsAt;
                const clippedEnd = b.endsAt > dayEnd ? dayEnd : b.endsAt;
                const showTitle = isDoctorOwner && !b.externalEvent.hasPrivateVisibility && b.externalEvent.titleSummary;
                return {
                  id: b.id,
                  externalEventId: b.externalEvent.id,
                  start: formatTime(localMinute(clippedStart, timezone)),
                  end: clippedEnd.getTime() === dayEnd.getTime() ? '24:00' : formatTime(localMinute(clippedEnd, timezone)),
                  isAllDay: b.isAllDay,
                  label: showTitle ? b.externalEvent.titleSummary! : 'Busy (Google Calendar)',
                };
              }),
              conflicts: conflictsOfDay.map((c) => ({
                id: c.id,
                appointmentId: c.appointmentId,
                externalEventId: c.externalEventId,
                kind: c.kind,
                status: c.status,
                externalStart: c.externalStartsAt ? formatTime(localMinute(c.externalStartsAt < dayStart ? dayStart : c.externalStartsAt, timezone)) : null,
                externalEnd: c.externalEndsAt ? (c.externalEndsAt.getTime() >= dayEnd.getTime() ? '24:00' : formatTime(localMinute(c.externalEndsAt, timezone))) : null,
              })),
              /** Empty in the month view, which has only the number */
              appointments: ofDay.map((a) => ({
                id: a.id,
                appointmentNumber: a.appointmentNumber,
                status: a.status,
                source: a.source,
                branchId: a.branchId,
                start: formatTime(localMinute(a.startsAt, timezone)),
                // Ends after midnight: shown until the end of this day
                end: localDay(a.endsAt, timezone) === day ? formatTime(localMinute(a.endsAt, timezone)) : '24:00',
              })),
            };
          }),
        };
      });
      return {
        view, from, to, today, timezone,
        holidays: holidays.flatMap((h) => {
          const rule = { ...h, date: h.date.toISOString().slice(0, 10) };
          return days.filter((day) => holidayFallsOn(rule, day))
            .map((date) => ({ id: h.id, date, name: h.name, description: h.description, branch: h.branchId && { id: h.branchId, name: branchName.get(h.branchId) ?? '' } }));
        }),
        doctors: toPage(items, total, q),
      };
    });
  }
}

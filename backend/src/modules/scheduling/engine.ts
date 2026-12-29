import type { BreakKind, ScheduleKind } from '../../generated/prisma/enums.js';
import { toInstant, weekdayOf, type Day } from './time.js';

/**
 * Availability rules without database or framework, so that the web API, the booking
 * transaction and a chatbot share one calculation. All ranges are half-open: [start, end).
 * The order of the rules is explained in docs/AVAILABILITY-LOGIC.md.
 */
export interface Interval { start: Date; end: Date }

export interface BreakRule { id: string; kind: BreakKind; label: string | null; start: number; end: number }
export interface SessionRule { id: string; weekday: number; branchId: string; start: number; end: number; breaks: BreakRule[] }

interface SlotSizes { consultationMinutes: number | null; bufferMinutes: number | null; slotIntervalMinutes: number | null }
export interface ScheduleRule extends SlotSizes {
  id: string;
  kind: ScheduleKind;
  from: Day;
  to: Day | null;
  decidedAt: Date;
  note: string | null;
  sessions: SessionRule[];
}
export interface LeaveRule { id: string; from: Day; to: Day; start: number; end: number }
export interface HolidayRule { id: string; name: string; branchId: string | null; date: Day; isAnnual: boolean }

export interface DoctorRules {
  timezone: string;
  /** false: deactivated, or no longer a doctor of this clinic */
  acceptsAppointments: boolean;
  consultationMinutes: number;
  bufferMinutes: number;
  slotIntervalMinutes: number | null;
  /** Approved only */
  schedules: ScheduleRule[];
  leaves: LeaveRule[];
  /** Active only */
  holidays: HolidayRule[];
  /** Appointments and holds */
  busy: Interval[];
  /** External Google Calendar busy periods (blocks slots without clinic buffer after event end). */
  externalBusy?: Interval[];
}

export const DAY_STATUSES = ['WORKING', 'OFF', 'LEAVE', 'HOLIDAY', 'INACTIVE'] as const;
export type DayStatus = (typeof DAY_STATUSES)[number];

export interface PlannedSession extends SessionRule {
  interval: Interval;
  /** The session without its breaks */
  segments: Interval[];
  /** Name of the holiday that closes it */
  holiday: string | null;
}

export interface DayPlan {
  day: Day;
  status: DayStatus;
  schedule: ScheduleRule | null;
  sessions: PlannedSession[];
  leaves: (LeaveRule & { interval: Interval })[];
  holidays: HolidayRule[];
}

export interface Slot { startsAt: Date; endsAt: Date; branchId: string }

export const overlaps = (a: Interval, b: Interval): boolean => a.start < b.end && b.start < a.end;

/** `from` without the parts covered by `cuts`. */
export function subtract(from: Interval, cuts: Interval[]): Interval[] {
  let rest = [from];
  for (const cut of cuts) {
    rest = rest.flatMap((r) => !overlaps(r, cut) ? [r] : [
      { start: r.start, end: cut.start }, { start: cut.end, end: r.end },
    ].filter((p) => p.start < p.end));
  }
  return rest;
}

export const holidayFallsOn = (h: HolidayRule, day: Day): boolean =>
  h.date === day || (h.isAnnual && h.date < day && h.date.slice(5) === day.slice(5));

/** An override wins. Otherwise the version that started last, and of two from the same day the newer decision. */
export function scheduleFor(schedules: ScheduleRule[], day: Day): ScheduleRule | null {
  const valid = schedules.filter((s) => s.from <= day && (s.to === null || s.to >= day));
  valid.sort((a, b) =>
    Number(b.kind === 'OVERRIDE') - Number(a.kind === 'OVERRIDE')
    || b.from.localeCompare(a.from)
    || b.decidedAt.getTime() - a.decidedAt.getTime());
  return valid[0] ?? null;
}

export function planDay(rules: DoctorRules, day: Day): DayPlan {
  const { timezone } = rules;
  // Where clocks go back a closing range lasts until the second occurrence: rather too long than too short.
  const range = (r: { start: number; end: number }, closing = false): Interval => ({
    start: toInstant(day, r.start, timezone), end: toInstant(day, r.end, timezone, closing),
  });
  const schedule = scheduleFor(rules.schedules, day);
  const holidays = rules.holidays.filter((h) => holidayFallsOn(h, day));
  const leaves = rules.leaves.filter((l) => l.from <= day && day <= l.to).map((l) => ({ ...l, interval: range(l, true) }));
  const sessions = (schedule?.sessions ?? [])
    .filter((s) => s.weekday === weekdayOf(day))
    .sort((a, b) => a.start - b.start)
    .map((s): PlannedSession => {
      const interval = range(s);
      return {
        ...s, interval,
        segments: subtract(interval, s.breaks.map((b) => range(b, true))),
        holiday: holidays.find((h) => h.branchId === null || h.branchId === s.branchId)?.name ?? null,
      };
    });

  let status: DayStatus = 'WORKING';
  if (!rules.acceptsAppointments) status = 'INACTIVE';
  else if (sessions.length === 0) status = holidays.some((h) => h.branchId === null) ? 'HOLIDAY' : 'OFF';
  else if (sessions.every((s) => s.holiday)) status = 'HOLIDAY';
  else {
    const open = sessions.filter((s) => !s.holiday).flatMap((s) => s.segments);
    if (open.every((o) => subtract(o, leaves.map((l) => l.interval)).length === 0)) status = 'LEAVE';
  }
  return { day, status, schedule, sessions, leaves, holidays };
}

export type CurrentStatus = DayStatus | 'AVAILABLE' | 'BREAK';

/** What the doctor is doing at `now`, which must lie on the planned day. */
export function statusAt(plan: DayPlan, now: Date): CurrentStatus {
  if (plan.status !== 'WORKING') return plan.status;
  const isNow = (i: Interval) => i.start <= now && now < i.end;
  const session = plan.sessions.find((s) => !s.holiday && isNow(s.interval));
  if (!session) return 'OFF';
  if (plan.leaves.some((l) => isNow(l.interval))) return 'LEAVE';
  return session.segments.some(isNow) ? 'AVAILABLE' : 'BREAK';
}

export interface SlotOptions {
  now: Date;
  /** Undefined: all branches */
  branchIds?: string[];
  /** Overrides the consultation length, for example for a longer treatment */
  durationMinutes?: number;
}

/**
 * Free slots of one planned day. The grid starts at the beginning of each session and
 * again after each break. Leave, holidays, appointments and holds remove slots from the
 * grid but do not move it, so the remaining times stay the same while others are taken.
 */
export function freeSlots(rules: DoctorRules, plan: DayPlan, { now, branchIds, durationMinutes }: SlotOptions): Slot[] {
  if (plan.status !== 'WORKING') return [];
  const MINUTE = 60_000;
  const duration = (durationMinutes ?? plan.schedule?.consultationMinutes ?? rules.consultationMinutes) * MINUTE;
  const buffer = (plan.schedule?.bufferMinutes ?? rules.bufferMinutes) * MINUTE;
  const interval = (plan.schedule?.slotIntervalMinutes ?? rules.slotIntervalMinutes ?? 0) * MINUTE;
  // Never closer than one appointment and its buffer, or two slots of one doctor would overlap
  const step = Math.max(interval, duration + buffer);
  const withBuffer = ({ start, end }: Interval): Interval => ({ start, end: new Date(end.getTime() + buffer) });
  const leaves = plan.leaves.map((l) => l.interval);
  const busy = rules.busy.map(withBuffer);
  const externalBusy = rules.externalBusy ?? [];

  const slots: Slot[] = [];
  for (const session of plan.sessions) {
    if (session.holiday || (branchIds && !branchIds.includes(session.branchId))) continue;
    for (const segment of session.segments) {
      for (let t = segment.start.getTime(); t + duration <= segment.end.getTime(); t += step) {
        const slot = { start: new Date(t), end: new Date(t + duration) };
        if (
          slot.start < now
          || leaves.some((l) => overlaps(slot, l))
          || busy.some((b) => overlaps(withBuffer(slot), b))
          || externalBusy.some((b) => overlaps(withBuffer(slot), b))
        ) continue;
        slots.push({ startsAt: slot.start, endsAt: slot.end, branchId: session.branchId });
      }
    }
  }
  return slots;
}

export type ConflictReason = 'INACTIVE' | 'LEAVE' | 'HOLIDAY' | 'OUTSIDE_HOURS';

/** Why an existing appointment no longer fits the schedule, or null if it does. Its length and grid do not matter. */
export function conflictOf(rules: DoctorRules, plan: DayPlan, appointment: Interval & { branchId: string }): ConflictReason | null {
  if (!rules.acceptsAppointments) return 'INACTIVE';
  if (plan.leaves.some((l) => overlaps(l.interval, appointment))) return 'LEAVE';
  if (plan.holidays.some((h) => h.branchId === null || h.branchId === appointment.branchId)) return 'HOLIDAY';
  const fits = plan.sessions.some((s) => s.branchId === appointment.branchId
    && s.segments.some((g) => g.start <= appointment.start && appointment.end <= g.end));
  return fits ? null : 'OUTSIDE_HOURS';
}

export interface WeekSession { weekday: number; start: number; end: number; breaks: { start: number; end: number }[] }

const WEEKDAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Problems in a week or a single day, as sentences for the person who entered it. */
export function scheduleProblems(sessions: WeekSession[], sizes: { consultationMinutes: number; bufferMinutes: number; slotIntervalMinutes: number | null }): string[] {
  const problems: string[] = [];
  if (sizes.slotIntervalMinutes !== null && sizes.slotIntervalMinutes < sizes.consultationMinutes + sizes.bufferMinutes) {
    problems.push('The time between slot starts must be at least one consultation plus its buffer.');
  }
  const ordered = [...sessions].sort((a, b) => a.weekday - b.weekday || a.start - b.start);
  ordered.forEach((s, i) => {
    const day = WEEKDAYS[s.weekday];
    const next = ordered[i + 1];
    if (s.end <= s.start) return problems.push(`${day}: working hours must end after they start.`);
    if (s.end - s.start < sizes.consultationMinutes) problems.push(`${day}: working hours are shorter than one consultation.`);
    if (next?.weekday === s.weekday && next.start < s.end) problems.push(`${day}: working hours overlap.`);
    const breaks = [...s.breaks].sort((a, b) => a.start - b.start);
    breaks.forEach((b, j) => {
      if (b.end <= b.start) problems.push(`${day}: a break must end after it starts.`);
      else if (b.start < s.start || b.end > s.end) problems.push(`${day}: a break must be within working hours.`);
      if (breaks[j + 1] && breaks[j + 1].start < b.end) problems.push(`${day}: breaks overlap.`);
    });
  });
  return [...new Set(problems)];
}

import { createHash } from 'node:crypto';
import type { CalendarEventPrivacy } from '../../generated/prisma/enums.js';
import { addDays, localDay, toInstant, weekdayOf, type Day } from '../scheduling/time.js';

export interface GoogleEventTime {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}

export interface GoogleCalendarEventResource {
  id: string;
  etag?: string;
  status?: string;
  transparency?: string;
  visibility?: string;
  summary?: string;
  iCalUID?: string;
  recurringEventId?: string;
  recurrence?: string[];
  originalStartTime?: GoogleEventTime;
  start?: GoogleEventTime;
  end?: GoogleEventTime;
  updated?: string;
  extendedProperties?: {
    private?: Record<string, string>;
    shared?: Record<string, string>;
  };
}

export interface ParsedEventTimes {
  isAllDay: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
  originalTimezone: string | null;
  originalStartAt: Date | null;
}

export interface BusyInterval {
  startsAt: Date;
  endsAt: Date;
  isAllDay: boolean;
}

const MAX_RECURRENCE_INSTANCES = 500;
const MAX_SCAN_DAYS = 400;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const BYDAY_MAP: Record<string, number> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };

/**
 * Deterministic RFC 2938 base32hex ID (`[a-v0-9]`, 5-1024 chars) for idempotent Google inserts.
 * `'mc'` + lowercase hex UUID produces 34 valid base32hex chars uniquely identifying one appointment.
 */
export function toGoogleEventId(appointmentId: string): string {
  const hex = appointmentId.replaceAll('-', '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) {
    return `mc${createHash('sha256').update(appointmentId).digest('hex').slice(0, 32)}`;
  }
  return `mc${hex}`;
}

export function isValidGoogleEventId(id: string): boolean {
  return /^[a-v0-9]{5,1024}$/.test(id);
}

export function sanitizeText(value: string | undefined | null, maxLen: number): string | null {
  if (!value) return null;
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

export function sanitizeErrorMessage(err: unknown, maxLen = 500): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Strip any accidental bearer token, refresh token, or query secret fragments.
  const scrubbed = raw
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, 'Bearer [REDACTED]')
    .replace(/(access_token|refresh_token|client_secret|id_token|token)=[^&\s"']+/gi, '$1=[REDACTED]');
  return scrubbed.slice(0, maxLen) || 'Synchronization failed';
}

function safeTimezone(tz: string | undefined, fallback: string): string {
  if (!tz) return fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return fallback;
  }
}

export function parseGoogleEventTime(
  time: GoogleEventTime | undefined,
  calendarTimezone: string,
  closing = false,
): { date: Date; isAllDay: boolean; tz: string } | null {
  if (!time) return null;
  if (time.date && /^\d{4}-\d{2}-\d{2}$/.test(time.date)) {
    const tz = safeTimezone(time.timeZone, calendarTimezone);
    return { date: toInstant(time.date as Day, 0, tz, closing), isAllDay: true, tz };
  }
  if (time.dateTime) {
    const parsed = new Date(time.dateTime);
    if (Number.isNaN(parsed.getTime())) return null;
    return { date: parsed, isAllDay: false, tz: safeTimezone(time.timeZone, calendarTimezone) };
  }
  return null;
}

export function parseGoogleEventTimes(
  event: GoogleCalendarEventResource,
  calendarTimezone: string,
): ParsedEventTimes {
  const start = parseGoogleEventTime(event.start, calendarTimezone, false);
  const end = parseGoogleEventTime(event.end, calendarTimezone, true);
  const orig = parseGoogleEventTime(event.originalStartTime, calendarTimezone, false);

  let startsAt = start?.date ?? null;
  let endsAt = end?.date ?? null;
  const isAllDay = Boolean(start?.isAllDay || end?.isAllDay);

  if (startsAt && endsAt && endsAt <= startsAt) {
    // Guard against malformed zero/negative durations from external sources.
    endsAt = new Date(startsAt.getTime() + (isAllDay ? DAY_MS : MINUTE_MS));
  }

  return {
    isAllDay,
    startsAt,
    endsAt,
    originalTimezone: start?.tz ?? end?.tz ?? null,
    originalStartAt: orig?.date ?? null,
  };
}

interface ParsedRrule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count?: number;
  until?: Date;
  byDay: { ordinal?: number; weekday: number }[];
  byMonthDay: number[];
  byMonth: number[];
}

function parseRrule(line: string): ParsedRrule | null {
  const body = line.replace(/^RRULE:/i, '').trim();
  const parts = new Map<string, string>();
  for (const token of body.split(';')) {
    const eq = token.indexOf('=');
    if (eq > 0) parts.set(token.slice(0, eq).toUpperCase(), token.slice(eq + 1).trim());
  }
  const freq = parts.get('FREQ')?.toUpperCase();
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;

  const intervalRaw = Number(parts.get('INTERVAL') ?? '1');
  const interval = Number.isInteger(intervalRaw) && intervalRaw >= 1 ? Math.min(intervalRaw, 100) : 1;

  const countRaw = parts.get('COUNT');
  const count = countRaw && Number.isInteger(Number(countRaw)) && Number(countRaw) > 0
    ? Math.min(Number(countRaw), 2_000)
    : undefined;

  let until: Date | undefined;
  const untilRaw = parts.get('UNTIL');
  if (untilRaw) {
    if (/^\d{8}$/.test(untilRaw)) {
      const day = `${untilRaw.slice(0, 4)}-${untilRaw.slice(4, 6)}-${untilRaw.slice(6, 8)}`;
      until = new Date(`${day}T23:59:59.999Z`);
    } else if (/^\d{8}T\d{6}Z$/.test(untilRaw)) {
      const iso = `${untilRaw.slice(0, 4)}-${untilRaw.slice(4, 6)}-${untilRaw.slice(6, 8)}T${untilRaw.slice(9, 11)}:${untilRaw.slice(11, 13)}:${untilRaw.slice(13, 15)}Z`;
      const parsed = new Date(iso);
      if (!Number.isNaN(parsed.getTime())) until = parsed;
    }
  }

  const byDay: { ordinal?: number; weekday: number }[] = [];
  const byDayRaw = parts.get('BYDAY');
  if (byDayRaw) {
    for (const item of byDayRaw.split(',')) {
      const m = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/i.exec(item.trim());
      if (!m) continue;
      byDay.push({
        ordinal: m[1] ? Number(m[1]) : undefined,
        weekday: BYDAY_MAP[m[2].toUpperCase()],
      });
    }
  }

  const byMonthDay = (parts.get('BYMONTHDAY') ?? '')
    .split(',')
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isInteger(v) && v >= -31 && v <= 31 && v !== 0);

  const byMonth = (parts.get('BYMONTH') ?? '')
    .split(',')
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isInteger(v) && v >= 1 && v <= 12);

  return { freq, interval, count, until, byDay, byMonthDay, byMonth };
}

function parseExdatesOrRdates(lines: string[], prefix: 'EXDATE' | 'RDATE', fallbackTz: string): Date[] {
  const result: Date[] = [];
  const re = new RegExp(`^${prefix}(?:;([^:]+))?:(.+)$`, 'i');
  for (const line of lines) {
    const m = re.exec(line.trim());
    if (!m) continue;
    const params = m[1] ?? '';
    const tzMatch = /TZID=([^;]+)/i.exec(params);
    const tz = safeTimezone(tzMatch?.[1], fallbackTz);
    for (const raw of m[2].split(',')) {
      const v = raw.trim();
      if (/^\d{8}$/.test(v)) {
        const day = `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` as Day;
        result.push(toInstant(day, 0, tz));
      } else if (/^\d{8}T\d{6}Z$/.test(v)) {
        const iso = `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T${v.slice(9, 11)}:${v.slice(11, 13)}:${v.slice(13, 15)}Z`;
        const d = new Date(iso);
        if (!Number.isNaN(d.getTime())) result.push(d);
      } else if (/^\d{8}T\d{6}$/.test(v)) {
        const day = `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` as Day;
        const mins = Number(v.slice(9, 11)) * 60 + Number(v.slice(11, 13));
        result.push(toInstant(day, mins, tz));
      }
    }
  }
  return result;
}

function matchesByDayInMonth(day: Day, specs: { ordinal?: number; weekday: number }[]): boolean {
  if (specs.length === 0) return true;
  const wd = weekdayOf(day);
  const dNum = Number(day.slice(8, 10));
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  return specs.some((s) => {
    if (s.weekday !== wd) return false;
    if (s.ordinal === undefined) return true;
    if (s.ordinal > 0) {
      return Math.floor((dNum - 1) / 7) + 1 === s.ordinal;
    }
    if (s.ordinal < 0) {
      const fromEnd = Math.floor((daysInMonth - dNum) / 7) + 1;
      return fromEnd === Math.abs(s.ordinal);
    }
    return false;
  });
}

function matchesByMonthDay(day: Day, list: number[]): boolean {
  if (list.length === 0) return true;
  const dNum = Number(day.slice(8, 10));
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return list.some((m) => (m > 0 ? dNum === m : daysInMonth + 1 + m === dNum));
}

function diffDays(from: Day, to: Day): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

function mondayOf(day: Day): Day {
  return addDays(day, 1 - weekdayOf(day));
}

export interface ExpandEventInput {
  startsAt: Date | null;
  endsAt: Date | null;
  isAllDay: boolean;
  originalTimezone: string | null;
  recurrence: string[];
  status: string;
  transparency: string;
  isDocdinManaged: boolean;
  deletedAt: Date | null;
}

/**
 * Expands a single external Google event (or recurring master event) into normalized UTC
 * half-open busy intervals within `[windowStart, windowEnd)`, excluding EXDATEs and overridden
 * exception start timestamps.
 */
export function expandExternalEventToBusyPeriods(
  event: ExpandEventInput,
  calendarTimezone: string,
  windowStart: Date,
  windowEnd: Date,
  excludedOriginalStarts: ReadonlySet<number> = new Set(),
): BusyInterval[] {
  if (
    event.isDocdinManaged
    || event.deletedAt !== null
    || event.status === 'cancelled'
    || event.transparency === 'transparent'
    || !event.startsAt
    || !event.endsAt
    || event.endsAt <= event.startsAt
  ) {
    return [];
  }

  const durationMs = event.endsAt.getTime() - event.startsAt.getTime();
  const tz = safeTimezone(event.originalTimezone ?? undefined, calendarTimezone);

  if (!event.recurrence || event.recurrence.length === 0) {
    if (event.endsAt <= windowStart || event.startsAt >= windowEnd) return [];
    return [{ startsAt: event.startsAt, endsAt: event.endsAt, isAllDay: event.isAllDay }];
  }

  const rruleLine = event.recurrence.find((l) => /^RRULE:/i.test(l.trim()));
  if (!rruleLine) {
    if (event.endsAt <= windowStart || event.startsAt >= windowEnd) return [];
    return [{ startsAt: event.startsAt, endsAt: event.endsAt, isAllDay: event.isAllDay }];
  }

  const rule = parseRrule(rruleLine);
  if (!rule) return [];

  const exdates = new Set<number>(parseExdatesOrRdates(event.recurrence, 'EXDATE', tz).map((d) => d.getTime()));
  for (const ts of excludedOriginalStarts) exdates.add(ts);
  const rdates = parseExdatesOrRdates(event.recurrence, 'RDATE', tz);

  const startDay = localDay(event.startsAt, tz);
  const startMinute = event.isAllDay
    ? 0
    : Math.round((event.startsAt.getTime() - toInstant(startDay, 0, tz).getTime()) / MINUTE_MS);
  const startWeekday = weekdayOf(startDay);
  const startMonth = Number(startDay.slice(5, 7));
  const startDom = Number(startDay.slice(8, 10));
  const startWeekMonday = mondayOf(startDay);
  const startYear = Number(startDay.slice(0, 4));
  const endWindowDay = localDay(windowEnd, tz);
  const maxDay = rule.until ? [localDay(rule.until, tz), addDays(endWindowDay, 1)].sort()[0] : addDays(endWindowDay, 1);

  const instances: BusyInterval[] = [];
  let emittedCount = 0;

  // Iterate day by day only up to the rolling horizon (bounded to prevent CPU exhaustion).
  const totalDays = Math.min(MAX_SCAN_DAYS, Math.max(0, diffDays(startDay, maxDay)) + 1);
  // If the master starts far in the past, fast-forward close to windowStart when there is no COUNT.
  const startOffset = rule.count === undefined && diffDays(startDay, localDay(windowStart, tz)) > 7
    ? Math.max(0, diffDays(startDay, addDays(localDay(windowStart, tz), -2)))
    : 0;
  const effectiveEndOffset = rule.count === undefined
    ? startOffset + Math.min(MAX_SCAN_DAYS, Math.max(0, diffDays(addDays(startDay, startOffset), maxDay)) + 1)
    : totalDays;

  const isExcluded = (ts: Date): boolean => {
    const ms = ts.getTime();
    if (exdates.has(ms)) return true;
    // Also match all-day EXDATEs stored at UTC midnight vs local midnight within same local date.
    if (event.isAllDay) {
      const d = localDay(ts, tz);
      for (const ex of exdates) {
        if (localDay(new Date(ex), tz) === d) return true;
      }
    }
    return false;
  };

  for (let offset = startOffset; offset < effectiveEndOffset; offset += 1) {
    const day = addDays(startDay, offset);
    const year = Number(day.slice(0, 4));
    const month = Number(day.slice(5, 7));
    const dom = Number(day.slice(8, 10));
    const wd = weekdayOf(day);

    let matches = false;
    if (rule.freq === 'DAILY') {
      matches = offset % rule.interval === 0;
    } else if (rule.freq === 'WEEKLY') {
      const weeks = Math.round(diffDays(startWeekMonday, mondayOf(day)) / 7);
      if (weeks >= 0 && weeks % rule.interval === 0) {
        matches = rule.byDay.length > 0 ? rule.byDay.some((b) => b.weekday === wd) : wd === startWeekday;
      }
    } else if (rule.freq === 'MONTHLY') {
      const months = (year - startYear) * 12 + (month - startMonth);
      if (months >= 0 && months % rule.interval === 0) {
        if (rule.byDay.length > 0) matches = matchesByDayInMonth(day, rule.byDay);
        else if (rule.byMonthDay.length > 0) matches = matchesByMonthDay(day, rule.byMonthDay);
        else matches = dom === startDom;
      }
    } else if (rule.freq === 'YEARLY') {
      const years = year - startYear;
      if (years >= 0 && years % rule.interval === 0) {
        const monthOk = rule.byMonth.length > 0 ? rule.byMonth.includes(month) : month === startMonth;
        if (monthOk) {
          if (rule.byDay.length > 0) matches = matchesByDayInMonth(day, rule.byDay);
          else if (rule.byMonthDay.length > 0) matches = matchesByMonthDay(day, rule.byMonthDay);
          else matches = dom === startDom;
        }
      }
    }

    if (!matches) continue;

    const startsAt = event.isAllDay
      ? toInstant(day, 0, tz)
      : toInstant(day, startMinute, tz);
    if (rule.until && startsAt > rule.until) break;

    emittedCount += 1;
    if (rule.count !== undefined && emittedCount > rule.count) break;
    if (isExcluded(startsAt)) continue;

    const endsAt = event.isAllDay
      ? toInstant(addDays(day, Math.max(1, Math.round(durationMs / DAY_MS))), 0, tz, true)
      : new Date(startsAt.getTime() + durationMs);

    if (endsAt > windowStart && startsAt < windowEnd) {
      instances.push({ startsAt, endsAt, isAllDay: event.isAllDay });
      if (instances.length >= MAX_RECURRENCE_INSTANCES) break;
    }
  }

  for (const rdate of rdates) {
    if (instances.length >= MAX_RECURRENCE_INSTANCES) break;
    if (isExcluded(rdate)) continue;
    const endsAt = new Date(rdate.getTime() + durationMs);
    if (endsAt > windowStart && rdate < windowEnd) {
      if (!instances.some((i) => i.startsAt.getTime() === rdate.getTime())) {
        instances.push({ startsAt: rdate, endsAt, isAllDay: event.isAllDay });
      }
    }
  }

  return instances.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

export interface AppointmentCalendarPayloadInput {
  appointmentId: string;
  appointmentNumber: string;
  doctorDisplayName: string;
  clinicName: string;
  branchName: string;
  clinicTimezone: string;
  startsAt: Date;
  endsAt: Date;
  appointmentType: string | null;
  patientFullName: string;
  privacyMode: CalendarEventPrivacy;
  statusPrefix?: 'CANCELLED' | null;
}

export interface OutboundGoogleEventBody {
  id: string;
  summary: string;
  description: string;
  status: 'confirmed' | 'cancelled';
  transparency: 'opaque' | 'transparent';
  visibility: 'private';
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  extendedProperties: {
    private: {
      docdinAppointmentId: string;
      docdinManaged: 'true';
    };
  };
}

/**
 * Formats a DocDin appointment for Google Calendar using strict privacy controls.
 * Default (`REFERENCE_ONLY`) excludes patient name, phone, email, and clinical notes.
 */
export function buildAppointmentEventPayload(input: AppointmentCalendarPayloadInput): OutboundGoogleEventBody {
  const doctorLabel = input.doctorDisplayName.startsWith('Dr.')
    ? input.doctorDisplayName
    : `Dr. ${input.doctorDisplayName}`;

  let summary = `Clinic Appointment — ${doctorLabel}`;
  if (input.privacyMode === 'INCLUDE_TYPE' && input.appointmentType) {
    summary = `${input.appointmentType} — ${doctorLabel}`;
  } else if (input.privacyMode === 'INCLUDE_PATIENT_FIRST_NAME') {
    const firstName = input.patientFullName.trim().split(/\s+/)[0];
    if (firstName) summary = `Clinic Appointment (${firstName}) — ${doctorLabel}`;
  }
  if (input.statusPrefix === 'CANCELLED') {
    summary = `[Cancelled] ${summary}`;
  }

  const lines = [
    `Appointment Reference: ${input.appointmentNumber}`,
    `Clinic: ${input.clinicName}`,
    `Branch: ${input.branchName}`,
  ];
  if (input.privacyMode === 'INCLUDE_TYPE' && input.appointmentType) {
    lines.push(`Type: ${input.appointmentType}`);
  }

  return {
    id: toGoogleEventId(input.appointmentId),
    summary: summary.slice(0, 200),
    description: lines.join('\n'),
    status: input.statusPrefix === 'CANCELLED' ? 'cancelled' : 'confirmed',
    transparency: input.statusPrefix === 'CANCELLED' ? 'transparent' : 'opaque',
    visibility: 'private',
    start: { dateTime: input.startsAt.toISOString(), timeZone: input.clinicTimezone },
    end: { dateTime: input.endsAt.toISOString(), timeZone: input.clinicTimezone },
    extendedProperties: {
      private: {
        docdinAppointmentId: input.appointmentId,
        docdinManaged: 'true',
      },
    },
  };
}

export function computePayloadHash(body: OutboundGoogleEventBody): string {
  const normalized = JSON.stringify({
    summary: body.summary,
    description: body.description,
    status: body.status,
    transparency: body.transparency,
    start: body.start,
    end: body.end,
  });
  return createHash('sha256').update(normalized).digest('hex');
}

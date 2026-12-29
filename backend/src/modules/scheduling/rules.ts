import type { Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AppointmentStatus, CalendarUnavailablePolicy, IntegrationStatus } from '../../generated/prisma/enums.js';
import type { DoctorRules, ScheduleRule } from './engine.js';
import { addDays, localDay, toDate, toDay, type Day } from './time.js';

/** Appointments that keep a time occupied. The exclusion constraint in the database uses the same three. */
export const OCCUPYING: AppointmentStatus[] = ['PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'];

export const timezoneOf = async (tx: Tx, tenantId: string): Promise<string> =>
  (await tx.clinic.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } })).timezone;

/** Today's date at the clinic, which is not always the server's. */
export const todayOf = async (tx: Tx, tenantId: string): Promise<Day> => localDay(new Date(), await timezoneOf(tx, tenantId));

export const sessionInclude = {
  sessions: {
    orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }],
    include: { branch: { select: { id: true, name: true, isActive: true } }, breaks: { orderBy: { startMinute: 'asc' } } },
  },
} satisfies Prisma.DoctorScheduleInclude;
export type ScheduleRow = Prisma.DoctorScheduleGetPayload<{ include: typeof sessionInclude }>;

export const toRule = (row: ScheduleRow): ScheduleRule => ({
  id: row.id, kind: row.kind, note: row.note, from: toDay(row.effectiveFrom), to: row.effectiveTo && toDay(row.effectiveTo),
  decidedAt: row.decidedAt ?? row.createdAt,
  consultationMinutes: row.consultationMinutes, bufferMinutes: row.bufferMinutes, slotIntervalMinutes: row.slotIntervalMinutes,
  // A closed branch takes no appointments, whatever the hours say
  sessions: row.sessions.filter((s) => s.branch.isActive).map((s) => ({
    id: s.id, weekday: s.weekday, branchId: s.branchId, start: s.startMinute, end: s.endMinute,
    breaks: s.breaks.map((b) => ({ id: b.id, kind: b.kind, label: b.label, start: b.startMinute, end: b.endMinute })),
  })),
});

/**
 * Everything the engine needs for these doctors between two dates, in a fixed number of
 * queries. Inside a booking transaction, call it after `lockDoctor`.
 */
export async function loadRules(
  tx: Tx,
  tenantId: string,
  doctorIds: string[],
  from: Day,
  to: Day,
  exclude?: { appointmentId?: string; holdId?: string },
): Promise<Map<string, DoctorRules>> {
  const range = { gte: toDate(from) };
  const doctorProfileId = { in: doctorIds };
  // A day on each side covers every time zone and any buffer
  const near = { startsAt: { lt: toDate(addDays(to, 2)) }, endsAt: { gt: toDate(addDays(from, -1)) } };
  const timezone = await timezoneOf(tx, tenantId);
  const doctors = await tx.doctorProfile.findMany({
    where: { tenantId, id: doctorProfileId },
    select: {
      id: true, isActive: true, consultationMinutes: true, bufferMinutes: true, slotIntervalMinutes: true,
      membership: { select: { status: true, roles: true } },
    },
  });
  const schedules = await tx.doctorSchedule.findMany({
    where: { tenantId, doctorProfileId, status: 'APPROVED', effectiveFrom: { lte: toDate(to) }, OR: [{ effectiveTo: null }, { effectiveTo: range }] },
    include: sessionInclude,
  });
  const leaves = await tx.doctorLeave.findMany({
    where: { tenantId, doctorProfileId, status: 'APPROVED', startDate: { lte: toDate(to) }, endDate: range },
  });
  const holidays = await tx.clinicHoliday.findMany({
    where: { tenantId, isActive: true, date: { lte: toDate(to) }, OR: [{ isAnnual: true }, { date: range }] }, orderBy: { date: 'asc' },
  });
  const select = { doctorProfileId: true, startsAt: true, endsAt: true };
  const appointments = await tx.appointment.findMany({
    where: {
      tenantId,
      doctorProfileId,
      status: { in: OCCUPYING },
      ...(exclude?.appointmentId ? { id: { not: exclude.appointmentId } } : {}),
      ...near,
    },
    select,
  });
  const holds = await tx.appointmentHold.findMany({
    where: {
      tenantId,
      doctorProfileId,
      expiresAt: { gt: new Date() },
      ...(exclude?.holdId ? { id: { not: exclude.holdId } } : {}),
      ...near,
    },
    select,
  });
  const externalBusyRows = await tx.externalCalendarBusyPeriod.findMany({
    where: {
      tenantId,
      doctorProfileId,
      ...near,
    },
    select,
  });

  const holidayRules = holidays.map((h) => ({ id: h.id, name: h.name, branchId: h.branchId, date: toDay(h.date), isAnnual: h.isAnnual }));
  const occupied = [...appointments, ...holds];
  return new Map(doctors.map(({ id, membership, isActive, ...sizes }) => [id, {
    ...sizes, timezone, holidays: holidayRules,
    acceptsAppointments: isActive && membership.status !== 'DISABLED' && membership.roles.includes('DOCTOR'),
    schedules: schedules.filter((x) => x.doctorProfileId === id).map(toRule),
    leaves: leaves.filter((x) => x.doctorProfileId === id).map((l) => ({ id: l.id, from: toDay(l.startDate), to: toDay(l.endDate), start: l.startMinute, end: l.endMinute })),
    busy: occupied.filter((x) => x.doctorProfileId === id).map((b) => ({ start: b.startsAt, end: b.endsAt })),
    externalBusy: externalBusyRows.filter((x) => x.doctorProfileId === id).map((b) => ({ start: b.startsAt, end: b.endsAt })),
  }]));
}

export interface CalendarSyncMetadata {
  status: IntegrationStatus | 'NOT_CONNECTED';
  lastSyncAt: Date | null;
  isStale: boolean;
  unavailablePolicy: CalendarUnavailablePolicy;
  warning: string | null;
}

/** Reads lightweight Google sync health directly inside a tenant tx (no circular module deps). */
export async function calendarSyncHealthOf(
  tx: Tx,
  tenantId: string,
  doctorIds: string[],
  staleMinutes = 30,
  now = new Date(),
): Promise<Map<string, CalendarSyncMetadata>> {
  const rows = doctorIds.length === 0 ? [] : await tx.googleCalendarAccount.findMany({
    where: { tenantId, doctorProfileId: { in: doctorIds } },
    select: {
      doctorProfileId: true,
      status: true,
      lastSyncAt: true,
      autoSyncEnabled: true,
      unavailablePolicy: true,
    },
  });
  const byDoc = new Map(rows.map((r) => [r.doctorProfileId, r]));
  const staleMs = staleMinutes * 60_000;

  return new Map<string, CalendarSyncMetadata>(doctorIds.map((doctorId) => {
    const a = byDoc.get(doctorId);
    if (!a || a.status === 'DISCONNECTED' || a.status === 'PENDING') {
      return [doctorId, {
        status: a ? a.status : 'NOT_CONNECTED',
        lastSyncAt: a?.lastSyncAt ?? null,
        isStale: false,
        unavailablePolicy: a?.unavailablePolicy ?? 'WARN',
        warning: null,
      }];
    }
    const isError = a.status === 'ERROR' || a.status === 'AUTH_EXPIRED' || a.status === 'PERMISSION_REVOKED';
    const isStale = isError || (a.autoSyncEnabled && (!a.lastSyncAt || now.getTime() - a.lastSyncAt.getTime() > staleMs));
    let warning: string | null = null;
    if (a.status === 'AUTH_EXPIRED') warning = 'Google Calendar authorization expired; external busy times may be outdated.';
    else if (a.status === 'PERMISSION_REVOKED') warning = 'Google Calendar permission revoked; external busy times are unavailable.';
    else if (a.status === 'ERROR') warning = 'Google Calendar sync failed; external busy times may be outdated.';
    else if (isStale) warning = 'Google Calendar sync is stale; confirm external availability before booking.';
    return [doctorId, {
      status: a.status,
      lastSyncAt: a.lastSyncAt,
      isStale,
      unavailablePolicy: a.unavailablePolicy,
      warning,
    }];
  }));
}

/** Changes to one doctor's time run one after another. Take this lock before reading what you are going to rely on. */
export async function lockDoctor(tx: Tx, tenantId: string, doctorId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM doctor_profiles WHERE tenant_id = ${tenantId}::uuid AND id = ${doctorId}::uuid FOR UPDATE`;
}

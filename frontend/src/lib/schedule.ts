import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api } from './api'
import { queryClient, useClinic } from './session'
import type { BreakKind, CalendarDay, Conflict, Day, DayStatus, Doctor, LeaveCategory, LeaveDuration, Page, RequestStatus, Schedule, ScheduleSession, SchedulingRules, SelfService, Time } from './types'

export const WEEKDAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
export const BREAK_LABELS: Record<BreakKind, string> = { LUNCH: 'Lunch', TEA: 'Tea', PERSONAL: 'Personal', CUSTOM: 'Other' }
export const DURATION_LABELS: Record<LeaveDuration, string> = { FULL_DAY: 'Full days', HALF_DAY: 'Half a day', CUSTOM: 'Some hours' }
export const CATEGORY_LABELS: Record<LeaveCategory, string> = { PERSONAL: 'Personal', MEDICAL: 'Medical', EMERGENCY: 'Emergency', OTHER: 'Other' }
export const REQUEST_LABELS: Record<RequestStatus, string> = { PENDING: 'Waiting', APPROVED: 'Approved', REJECTED: 'Refused', CANCELLED: 'Cancelled' }
export const REQUEST_TONES: Record<RequestStatus, string> = {
  PENDING: 'bg-pending text-pending-foreground', APPROVED: 'bg-ok text-ok-foreground', REJECTED: 'bg-destructive/10 text-destructive', CANCELLED: 'bg-secondary',
}
export const DAY_LABELS: Record<DayStatus, string> = { WORKING: 'Working', OFF: 'Day off', LEAVE: 'Leave', HOLIDAY: 'Holiday', INACTIVE: 'Not taking appointments' }
export const DAY_TONES: Record<DayStatus, string> = {
  WORKING: 'bg-ok text-ok-foreground', OFF: 'bg-muted text-muted-foreground', LEAVE: 'bg-destructive/10 text-destructive',
  HOLIDAY: 'bg-secondary text-secondary-foreground', INACTIVE: 'bg-muted text-muted-foreground',
}
export const NOW_LABELS: Record<Doctor['availability'], string> = { ...DAY_LABELS, WORKING: 'Working today', AVAILABLE: 'At work now', BREAK: 'On a break', OFF: 'Not at work now', LEAVE: 'On leave' }
export const NOW_TONES: Record<Doctor['availability'], string> = { ...DAY_TONES, AVAILABLE: 'bg-ok text-ok-foreground', BREAK: 'bg-pending text-pending-foreground' }
export const REASON_LABELS: Record<Conflict['reason'], string> = {
  INACTIVE: 'Doctor takes no appointments', LEAVE: 'Doctor on leave', HOLIDAY: 'Holiday', OUTSIDE_HOURS: 'Outside working hours',
}

export const todayIn = (timeZone: string): Day => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const utc = (day: Day) => new Date(`${day}T00:00:00Z`)
export const addDays = (day: Day, n: number): Day => new Date(utc(day).getTime() + n * 86_400_000).toISOString().slice(0, 10)
/** The same day of another month, or that month's last day. */
export function addMonths(day: Day, n: number): Day {
  const d = utc(day)
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0))
  return new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(d.getUTCDate(), last.getUTCDate()))).toISOString().slice(0, 10)
}
export const weekdayOf = (day: Day): number => utc(day).getUTCDay() || 7

export const formatDay = (day: Day, options: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) =>
  new Intl.DateTimeFormat('en-IN', { ...options, timeZone: 'UTC' }).format(utc(day))
export const formatDays = (from: Day, to: Day | null) =>
  to === null ? `from ${formatDay(from)}` : from === to ? formatDay(from) : `${formatDay(from)} to ${formatDay(to)}`

export const minutesOf = (time: Time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
/** '13:30' as '1:30 pm' */
export function formatTime(time: Time): string {
  const hour = Number(time.slice(0, 2)) % 24
  return `${hour % 12 || 12}:${time.slice(3)} ${hour < 12 ? 'am' : 'pm'}`
}
export const formatTimes = (r: { start: Time; end: Time }) => `${formatTime(r.start)} to ${formatTime(r.end)}`

/** Sessions by weekday, Monday first, days off included. */
export const byWeekday = (sessions: ScheduleSession[]) =>
  [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, sessions: sessions.filter((s) => s.weekday === weekday) }))

export const describeSizes = (s: Pick<Schedule, 'consultationMinutes' | 'bufferMinutes' | 'slotIntervalMinutes'>) => [
  s.consultationMinutes && `${s.consultationMinutes} minutes per consultation`,
  s.bufferMinutes && `${s.bufferMinutes} minutes free afterwards`,
  s.slotIntervalMinutes && `a new start every ${s.slotIntervalMinutes} minutes`,
].filter(Boolean).join(', ')

/** Hours, leave, calendar and availability depend on each other: after a change, everything of the clinic is read again. */
export async function scheduleChanged(clinicId: string): Promise<void> {
  void queryClient.invalidateQueries({ queryKey: ['audit', clinicId] })
  await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId] })
}

export const doctorNamesQuery = (clinicId: string) => ({
  queryKey: ['clinic', clinicId, 'doctors', 'names'], queryFn: () => api<Page<Doctor>>('/doctors?pageSize=100', { clinicId }),
})

/** Names for filters and forms. shortcut: the first 100 doctors, add a search box when a clinic has more. */
export function useDoctorNames(clinicId: string, enabled = true): Record<string, string> {
  const { data } = useQuery({ ...doctorNamesQuery(clinicId), enabled })
  return Object.fromEntries((data?.items ?? []).map((d) => [d.id, d.displayName]))
}

/** The day in words: label of every calendar cell. */
export function describeDay(day: CalendarDay): string {
  const open = day.sessions.filter((s) => !s.holiday)
  return [
    DAY_LABELS[day.status], day.status === 'WORKING' && open.map(formatTimes).join(' and '), day.status === 'WORKING' && day.leaves.length > 0 && 'partly on leave',
    day.override && 'changed day', day.appointmentCount > 0 && (day.appointmentCount === 1 ? '1 appointment' : `${day.appointmentCount} appointments`),
  ].filter(Boolean).join(', ')
}

export type Moment =
  | { kind: 'FREE' | 'BOOKED' | 'BREAK' | 'LEAVE' | 'HOLIDAY'; until: Time }
  | { kind: 'OFF'; next: Time | null; worked: boolean }
  | { kind: 'INACTIVE' }

/** What a doctor does at one minute of the day, from the calendar's data. Leave and holidays win over hours, as in the API. */
export function momentAt(day: CalendarDay, minute: number): Moment {
  const covers = (r: { start: Time; end: Time }) => minutesOf(r.start) <= minute && minute < minutesOf(r.end)
  if (day.status === 'INACTIVE') return { kind: 'INACTIVE' }
  const leave = day.leaves.find(covers)
  if (leave) return { kind: 'LEAVE', until: leave.end }
  const session = day.sessions.find(covers)
  if (session?.holiday) return { kind: 'HOLIDAY', until: session.end }
  const booked = day.appointments.find((a) => !['NO_SHOW', 'CANCELLED', 'REJECTED', 'EXPIRED'].includes(a.status) && covers(a))
  if (booked) return { kind: 'BOOKED', until: booked.end }
  if (!session) {
    const open = day.sessions.filter((s) => !s.holiday)
    const next = open.map((s) => s.start).filter((t) => minutesOf(t) > minute).sort()[0] ?? null
    return { kind: 'OFF', next, worked: open.some((s) => minutesOf(s.end) <= minute) }
  }
  const pause = session.breaks.find(covers)
  if (pause) return { kind: 'BREAK', until: pause.end }
  const starts = [...session.breaks, ...day.leaves, ...day.appointments].map((r) => r.start).filter((t) => minutesOf(t) > minute)
  return { kind: 'FREE', until: [session.end, ...starts].sort()[0] }
}

export function describeMoment(m: Moment): string {
  switch (m.kind) {
    case 'FREE': return `Free until ${formatTime(m.until)}`
    case 'BOOKED': return `Appointment until ${formatTime(m.until)}`
    case 'BREAK': return `On a break until ${formatTime(m.until)}`
    case 'LEAVE': return m.until === '24:00' ? 'On leave' : `On leave until ${formatTime(m.until)}`
    case 'HOLIDAY': return 'Closed for a holiday'
    case 'INACTIVE': return DAY_LABELS.INACTIVE
    case 'OFF': return m.next ? `Starts at ${formatTime(m.next)}` : m.worked ? 'Finished for the day' : DAY_LABELS.OFF
  }
}

/** Day and minute at the clinic */
export function clockIn(timeZone: string, at = new Date()): { today: Day; minute: number } {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)
  return { today: todayIn(timeZone), minute: minutesOf(time) }
}

/** Follows the clinic's clock, so that a screen left open stays right, also past midnight. */
export function useClock(timeZone: string) {
  const [now, setNow] = useState(() => clockIn(timeZone))
  useEffect(() => {
    const timer = setInterval(() => setNow(clockIn(timeZone)), 15_000)
    return () => clearInterval(timer)
  }, [timeZone])
  return now
}

export const rulesQuery = (clinicId: string) => ({
  queryKey: ['clinic', clinicId, 'rules'], queryFn: () => api<SchedulingRules>('/scheduling-settings', { clinicId }),
})

/** What this person may do with the doctors they see. Doctors see only themselves, so no doctor is needed here. */
export function useRights(): { hours: SelfService; leave: SelfService } {
  const clinic = useClinic()
  const manages = clinic.can('schedule:manage')
  const asDoctor = !manages && clinic.can('schedule:request')
  const { data } = useQuery({ ...rulesQuery(clinic.id), enabled: asDoctor })
  if (asDoctor) return { hours: data?.doctorSchedule ?? 'NONE', leave: data?.doctorLeave ?? 'NONE' }
  return { hours: manages ? 'DIRECT' : 'NONE', leave: !manages ? 'NONE' : clinic.can('schedule:approve') ? 'DIRECT' : 'APPROVAL' }
}

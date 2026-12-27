import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { queryClient } from './session'
import type { BreakKind, Conflict, Day, DayStatus, Doctor, LeaveCategory, LeaveDuration, Page, RequestStatus, Schedule, ScheduleSession, Time } from './types'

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

/** Names for filters and forms. shortcut: the first 100 doctors, add a search box when a clinic has more. */
export function useDoctorNames(clinicId: string, enabled = true): Record<string, string> {
  const { data } = useQuery({
    queryKey: ['clinic', clinicId, 'doctors', 'names'], enabled, queryFn: () => api<Page<Doctor>>('/doctors?pageSize=100', { clinicId }),
  })
  return Object.fromEntries((data?.items ?? []).map((d) => [d.id, d.displayName]))
}

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { useSearchParams } from 'react-router'
import { Chip, Empty, Filter, Loaded, PageHeader, Pager, Panel, StatusBadge } from '@/components/common'
import { ViewCrossfade } from '@/components/motion-primitives'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs } from '@/components/ui/tabs'
import { api, query } from '@/lib/api'
import { APPOINTMENT_STATUS_LABELS, APPOINTMENT_STATUS_TONES } from '@/lib/appointments'
import { GOOGLE_STATUS_LABELS, matchesSyncFilter } from '@/lib/google-calendar'
import {
  addDays, addMonths, BREAK_LABELS, DAY_LABELS, DAY_TONES, describeDay, formatDay, formatTime, formatTimes, minutesOf, todayIn, useDoctorNames, weekdayOf, WEEKDAYS,
} from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import type { Calendar, CalendarAppointment, CalendarDay, CalendarDoctor, CalendarView, Day, DayStatus, Time } from '@/lib/types'
import { cn } from '@/lib/utils'
import { branchesQuery } from './branches'

/** The list shows the appointments of a week; the others show each doctor's time. */
type Mode = CalendarView | 'list'
const VIEWS: Record<Mode, string> = { day: 'Day', week: 'Week', month: 'Month', list: 'List' }
const PAGE_SIZES: Record<CalendarView, number> = { day: 50, week: 25, month: 50 }
const ACTIVE_CALENDAR_STATUSES = ['PENDING_APPROVAL', 'RESCHEDULE_REQUESTED', 'CONFIRMED', 'COMPLETED', 'NO_SHOW'] as const satisfies readonly CalendarAppointment['status'][]
const CALENDAR_STATUSES = [...ACTIVE_CALENDAR_STATUSES, 'CANCELLED'] as const satisfies readonly CalendarAppointment['status'][]
const FILTER_APPOINTMENT_LABELS: Record<string, string> = Object.fromEntries(
  CALENDAR_STATUSES.map((s) => [s, APPOINTMENT_STATUS_LABELS[s]]),
)
const EVENT_TYPE_OPTIONS = {
  APPOINTMENTS: 'Appointments',
  EXTERNAL: 'External busy',
  CONFLICTS: 'Conflicts',
}
const SYNC_STATUS_OPTIONS = {
  CONNECTED: 'Connected',
  ISSUE: 'Stale / Error',
  DISCONNECTED: 'Not connected',
}
const CONFLICT_RING = 'ring-2 ring-destructive'
const APPOINTMENT_TONES: Record<CalendarAppointment['status'], string> = {
  PENDING_APPROVAL: 'bg-waiting',
  RESCHEDULE_REQUESTED: 'bg-waiting ring-1 ring-inset ring-highlight-foreground/70',
  CONFIRMED: 'bg-primary',
  COMPLETED: 'bg-muted-foreground',
  NO_SHOW: 'bg-destructive',
  CANCELLED: 'border border-dashed border-muted-foreground bg-card',
  REJECTED: 'bg-destructive',
  EXPIRED: 'bg-away',
}

interface Selected { doctor: CalendarDoctor; day: CalendarDay }
type OnSelect = (selected: Selected) => void

export function CalendarPage() {
  const clinic = useClinic()
  const clinicId = clinic.id
  const seesAll = clinic.can('doctor:read-all')
  const cancelledToggleId = useId()
  // In the URL, so that a view can be bookmarked and Back works
  const [params, setParams] = useSearchParams()
  const mode = (Object.keys(VIEWS) as Mode[]).find((v) => v === params.get('view')) ?? 'week'
  const view: CalendarView = mode === 'list' ? 'week' : mode
  const booking = (Object.keys(APPOINTMENT_STATUS_LABELS) as CalendarAppointment['status'][]).find((s) => s === params.get('booking')) ?? ''
  const includeCancelled = params.get('cancelled') === '1'
  const fetchCancelled = includeCancelled || (mode === 'list' && booking === 'CANCELLED')
  const today = todayIn(clinic.timezone)
  const date = /^20\d\d-\d\d-\d\d$/.test(params.get('date') ?? '') ? params.get('date')! : today
  const [doctorId, branchId, status, eventType, syncFilter, page] = [
    params.get('doctor') ?? '',
    params.get('branch') ?? '',
    params.get('status') ?? '',
    params.get('eventType') ?? '',
    params.get('sync') ?? '',
    Number(params.get('page') ?? 1),
  ]
  const [selected, setSelected] = useState<Selected | null>(null)
  const names = useDoctorNames(clinicId, seesAll)
  const branches = useQuery(branchesQuery(clinicId))

  function show(changes: Record<string, string>) {
    const next = new URLSearchParams(params)
    if (!('page' in changes)) next.delete('page')
    for (const [key, value] of Object.entries(changes)) if (value) next.set(key, value); else next.delete(key)
    setParams(next)
  }
  const move = (n: number) => show({ date: view === 'month' ? addMonths(date, n) : addDays(date, view === 'week' ? 7 * n : n) })

  const calendar = useQuery({
    queryKey: ['clinic', clinicId, 'calendar', view, date, doctorId, branchId, fetchCancelled, page], placeholderData: keepPreviousData,
    queryFn: () => api<Calendar>(
      `/calendar/${view}${query({
        date,
        doctorId,
        branchId,
        includeCancelled: fetchCancelled ? 'true' : undefined,
        page,
        pageSize: PAGE_SIZES[view],
      })}`,
      { clinicId },
    ),
  })

  return (
    <>
      <PageHeader title="Calendar" note="Zero-PII availability calendar with working hours, breaks, leave, and external busy overlays." art="calendar">
        <Tabs
          value={mode}
          onChange={(v) => show({ view: v })}
          label="Calendar view"
          layoutGroup="calendar-view"
          items={(Object.entries(VIEWS) as [Mode, string][]).map(([value, label]) => ({ value, label }))}
        />
      </PageHeader>
      <div className="mb-4 flex flex-wrap items-center gap-2 sm:gap-3">
        <div className="flex gap-2">
          <Button variant="outline" aria-label={`Previous ${view}`} onClick={() => move(-1)}>Previous</Button>
          <Button variant="outline" onClick={() => show({ date: '' })}>Today</Button>
          <Button variant="outline" aria-label={`Next ${view}`} onClick={() => move(1)}>Next</Button>
        </div>
        <Input type="date" aria-label="Date" className="w-40" value={date} onChange={(e) => { if (e.target.value) show({ date: e.target.value }) }} />
        {seesAll && <Filter label="Doctor" all="All doctors" options={names} value={doctorId} onChange={(v) => show({ doctor: v })} />}
        <Filter label="Branch" all="All branches" options={Object.fromEntries((branches.data ?? []).map((b) => [b.id, b.name]))} value={branchId} onChange={(v) => show({ branch: v })} />
        {mode === 'list'
          ? <Filter label="Appointment status" all="Any status" options={FILTER_APPOINTMENT_LABELS} value={booking} onChange={(v) => show({ booking: v })} />
          : <Filter label="Availability" all="Any availability" options={DAY_LABELS} value={status} onChange={(v) => show({ status: v })} />}
        <Filter label="Event type" all="All events" options={EVENT_TYPE_OPTIONS} value={eventType} onChange={(v) => show({ eventType: v })} />
        <Filter label="Sync status" all="All sync states" options={SYNC_STATUS_OPTIONS} value={syncFilter} onChange={(v) => show({ sync: v })} />
        <Label htmlFor={cancelledToggleId} className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border bg-card px-3 py-1.5 text-sm font-normal">
          <Checkbox
            id={cancelledToggleId}
            checked={fetchCancelled}
            onCheckedChange={(checked) => show({ cancelled: checked === true ? '1' : '', ...(!checked && booking === 'CANCELLED' ? { booking: '' } : {}) })}
          />
          <span>Cancelled</span>
        </Label>
      </div>
      <Loaded query={calendar}>
        {(data) => {
          // A doctor stays if at least one day matches. shortcut: filters the loaded page, move it to the API if clinics page through 50 doctors
          const doctors = data.doctors.items.filter((d) => {
            if (syncFilter && !matchesSyncFilter(d.googleSync?.status, syncFilter, d.googleSync?.isStale)) return false
            if (eventType === 'EXTERNAL' && !d.days.some((day) => (day.externalBusyCount ?? day.externalBusy?.length ?? 0) > 0)) return false
            if (eventType === 'CONFLICTS' && !d.days.some((day) => (day.conflictCount ?? day.conflicts?.length ?? 0) > 0)) return false
            if (eventType === 'APPOINTMENTS' && !d.days.some((day) => day.appointmentCount > 0)) return false
            return mode === 'list' || !status || d.days.some((day) => day.status === status)
          })
          const views = { data, doctors, status: status as DayStatus | '', eventType, onSelect: setSelected }
          return (
            <>
              <Panel title={titleOf(view, data)} className={cn('transition-opacity duration-200', calendar.isPlaceholderData && 'opacity-60')}>
                <Holidays data={data} />
                <ViewCrossfade viewKey={`${mode}-${view}-${data.from}`}>
                  {mode === 'list' ? <AppointmentList data={data} branchId={branchId} booking={booking} onSelect={setSelected} />
                    : doctors.length === 0 ? <Empty>{status || branchId || doctorId || eventType || syncFilter ? 'No doctor matches these filters.' : 'No doctors yet.'}</Empty>
                    : view === 'month' ? <MonthView {...views} onDay={(day) => show({ view: 'day', date: day })} />
                      : view === 'week' && doctors.length > 1 ? <WeekTable {...views} />
                        : <Timeline {...views} />}
                </ViewCrossfade>
                <Pager data={data.doctors} onPage={(p) => show({ page: String(p) })} />
              </Panel>
              {mode !== 'list' && <Legend includeCancelled={fetchCancelled} />}
            </>
          )
        }}
      </Loaded>
      <DayDialog
        selected={selected}
        holidays={calendar.data?.holidays ?? []}
        includeCancelled={fetchCancelled}
        onClose={() => setSelected(null)}
      />
    </>
  )
}

const titleOf = (view: CalendarView, { from, to }: Calendar) => {
  if (view === 'day') return formatDay(from, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  if (view === 'month') return formatDay(from, { month: 'long', year: 'numeric' })
  return `${formatDay(from, { day: 'numeric', month: 'short' })} to ${formatDay(to, { day: 'numeric', month: 'short', year: 'numeric' })}`
}

function Holidays({ data }: { data: Calendar }) {
  if (data.holidays.length === 0) return null
  return (
    <ul className="flex flex-wrap gap-x-6 gap-y-1 border-b bg-muted px-5 py-3">
      {data.holidays.map((h) => (
        <li key={h.id + h.date}><span className="font-medium">{h.name}</span>, {formatDay(h.date, { weekday: 'short', day: 'numeric', month: 'short' })}{h.branch && `, only ${h.branch.name}`}</li>
      ))}
    </ul>
  )
}

/** Without patient details: the calendar API leaves them out. shortcut: pages by doctor, needs an appointments API once a clinic has over 25 */
function AppointmentList({ data, branchId, booking, onSelect }: { data: Calendar; branchId: string; booking: CalendarAppointment['status'] | ''; onSelect: OnSelect }) {
  const days = (data.doctors.items[0]?.days ?? []).map(({ date }, i) => ({
    date,
    rows: data.doctors.items.flatMap((doctor) => doctor.days[i].appointments.map((appointment) => ({ doctor, day: doctor.days[i], appointment })))
      .filter(({ appointment: a }) => (!booking || a.status === booking) && (!branchId || a.branchId === branchId))
      .sort((a, b) => a.appointment.start.localeCompare(b.appointment.start)),
  })).filter((d) => d.rows.length > 0)
  if (days.length === 0) return <Empty>No appointments match in this week.</Empty>
  return days.map(({ date, rows }) => (
    <section key={date} className="border-b last:border-b-0">
      <h3 className="bg-muted px-5 py-2 font-semibold">{formatDay(date, { weekday: 'long', day: 'numeric', month: 'long' })}</h3>
      <ul className="divide-y">
        {rows.map(({ doctor, day, appointment: a }) => (
          <li key={a.id}>
            <button type="button" onClick={() => onSelect({ doctor, day })} className={cn(cell, 'flex w-full cursor-pointer flex-wrap items-center gap-x-5 gap-y-1.5 px-5 py-3 text-left hover:bg-accent')}>
              <span className="w-44 shrink-0 font-medium tabular-nums">{formatTimes(a)}</span>
              <span className="font-mono text-xs text-muted-foreground tabular-nums">{a.appointmentNumber}</span>
              <span className="min-w-0 grow">{doctor.displayName}<BranchName id={a.branchId} /></span>
              <StatusBadge tone={APPOINTMENT_STATUS_TONES[a.status]}>{APPOINTMENT_STATUS_LABELS[a.status]}</StatusBadge>
            </button>
          </li>
        ))}
      </ul>
    </section>
  ))
}

function BranchName({ id }: { id: string }) {
  const branches = useQuery(branchesQuery(useClinic().id))
  const name = branches.data?.find((b) => b.id === id)?.name
  return name ? <span className="text-muted-foreground">, {name}</span> : null
}

interface ViewProps { data: Calendar; doctors: CalendarDoctor[]; status: DayStatus | ''; eventType: string; onSelect: OnSelect }
const cell = 'outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset'
const faded = (status: DayStatus | '', day: CalendarDay) => status !== '' && day.status !== status && 'opacity-35'

/** One bar per row, all on the same hours: many doctors on one day, or the days of one doctor. */
function Timeline({ data, doctors, status, eventType, onSelect }: ViewProps) {
  const rows = doctors.flatMap((doctor) => doctor.days.map((day) => ({ doctor, day })))
  const single = data.from !== data.to
  const times = rows.flatMap(({ day }) => [...day.sessions, ...day.appointments, ...(day.externalBusy ?? [])])
  const showAppointments = !eventType || eventType === 'APPOINTMENTS' || eventType === 'CONFLICTS'
  const showExternal = !eventType || eventType === 'EXTERNAL' || eventType === 'CONFLICTS'
  const first = Math.floor(Math.min(...times.map((t) => minutesOf(t.start)), times.length ? Infinity : 540) / 60)
  const last = Math.ceil(Math.max(...times.map((t) => minutesOf(t.end)), times.length ? 0 : 1080) / 60)
  const share = (minutes: number) => ((Math.min(Math.max(minutes, first * 60), last * 60) - first * 60) / ((last - first) * 60)) * 100
  const place = (r: { start: Time; end: Time }) => ({ left: `${share(minutesOf(r.start))}%`, width: `${share(minutesOf(r.end)) - share(minutesOf(r.start))}%` })
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i)
  const grid = 'grid gap-x-4 gap-y-1 px-5 sm:grid-cols-[11rem_minmax(0,1fr)]'
  return (
    <>
      <div aria-hidden className={cn(grid, 'pt-3')}>
        <div className="relative h-5 text-xs text-muted-foreground sm:col-start-2">
          {hours.map((h, i) => (
            <span
              key={h} style={{ left: `${(i / (hours.length - 1)) * 100}%` }}
              className={cn('absolute whitespace-nowrap', i === hours.length - 1 ? '-translate-x-full' : i > 0 && '-translate-x-1/2', i % 2 === 1 && 'max-md:hidden', hours.length > 9 && i % 4 !== 0 && 'max-sm:hidden')}
            >
              {formatTime(`${String(h % 24).padStart(2, '0')}:00`).replace(':00', '')}
            </span>
          ))}
        </div>
      </div>
      <ul className="divide-y pb-2">
        {rows.map(({ doctor, day }) => {
          const name = single ? formatDay(day.date, { weekday: 'long', day: 'numeric', month: 'short' }) : doctor.displayName
          return (
            <li key={doctor.id + day.date}>
              <button type="button" className={cn(cell, grid, 'w-full cursor-pointer items-center py-3 text-left hover:bg-muted', faded(status, day))} onClick={() => onSelect({ doctor, day })}>
                <span>
                  <span className={cn('font-medium', day.date === data.today && single && 'text-primary underline underline-offset-4')}>{name}</span>
                  <span className="block text-sm text-muted-foreground">{day.status === 'WORKING' ? <span className="sr-only">{describeDay(day)}</span> : describeDay(day)}{!single && day.status === 'WORKING' && doctor.specialization}</span>
                </span>
                <span aria-hidden className="relative block h-11 overflow-hidden rounded-md bg-muted">
                  {hours.slice(1, -1).map((h) => <span key={h} style={{ left: `${share(h * 60)}%` }} className="absolute inset-y-0 border-l" />)}
                  {day.sessions.map((s) => (
                    <span key={s.start} style={place(s)} className={cn('absolute inset-y-0', s.holiday || day.status === 'INACTIVE' ? 'bg-secondary' : 'bg-ok', day.override && 'border-y-2 border-dashed border-primary')} />
                  ))}
                  {day.sessions.flatMap((s) => s.breaks).map((b) => <span key={b.start} style={place(b)} className="stripes absolute inset-y-0" />)}
                  {day.leaves.map((l) => <span key={l.start} style={place(l)} className="absolute inset-y-0 bg-away" />)}
                  {showExternal && (day.externalBusy ?? []).map((b) => (
                    <span key={b.id} style={place(b)} className="hatched absolute inset-y-1 rounded-sm border border-dashed border-foreground/45 opacity-90" />
                  ))}
                  {showAppointments && day.appointments.map((a) => {
                    const hasConflict = (day.conflicts ?? []).some((c) => c.appointmentId === a.id && c.status === 'OPEN')
                    return (
                      <span
                        key={a.id}
                        style={place(a)}
                        className={cn('absolute inset-y-1.5 rounded-sm border-r-2 border-card', APPOINTMENT_TONES[a.status], hasConflict && CONFLICT_RING)}
                      />
                    )
                  })}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </>
  )
}

const shortTimes = (r: { start: Time; end: Time }) => `${formatTime(r.start)} – ${formatTime(r.end)}`.replaceAll(':00', '')

function WeekTable({ data, doctors, status, onSelect }: ViewProps) {
  const days = doctors[0].days.map((d) => d.date)
  return (
    <div role="region" aria-label="Week, one row per doctor" tabIndex={0} className={cn(cell, 'relative overflow-x-auto')}>
      <table className="w-full min-w-[56rem] table-fixed border-collapse text-sm">
        <thead>
          <tr className="border-b">
            <th scope="col" className="sticky left-0 z-10 w-36 bg-card px-3 py-2 text-left font-medium">Doctor</th>
            {days.map((d) => (
              <th key={d} scope="col" className={cn('px-2 py-2 text-left font-medium', d === data.today && 'text-primary underline underline-offset-4')}>{formatDay(d, { weekday: 'short', day: 'numeric' })}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {doctors.map((doctor) => (
            <tr key={doctor.id} className="border-b last:border-b-0">
              <th scope="row" className="sticky left-0 z-10 bg-card px-3 py-2 text-left font-medium break-words">{doctor.displayName}</th>
              {doctor.days.map((day) => (
                <td key={day.date} className="h-px p-1 align-top">
                  <button
                    type="button" onClick={() => onSelect({ doctor, day })}
                    className={cn(cell, 'grid h-full min-h-16 w-full cursor-pointer content-start gap-0.5 rounded-md p-1.5 text-left', DAY_TONES[day.status], day.override && 'border-2 border-dashed border-primary', faded(status, day))}
                  >
                    <span className="sr-only">{`${doctor.displayName}, ${formatDay(day.date)}: ${describeDay(day)}`}</span>
                    <span aria-hidden className="grid gap-0.5">
                      {day.status === 'WORKING' ? day.sessions.filter((s) => !s.holiday).map((s) => <span key={s.start}>{shortTimes(s)}</span>) : <span>{DAY_LABELS[day.status]}</span>}
                      {day.status === 'WORKING' && day.leaves.length > 0 && <span className="font-medium">Partly on leave</span>}
                      {day.appointmentCount > 0 && <span className="font-semibold">{day.appointmentCount} booked</span>}
                      {(day.externalBusyCount ?? 0) > 0 && <span className="text-xs text-muted-foreground">{day.externalBusyCount} Google busy</span>}
                      {(day.conflictCount ?? 0) > 0 && <span className="text-xs font-semibold text-destructive">{day.conflictCount} conflict{(day.conflictCount ?? 0) > 1 ? 's' : ''}</span>}
                    </span>
                  </button>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** One doctor: each cell is that doctor's day. Several: how many work, and a click opens the day. */
function MonthView({ data, doctors, status, onSelect, onDay }: ViewProps & { onDay: (day: Day) => void }) {
  const [only] = doctors.length === 1 ? doctors : []
  const blanks = weekdayOf(data.from) - 1
  return (
    <div className="p-3 sm:p-5">
      <div aria-hidden className="grid grid-cols-7 gap-1 pb-1 text-center text-sm font-medium text-muted-foreground">
        {WEEKDAYS.slice(1).map((d) => <span key={d}>{d.slice(0, 3)}</span>)}
      </div>
      <ul className="grid grid-cols-7 gap-1">
        {doctors[0].days.map(({ date }, i) => {
          const all = doctors.map((d) => d.days[i])
          const working = all.filter((d) => d.status === 'WORKING').length
          const away = all.filter((d) => d.status === 'LEAVE').length
          const booked = all.reduce((sum, d) => sum + d.appointmentCount, 0)
          const matches = status ? all.filter((d) => d.status === status).length : all.length
          const tone = only ? DAY_TONES[all[0].status] : working > 0 ? DAY_TONES.WORKING : all.some((d) => d.status === 'HOLIDAY') ? DAY_TONES.HOLIDAY : DAY_TONES.OFF
          const words = only ? describeDay(all[0]) : [`${working} working`, away > 0 && `${away} on leave`, booked > 0 && `${booked} booked`].filter(Boolean).join(', ')
          return (
            <li key={date} style={i === 0 ? { gridColumnStart: blanks + 1 } : undefined}>
              <button
                type="button" onClick={() => (only ? onSelect({ doctor: only, day: all[0] }) : onDay(date))}
                className={cn(
                  cell, 'grid h-full min-h-14 w-full cursor-pointer content-start gap-0.5 rounded-md p-1.5 text-left text-sm sm:min-h-24', tone, matches === 0 && 'opacity-35',
                  only && all[0].override && 'border-2 border-dashed border-primary',
                )}
              >
                <span className="sr-only">{`${formatDay(date)}: ${words}`}</span>
                <span aria-hidden className={cn('font-semibold tabular-nums', date === data.today && 'justify-self-start rounded bg-primary px-1.5 text-primary-foreground')}>{Number(date.slice(8))}</span>
                <span aria-hidden className="grid gap-0.5 max-sm:hidden">
                  {only ? (all[0].status === 'WORKING' ? all[0].sessions.filter((s) => !s.holiday).map((s) => <span key={s.start}>{shortTimes(s)}</span>) : DAY_LABELS[all[0].status])
                    : <><span>{working} working</span>{away > 0 && <span>{away} on leave</span>}</>}
                  {booked > 0 && <span className="font-semibold">{booked} booked</span>}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Legend({ includeCancelled }: { includeCancelled: boolean }) {
  const statuses = includeCancelled ? CALENDAR_STATUSES : ACTIVE_CALENDAR_STATUSES
  const items: [string, string][] = [
    ['bg-ok', 'Working hours'], ['stripes', 'Break'], ['bg-away', 'Leave'], ['bg-secondary', 'Holiday'], ['border-2 border-dashed border-primary', 'Changed day'],
    ['hatched border border-dashed border-foreground/45', 'External busy (Google)'],
    ['ring-2 ring-destructive bg-alert', 'Calendar conflict'],
    ...statuses.map((s): [string, string] => [APPOINTMENT_TONES[s], APPOINTMENT_STATUS_LABELS[s]]),
  ]
  return (
    <ul aria-label="Colours" className="mt-4 flex flex-wrap gap-x-5 gap-y-2 rounded-xl border border-border bg-card px-4 py-3 text-xs font-medium text-muted-foreground">
      {items.map(([tone, label]) => <li key={label} className="flex items-center gap-2"><span aria-hidden className={cn('size-3.5 rounded-sm border', tone)} />{label}</li>)}
    </ul>
  )
}

function DayDialog({
  selected,
  holidays,
  includeCancelled,
  onClose,
}: {
  selected: Selected | null
  holidays: Calendar['holidays']
  includeCancelled: boolean
  onClose: () => void
}) {
  return (
    <Dialog open={selected !== null} onOpenChange={(open) => { if (!open) onClose() }}>
      {selected && (
        <DialogContent className="max-h-[90svh] overflow-y-auto">
          <DayDetails
            {...selected}
            holidays={holidays.filter((h) => h.date === selected.day.date)}
            includeCancelled={includeCancelled}
          />
        </DialogContent>
      )}
    </Dialog>
  )
}

function DayDetails({
  doctor,
  day,
  holidays,
  includeCancelled,
}: Selected & { holidays: Calendar['holidays']; includeCancelled: boolean }) {
  const clinic = useClinic()
  // The month has only numbers; this one day has the appointment numbers, times and statuses (never patient details)
  const full = useQuery({
    queryKey: ['clinic', clinic.id, 'calendar', 'details', doctor.id, day.date, includeCancelled],
    enabled: day.appointmentCount > 0 && day.appointments.length === 0,
    queryFn: () => api<Calendar>(
      `/calendar/day${query({ date: day.date, doctorId: doctor.id, includeCancelled: includeCancelled ? 'true' : undefined })}`,
      { clinicId: clinic.id },
    ),
  })
  const appointments = full.data?.doctors.items[0]?.days[0].appointments ?? day.appointments
  const list = (title: string, items: string[]) => items.length > 0 && (
    <section><h3 className="font-semibold">{title}</h3><ul>{items.map((text) => <li key={text}>{text}</li>)}</ul></section>
  )
  return (
    <>
      <DialogHeader>
        <DialogTitle>{doctor.displayName}</DialogTitle>
        <DialogDescription>{formatDay(day.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-4 text-base">
        <p><Chip tone={DAY_TONES[day.status]}>{DAY_LABELS[day.status]}</Chip></p>
        {day.override && <p>Hours were changed for this day{day.override.note ? `: ${day.override.note}` : '.'}</p>}
        {list('Holiday', holidays.map((h) => `${h.name}${h.branch ? `, only ${h.branch.name}` : ''}${h.description ? `. ${h.description}` : ''}`))}
        {list('Working hours', day.sessions.map((s) => `${formatTimes(s)}, ${s.branch.name}${s.holiday ? ` (closed: ${s.holiday})` : ''}`))}
        {list('Breaks', day.sessions.flatMap((s) => s.breaks).map((b) => `${formatTimes(b)}, ${b.label || BREAK_LABELS[b.kind]}`))}
        {list('Leave', day.leaves.map((l) => (l.start === '00:00' && l.end === '24:00' ? 'All day' : formatTimes(l))))}
        {doctor.googleSync && doctor.googleSync.status !== 'NOT_CONNECTED' && (
          <p className="text-xs text-muted-foreground">
            Google Calendar: <span className="font-medium text-foreground">{GOOGLE_STATUS_LABELS[doctor.googleSync.status]}</span>
            {doctor.googleSync.warning && <span className="block text-destructive">{doctor.googleSync.warning}</span>}
          </p>
        )}
        {(day.externalBusy?.length ?? 0) > 0 && (
          <section>
            <h3 className="mb-1.5 font-semibold">External busy (Google Calendar)</h3>
            <ul className="divide-y rounded-lg border">
              {day.externalBusy!.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="font-medium tabular-nums">{b.isAllDay ? 'All day' : formatTimes(b)}</span>
                  <span className="text-muted-foreground break-words">{b.label}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {(day.conflicts?.length ?? 0) > 0 && (
          <section>
            <h3 className="mb-1.5 font-semibold text-destructive">Open calendar conflicts</h3>
            <ul className="divide-y rounded-lg border border-destructive/40 bg-alert/30">
              {day.conflicts!.map((c) => (
                <li key={c.id} className="px-3 py-2 text-sm">
                  <span className="font-medium text-alert-foreground">Overlap with external Google busy event</span>
                  {c.externalStart && c.externalEnd && (
                    <span className="block text-xs text-muted-foreground tabular-nums">{formatTimes({ start: c.externalStart, end: c.externalEnd })}</span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {full.isError ? (
          <p role="alert">{full.error.message}</p>
        ) : appointments.length > 0 && (
          <section>
            <h3 className="mb-1.5 font-semibold">Appointments</h3>
            <ul className="divide-y rounded-lg border">
              {appointments.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                    <span className="font-medium tabular-nums">{formatTimes(a)}</span>
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">{a.appointmentNumber}</span>
                  </span>
                  <StatusBadge tone={APPOINTMENT_STATUS_TONES[a.status]}>
                    {APPOINTMENT_STATUS_LABELS[a.status]}
                  </StatusBadge>
                </li>
              ))}
            </ul>
          </section>
        )}
        {full.isLoading && <p role="status">Loading appointments…</p>}
      </div>
    </>
  )
}

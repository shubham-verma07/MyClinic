import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowLeft, CalendarClock, ExternalLink, Mail, Phone, UserRound } from 'lucide-react'
import { useId, useState, type MouseEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import {
  ApproveAppointmentDialog,
  CancelAppointmentDialog,
  RejectAppointmentDialog,
  RescheduleAppointmentDialog,
  type AppointmentSummaryTarget,
} from '@/components/appointment-dialogs'
import { BookAppointmentDialog } from '@/components/book-appointment-dialog'
import { AddButton, Chip, Empty, Filter, Loaded, PageHeader, Pager, Panel, StatusBadge } from '@/components/common'
import { ViewCrossfade } from '@/components/motion-primitives'
import { SidePanel } from '@/components/side-panel'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs } from '@/components/ui/tabs'
import { api, query } from '@/lib/api'
import {
  APPOINTMENT_STATUS_LABELS,
  APPOINTMENT_STATUS_TONES,
  getAllowedAppointmentActions,
} from '@/lib/appointments'
import { formatDateTime } from '@/lib/format'
import { GOOGLE_STATUS_LABELS, matchesSyncFilter } from '@/lib/google-calendar'
import {
  addDays, addMonths, BREAK_LABELS, DAY_LABELS, DAY_TONES, describeDay, formatDay, formatTime, formatTimes, minutesOf, todayIn, useDoctorNames, weekdayOf, WEEKDAYS,
} from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import type {
  AppointmentDetail,
  Calendar,
  CalendarAppointment,
  CalendarDay,
  CalendarDoctor,
  CalendarView,
  Day,
  DayStatus,
  Time,
} from '@/lib/types'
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

interface SelectedDoctorDay {
  kind: 'doctor-day'
  doctor: CalendarDoctor
  day: CalendarDay
}
interface SelectedDateSummary {
  kind: 'date'
  date: Day
  entries: { doctor: CalendarDoctor; day: CalendarDay }[]
}
interface SelectedAppointment {
  kind: 'appointment'
  appointment: CalendarAppointment
  doctor: CalendarDoctor
  day: CalendarDay
  backTo?: SelectedDoctorDay | SelectedDateSummary
}
type PanelSelection = SelectedDoctorDay | SelectedDateSummary | SelectedAppointment

interface BookingDraft {
  date: Day
  doctorId?: string
  branchId?: string
  time?: string
}

type OnSelectDay = (selected: SelectedDoctorDay) => void
type OnSelectDate = (date: Day, entries: { doctor: CalendarDoctor; day: CalendarDay }[]) => void
type OnSelectAppointment = (appointment: CalendarAppointment, doctor: CalendarDoctor, day: CalendarDay) => void
type OnOpenCreate = (draft: BookingDraft) => void

export function CalendarPage() {
  const clinic = useClinic()
  const clinicId = clinic.id
  const seesAll = clinic.can('doctor:read-all')
  const canCreate = clinic.can('appointment:create')
  const cancelledToggleId = useId()
  // View/date/filters live in the URL so bookmarks work; panel/booking stay strictly in local state.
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

  const [panel, setPanel] = useState<PanelSelection | null>(null)
  const [createDraft, setCreateDraft] = useState<BookingDraft | null>(null)
  const [actionDialog, setActionDialog] = useState<{
    kind: 'approve' | 'reject' | 'reschedule' | 'cancel'
    target: AppointmentSummaryTarget
    detail: AppointmentDetail | null
  } | null>(null)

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
    queryKey: ['clinic', clinicId, 'calendar', view, date, doctorId, branchId, fetchCancelled, page],
    placeholderData: keepPreviousData,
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

  const openCreate: OnOpenCreate = (draft) => {
    if (!canCreate) return
    setCreateDraft(draft)
  }
  const openDoctorDay: OnSelectDay = (selected) => {
    setPanel(selected)
  }
  const openDateSummary: OnSelectDate = (selectedDate, entries) => {
    setPanel({ kind: 'date', date: selectedDate, entries })
  }
  const openAppointment: OnSelectAppointment = (appointment, doctor, day) => {
    setPanel((prev) => ({
      kind: 'appointment',
      appointment,
      doctor,
      day,
      backTo: prev && prev.kind !== 'appointment' ? prev : undefined,
    }))
  }

  return (
    <>
      <PageHeader title="Calendar" note="Zero-PII availability calendar with working hours, breaks, leave, and external busy overlays." art="calendar">
        <div className="flex flex-wrap items-center gap-2">
          <Tabs
            value={mode}
            onChange={(v) => show({ view: v })}
            label="Calendar view"
            layoutGroup="calendar-view"
            items={(Object.entries(VIEWS) as [Mode, string][]).map(([value, label]) => ({ value, label }))}
          />
          {canCreate && (
            <AddButton
              label="Add Appointment"
              onClick={() => openCreate({
                date,
                doctorId: doctorId || undefined,
                branchId: branchId || undefined,
              })}
            />
          )}
        </div>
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
          // A doctor stays if at least one day matches.
          const doctors = data.doctors.items.filter((d) => {
            if (syncFilter && !matchesSyncFilter(d.googleSync?.status, syncFilter, d.googleSync?.isStale)) return false
            if (eventType === 'EXTERNAL' && !d.days.some((day) => (day.externalBusyCount ?? day.externalBusy?.length ?? 0) > 0)) return false
            if (eventType === 'CONFLICTS' && !d.days.some((day) => (day.conflictCount ?? day.conflicts?.length ?? 0) > 0)) return false
            if (eventType === 'APPOINTMENTS' && !d.days.some((day) => day.appointmentCount > 0)) return false
            return mode === 'list' || !status || d.days.some((day) => day.status === status)
          })
          const views: ViewProps = {
            data,
            doctors,
            status: status as DayStatus | '',
            eventType,
            canCreate,
            branchFilter: branchId,
            onSelectDay: openDoctorDay,
            onSelectDate: openDateSummary,
            onSelectAppointment: openAppointment,
            onOpenCreate: openCreate,
          }
          return (
            <>
              <Panel title={titleOf(view, data)} className={cn('transition-opacity duration-200', calendar.isPlaceholderData && 'opacity-60')}>
                <Holidays data={data} />
                <ViewCrossfade viewKey={`${mode}-${view}-${data.from}`}>
                  {mode === 'list' ? (
                    <AppointmentList
                      data={data}
                      branchId={branchId}
                      booking={booking}
                      onSelectAppointment={openAppointment}
                    />
                  ) : doctors.length === 0 ? (
                    <Empty>{status || branchId || doctorId || eventType || syncFilter ? 'No doctor matches these filters.' : 'No doctors yet.'}</Empty>
                  ) : view === 'month' ? (
                    <MonthView {...views} />
                  ) : view === 'week' && doctors.length > 1 ? (
                    <WeekTable {...views} />
                  ) : (
                    <Timeline {...views} />
                  )}
                </ViewCrossfade>
                <Pager data={data.doctors} onPage={(p) => show({ page: String(p) })} />
              </Panel>
              {mode !== 'list' && <Legend includeCancelled={fetchCancelled} />}
            </>
          )
        }}
      </Loaded>

      <CalendarSidePanel
        selection={panel}
        holidays={calendar.data?.holidays ?? []}
        includeCancelled={fetchCancelled}
        canCreate={canCreate}
        onClose={() => setPanel(null)}
        onSelectAppointment={openAppointment}
        onBack={(backTo) => setPanel(backTo)}
        onOpenCreate={openCreate}
        onAction={(kind, detail) => setActionDialog({ kind, target: detail, detail })}
      />

      {canCreate && (
        <BookAppointmentDialog
          open={createDraft !== null}
          onClose={() => setCreateDraft(null)}
          initialDate={createDraft?.date}
          initialDoctorId={createDraft?.doctorId}
          initialBranchId={createDraft?.branchId}
          initialTime={createDraft?.time}
        />
      )}

      <ApproveAppointmentDialog
        open={actionDialog?.kind === 'approve'}
        appointment={actionDialog?.target ?? null}
        pendingReschedule={actionDialog?.detail?.rescheduleRequests.find((r) => r.status === 'PENDING') ?? null}
        onClose={() => setActionDialog(null)}
      />
      <RejectAppointmentDialog
        open={actionDialog?.kind === 'reject'}
        appointment={actionDialog?.target ?? null}
        onClose={() => setActionDialog(null)}
      />
      <RescheduleAppointmentDialog
        open={actionDialog?.kind === 'reschedule'}
        appointment={actionDialog?.target ?? null}
        onClose={() => setActionDialog(null)}
      />
      <CancelAppointmentDialog
        open={actionDialog?.kind === 'cancel'}
        appointment={actionDialog?.target ?? null}
        onClose={() => setActionDialog(null)}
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

/** Without patient details in the list row; clicking opens full details in the side panel on this page. */
function AppointmentList({
  data,
  branchId,
  booking,
  onSelectAppointment,
}: {
  data: Calendar
  branchId: string
  booking: CalendarAppointment['status'] | ''
  onSelectAppointment: OnSelectAppointment
}) {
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
            <button
              type="button"
              onClick={() => onSelectAppointment(a, doctor, day)}
              className={cn(cell, 'flex w-full cursor-pointer flex-wrap items-center gap-x-5 gap-y-1.5 px-5 py-3 text-left hover:bg-accent')}
            >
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

interface ViewProps {
  data: Calendar
  doctors: CalendarDoctor[]
  status: DayStatus | ''
  eventType: string
  canCreate: boolean
  branchFilter: string
  onSelectDay: OnSelectDay
  onSelectDate: OnSelectDate
  onSelectAppointment: OnSelectAppointment
  onOpenCreate: OnOpenCreate
}
const cell = 'outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset'
const faded = (status: DayStatus | '', day: CalendarDay) => status !== '' && day.status !== status && 'opacity-35'

function formatMinuteToTime(totalMinutes: number): string {
  const clamped = Math.min(Math.max(0, totalMinutes), 23 * 60 + 45)
  const h = Math.floor(clamped / 60)
  const m = clamped % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** One bar per row on a shared hour grid: clicking a booking opens details; clicking empty space opens create form prefilled. */
function Timeline({
  data,
  doctors,
  status,
  eventType,
  canCreate,
  branchFilter,
  onSelectDay,
  onSelectAppointment,
  onOpenCreate,
}: ViewProps) {
  const rows = doctors.flatMap((doctor) => doctor.days.map((day) => ({ doctor, day })))
  const single = data.from !== data.to
  const times = rows.flatMap(({ day }) => [...day.sessions, ...day.appointments, ...(day.externalBusy ?? [])])
  const showAppointments = !eventType || eventType === 'APPOINTMENTS' || eventType === 'CONFLICTS'
  const showExternal = !eventType || eventType === 'EXTERNAL' || eventType === 'CONFLICTS'
  const first = Math.floor(Math.min(...times.map((t) => minutesOf(t.start)), times.length ? Infinity : 540) / 60)
  const last = Math.ceil(Math.max(...times.map((t) => minutesOf(t.end)), times.length ? 0 : 1080) / 60)
  const share = (minutes: number) => ((Math.min(Math.max(minutes, first * 60), last * 60) - first * 60) / ((last - first) * 60)) * 100
  const place = (r: { start: Time; end: Time }) => ({ left: `${share(minutesOf(r.start))}%`, width: `${Math.max(1.5, share(minutesOf(r.end)) - share(minutesOf(r.start)))}%` })
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i)
  const grid = 'grid gap-x-4 gap-y-1 px-5 sm:grid-cols-[11rem_minmax(0,1fr)]'

  function handleEmptyTrackClick(e: MouseEvent<HTMLDivElement>, doctor: CalendarDoctor, day: CalendarDay) {
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = rect.width > 0 ? Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1) : 0
    const rawMinute = first * 60 + ratio * (last - first) * 60
    const snapped = Math.round(rawMinute / 15) * 15
    const matchingSession = day.sessions.find((s) => !s.holiday && minutesOf(s.start) <= snapped && snapped < minutesOf(s.end))
      ?? day.sessions.find((s) => !s.holiday)
    if (!canCreate) {
      onSelectDay({ kind: 'doctor-day', doctor, day })
      return
    }
    onOpenCreate({
      date: day.date,
      doctorId: doctor.id,
      branchId: branchFilter || matchingSession?.branch.id || undefined,
      time: formatMinuteToTime(snapped),
    })
  }

  return (
    <>
      <div aria-hidden className={cn(grid, 'pt-3')}>
        <div className="relative h-5 text-xs text-muted-foreground sm:col-start-2">
          {hours.map((h, i) => (
            <span
              key={h}
              style={{ left: `${(i / (hours.length - 1)) * 100}%` }}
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
            <li key={doctor.id + day.date} className={cn(grid, 'items-center py-3 transition-colors hover:bg-muted/40', faded(status, day))}>
              <button
                type="button"
                className={cn(cell, 'cursor-pointer rounded-md p-1 text-left hover:bg-accent')}
                onClick={() => onSelectDay({ kind: 'doctor-day', doctor, day })}
              >
                <span className={cn('block font-medium', day.date === data.today && single && 'text-primary underline underline-offset-4')}>{name}</span>
                <span className="block text-sm text-muted-foreground">
                  {day.status === 'WORKING' ? (
                    day.appointmentCount > 0 ? `${day.appointmentCount} booked` : (!single ? doctor.specialization : 'Open')
                  ) : describeDay(day)}
                </span>
              </button>
              <div
                role="presentation"
                className={cn('relative block h-11 overflow-hidden rounded-md bg-muted', canCreate && 'cursor-pointer')}
                onClick={(e) => handleEmptyTrackClick(e, doctor, day)}
              >
                {hours.slice(1, -1).map((h) => <span key={h} style={{ left: `${share(h * 60)}%` }} className="pointer-events-none absolute inset-y-0 border-l" />)}
                {day.sessions.map((s) => (
                  <span key={s.start} style={place(s)} className={cn('pointer-events-none absolute inset-y-0', s.holiday || day.status === 'INACTIVE' ? 'bg-secondary' : 'bg-ok', day.override && 'border-y-2 border-dashed border-primary')} />
                ))}
                {day.sessions.flatMap((s) => s.breaks).map((b) => <span key={b.start} style={place(b)} className="stripes pointer-events-none absolute inset-y-0" />)}
                {day.leaves.map((l) => <span key={l.start} style={place(l)} className="pointer-events-none absolute inset-y-0 bg-away" />)}
                {showExternal && (day.externalBusy ?? []).map((b) => (
                  <span key={b.id} style={place(b)} className="hatched pointer-events-none absolute inset-y-1 rounded-sm border border-dashed border-foreground/45 opacity-90" />
                ))}
                {showAppointments && day.appointments.map((a) => {
                  const hasConflict = (day.conflicts ?? []).some((c) => c.appointmentId === a.id && c.status === 'OPEN')
                  return (
                    <button
                      key={a.id}
                      type="button"
                      style={place(a)}
                      title={`${a.appointmentNumber} · ${formatTimes(a)} · ${APPOINTMENT_STATUS_LABELS[a.status]}`}
                      aria-label={`Appointment ${a.appointmentNumber}, ${formatTimes(a)}, ${APPOINTMENT_STATUS_LABELS[a.status]}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onSelectAppointment(a, doctor, day)
                      }}
                      className={cn(
                        cell,
                        'absolute inset-y-1.5 z-10 cursor-pointer rounded-sm border-r-2 border-card transition-transform hover:scale-y-105',
                        APPOINTMENT_TONES[a.status],
                        hasConflict && CONFLICT_RING,
                      )}
                    />
                  )
                })}
              </div>
            </li>
          )
        })}
      </ul>
    </>
  )
}

const shortTimes = (r: { start: Time; end: Time }) => `${formatTime(r.start)} – ${formatTime(r.end)}`.replaceAll(':00', '')

function WeekTable({ data, doctors, status, canCreate, branchFilter, onSelectDay, onSelectAppointment, onOpenCreate }: ViewProps) {
  const days = doctors[0].days.map((d) => d.date)
  return (
    <div role="region" aria-label="Week, one row per doctor" tabIndex={0} className={cn(cell, 'relative overflow-x-auto')}>
      <table className="w-full min-w-[56rem] table-fixed border-collapse text-sm">
        <thead>
          <tr className="border-b">
            <th scope="col" className="sticky left-0 z-10 w-36 bg-card px-3 py-2 text-left font-medium">Doctor</th>
            {days.map((d) => (
              <th key={d} scope="col" className={cn('px-2 py-2 text-left font-medium', d === data.today && 'text-primary underline underline-offset-4')}>
                {formatDay(d, { weekday: 'short', day: 'numeric' })}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {doctors.map((doctor) => (
            <tr key={doctor.id} className="border-b last:border-b-0">
              <th scope="row" className="sticky left-0 z-10 bg-card px-3 py-2 text-left font-medium break-words">{doctor.displayName}</th>
              {doctor.days.map((day) => {
                const defaultBranch = branchFilter || day.sessions.find((s) => !s.holiday)?.branch.id || undefined
                return (
                  <td key={day.date} className="h-px p-1 align-top">
                    <div
                      className={cn(
                        'grid h-full min-h-20 w-full content-start gap-1 rounded-md p-1.5 text-left',
                        DAY_TONES[day.status],
                        day.override && 'border-2 border-dashed border-primary',
                        faded(status, day),
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (day.appointmentCount === 0 && day.status === 'WORKING' && canCreate) {
                            onOpenCreate({
                              date: day.date,
                              doctorId: doctor.id,
                              branchId: defaultBranch,
                              time: day.sessions.find((s) => !s.holiday)?.start,
                            })
                          } else {
                            onSelectDay({ kind: 'doctor-day', doctor, day })
                          }
                        }}
                        className={cn(cell, 'grid w-full cursor-pointer content-start gap-0.5 rounded p-0.5 text-left hover:bg-black/5 dark:hover:bg-white/5')}
                      >
                        <span className="sr-only">{`${doctor.displayName}, ${formatDay(day.date)}: ${describeDay(day)}`}</span>
                        <span aria-hidden className="grid gap-0.5">
                          {day.status === 'WORKING' ? day.sessions.filter((s) => !s.holiday).map((s) => <span key={s.start} className="text-xs">{shortTimes(s)}</span>) : <span className="text-xs">{DAY_LABELS[day.status]}</span>}
                          {day.status === 'WORKING' && day.leaves.length > 0 && <span className="text-xs font-medium">Partly on leave</span>}
                          {day.appointmentCount > 0 && day.appointments.length === 0 && <span className="text-xs font-semibold">{day.appointmentCount} booked</span>}
                          {(day.externalBusyCount ?? 0) > 0 && <span className="text-xs text-muted-foreground">{day.externalBusyCount} Google busy</span>}
                          {(day.conflictCount ?? 0) > 0 && <span className="text-xs font-semibold text-destructive">{day.conflictCount} conflict{(day.conflictCount ?? 0) > 1 ? 's' : ''}</span>}
                        </span>
                      </button>
                      {day.appointments.slice(0, 3).map((a) => (
                        <button
                          key={a.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            onSelectAppointment(a, doctor, day)
                          }}
                          className={cn(
                            cell,
                            'flex w-full cursor-pointer items-center justify-between gap-1 rounded px-1.5 py-0.5 text-left text-[11px] font-medium transition-opacity hover:opacity-85',
                            a.status === 'CONFIRMED' ? 'bg-primary text-primary-foreground' : 'border bg-card text-foreground',
                          )}
                        >
                          <span className="truncate tabular-nums">{formatTime(a.start)}</span>
                          <span className="truncate font-mono text-[10px] opacity-85">{a.appointmentNumber.slice(-6)}</span>
                        </button>
                      ))}
                      {day.appointments.length > 3 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            onSelectDay({ kind: 'doctor-day', doctor, day })
                          }}
                          className={cn(cell, 'cursor-pointer rounded px-1 text-left text-[11px] font-semibold text-primary hover:underline')}
                        >
                          +{day.appointments.length - 3} more
                        </button>
                      )}
                    </div>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Clicking any month date cell keeps Month view open and displays that date's appointments & schedules in the side panel. */
function MonthView({ data, doctors, status, onSelectDay, onSelectDate }: ViewProps) {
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
                type="button"
                onClick={() => {
                  if (only) {
                    onSelectDay({ kind: 'doctor-day', doctor: only, day: all[0] })
                  } else {
                    onSelectDate(date, doctors.map((doctor) => ({ doctor, day: doctor.days[i] })))
                  }
                }}
                className={cn(
                  cell,
                  'grid h-full min-h-14 w-full cursor-pointer content-start gap-0.5 rounded-md p-1.5 text-left text-sm transition-shadow hover:ring-2 hover:ring-primary/35 sm:min-h-24',
                  tone,
                  matches === 0 && 'opacity-35',
                  only && all[0].override && 'border-2 border-dashed border-primary',
                )}
              >
                <span className="sr-only">{`${formatDay(date)}: ${words}`}</span>
                <span aria-hidden className={cn('font-semibold tabular-nums', date === data.today && 'justify-self-start rounded bg-primary px-1.5 text-primary-foreground')}>{Number(date.slice(8))}</span>
                <span aria-hidden className="grid gap-0.5 max-sm:hidden">
                  {only ? (all[0].status === 'WORKING' ? all[0].sessions.filter((s) => !s.holiday).map((s) => <span key={s.start}>{shortTimes(s)}</span>) : DAY_LABELS[all[0].status])
                    : <><span>{working} working</span>{away > 0 && <span>{away} on leave</span>}</>}
                  {booked > 0 && <span className="font-semibold text-primary">{booked} booked</span>}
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

function CalendarSidePanel({
  selection,
  holidays,
  includeCancelled,
  canCreate,
  onClose,
  onSelectAppointment,
  onBack,
  onOpenCreate,
  onAction,
}: {
  selection: PanelSelection | null
  holidays: Calendar['holidays']
  includeCancelled: boolean
  canCreate: boolean
  onClose: () => void
  onSelectAppointment: OnSelectAppointment
  onBack: (target: SelectedDoctorDay | SelectedDateSummary) => void
  onOpenCreate: OnOpenCreate
  onAction: (kind: 'approve' | 'reject' | 'reschedule' | 'cancel', detail: AppointmentDetail) => void
}) {
  const title = !selection
    ? ''
    : selection.kind === 'appointment'
      ? `Booking ${selection.appointment.appointmentNumber}`
      : selection.kind === 'date'
        ? formatDay(selection.date, { weekday: 'long', day: 'numeric', month: 'long' })
        : selection.doctor.displayName

  const description = !selection
    ? undefined
    : selection.kind === 'appointment'
      ? `${selection.doctor.displayName} · ${formatDay(selection.day.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}`
      : selection.kind === 'date'
        ? `Schedules and appointments for ${formatDay(selection.date, { year: 'numeric' })}`
        : formatDay(selection.day.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })

  return (
    <SidePanel open={selection !== null} onClose={onClose} title={title} description={description} wide>
      {selection?.kind === 'doctor-day' && (
        <DoctorDayDetails
          doctor={selection.doctor}
          day={selection.day}
          holidays={holidays.filter((h) => h.date === selection.day.date)}
          includeCancelled={includeCancelled}
          canCreate={canCreate}
          onSelectAppointment={onSelectAppointment}
          onOpenCreate={onOpenCreate}
        />
      )}
      {selection?.kind === 'date' && (
        <DateSummaryDetails
          date={selection.date}
          entries={selection.entries}
          holidays={holidays.filter((h) => h.date === selection.date)}
          includeCancelled={includeCancelled}
          canCreate={canCreate}
          onSelectAppointment={onSelectAppointment}
          onOpenCreate={onOpenCreate}
        />
      )}
      {selection?.kind === 'appointment' && (
        <AppointmentSideDetails
          appointment={selection.appointment}
          doctor={selection.doctor}
          day={selection.day}
          backTo={selection.backTo}
          onBack={onBack}
          onAction={onAction}
        />
      )}
    </SidePanel>
  )
}

function DoctorDayDetails({
  doctor,
  day,
  holidays,
  includeCancelled,
  canCreate,
  onSelectAppointment,
  onOpenCreate,
}: {
  doctor: CalendarDoctor
  day: CalendarDay
  holidays: Calendar['holidays']
  includeCancelled: boolean
  canCreate: boolean
  onSelectAppointment: OnSelectAppointment
  onOpenCreate: OnOpenCreate
}) {
  const clinic = useClinic()
  const full = useQuery({
    queryKey: ['clinic', clinic.id, 'calendar', 'details', doctor.id, day.date, includeCancelled],
    enabled: day.appointmentCount > 0 && day.appointments.length === 0,
    queryFn: () => api<Calendar>(
      `/calendar/day${query({ date: day.date, doctorId: doctor.id, includeCancelled: includeCancelled ? 'true' : undefined })}`,
      { clinicId: clinic.id },
    ),
  })
  const appointments = full.data?.doctors.items[0]?.days[0].appointments ?? day.appointments
  const firstBranchId = day.sessions.find((s) => !s.holiday)?.branch.id
  const list = (title: string, items: string[]) => items.length > 0 && (
    <section><h3 className="text-sm font-semibold">{title}</h3><ul className="mt-1 grid gap-1 text-sm text-muted-foreground">{items.map((text) => <li key={text}>{text}</li>)}</ul></section>
  )
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Chip tone={DAY_TONES[day.status]}>{DAY_LABELS[day.status]}</Chip>
        {canCreate && (
          <AddButton
            label="Add Appointment"
            onClick={() => onOpenCreate({ date: day.date, doctorId: doctor.id, branchId: firstBranchId })}
          />
        )}
      </div>
      {day.override && <p className="text-sm">Hours were changed for this day{day.override.note ? `: ${day.override.note}` : '.'}</p>}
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
          <h3 className="mb-1.5 text-sm font-semibold">External busy (Google Calendar)</h3>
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
          <h3 className="mb-1.5 text-sm font-semibold text-destructive">Open calendar conflicts</h3>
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
      <section>
        <h3 className="mb-2 text-sm font-semibold">Appointments</h3>
        {full.isError ? (
          <p role="alert" className="text-sm text-destructive">{full.error.message}</p>
        ) : full.isLoading ? (
          <div className="grid gap-2" role="status" aria-label="Loading appointments"><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
        ) : appointments.length === 0 ? (
          <Empty>No appointments booked for this day.</Empty>
        ) : (
          <ul className="divide-y rounded-lg border">
            {appointments.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => onSelectAppointment(a, doctor, day)}
                  className={cn(cell, 'flex w-full cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent')}
                >
                  <span className="grid gap-0.5">
                    <span className="font-medium tabular-nums">{formatTimes(a)}</span>
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">{a.appointmentNumber}</span>
                  </span>
                  <StatusBadge tone={APPOINTMENT_STATUS_TONES[a.status]}>
                    {APPOINTMENT_STATUS_LABELS[a.status]}
                  </StatusBadge>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function DateSummaryDetails({
  date,
  entries,
  holidays,
  includeCancelled,
  canCreate,
  onSelectAppointment,
  onOpenCreate,
}: {
  date: Day
  entries: { doctor: CalendarDoctor; day: CalendarDay }[]
  holidays: Calendar['holidays']
  includeCancelled: boolean
  canCreate: boolean
  onSelectAppointment: OnSelectAppointment
  onOpenCreate: OnOpenCreate
}) {
  const clinic = useClinic()
  const dayData = useQuery({
    queryKey: ['clinic', clinic.id, 'calendar', 'date-summary', date, includeCancelled],
    queryFn: () => api<Calendar>(
      `/calendar/day${query({ date, includeCancelled: includeCancelled ? 'true' : undefined, pageSize: 50 })}`,
      { clinicId: clinic.id },
    ),
  })
  const loadedDoctors = dayData.data?.doctors.items ?? []
  const appointmentRows = loadedDoctors
    .flatMap((doctor) => (doctor.days[0]?.appointments ?? []).map((appointment) => ({ doctor, day: doctor.days[0], appointment })))
    .sort((a, b) => a.appointment.start.localeCompare(b.appointment.start))

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {entries.filter((e) => e.day.status === 'WORKING').length} working · {entries.reduce((s, e) => s + e.day.appointmentCount, 0)} booked
        </p>
        {canCreate && (
          <AddButton
            label="Add Appointment"
            onClick={() => onOpenCreate({ date })}
          />
        )}
      </div>

      {holidays.length > 0 && (
        <section>
          <h3 className="mb-1 text-sm font-semibold">Holidays</h3>
          <ul className="grid gap-1 text-sm text-muted-foreground">
            {holidays.map((h) => <li key={h.id}>{h.name}{h.branch ? ` (${h.branch.name})` : ''}</li>)}
          </ul>
        </section>
      )}

      <section>
        <h3 className="mb-2 text-sm font-semibold">Appointments on {formatDay(date, { day: 'numeric', month: 'short' })}</h3>
        {dayData.isError ? (
          <p role="alert" className="text-sm text-destructive">{dayData.error.message}</p>
        ) : dayData.isLoading ? (
          <div className="grid gap-2" role="status" aria-label="Loading appointments"><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
        ) : appointmentRows.length === 0 ? (
          <Empty>No appointments booked on this date.</Empty>
        ) : (
          <ul className="divide-y rounded-lg border">
            {appointmentRows.map(({ doctor, day, appointment: a }) => (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => onSelectAppointment(a, doctor, day)}
                  className={cn(cell, 'flex w-full cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent')}
                >
                  <span className="grid gap-0.5">
                    <span className="font-medium tabular-nums">{formatTimes(a)} · {doctor.displayName}</span>
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">{a.appointmentNumber}</span>
                  </span>
                  <StatusBadge tone={APPOINTMENT_STATUS_TONES[a.status]}>
                    {APPOINTMENT_STATUS_LABELS[a.status]}
                  </StatusBadge>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="mb-2 text-sm font-semibold">Doctor availability</h3>
        <ul className="divide-y rounded-lg border">
          {entries.map(({ doctor, day }) => (
            <li key={doctor.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="font-medium">{doctor.displayName}</span>
              <span className="flex items-center gap-2">
                <Chip tone={DAY_TONES[day.status]}>{DAY_LABELS[day.status]}</Chip>
                {canCreate && day.status === 'WORKING' && (
                  <AddButton
                    size="icon-sm"
                    variant="outline"
                    label={`Add Appointment with ${doctor.displayName}`}
                    onClick={() => onOpenCreate({
                      date,
                      doctorId: doctor.id,
                      branchId: day.sessions.find((s) => !s.holiday)?.branch.id,
                      time: day.sessions.find((s) => !s.holiday)?.start,
                    })}
                  />
                )}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

function AppointmentSideDetails({
  appointment,
  doctor,
  day,
  backTo,
  onBack,
  onAction,
}: {
  appointment: CalendarAppointment
  doctor: CalendarDoctor
  day: CalendarDay
  backTo?: SelectedDoctorDay | SelectedDateSummary
  onBack: (target: SelectedDoctorDay | SelectedDateSummary) => void
  onAction: (kind: 'approve' | 'reject' | 'reschedule' | 'cancel', detail: AppointmentDetail) => void
}) {
  const clinic = useClinic()
  const canReadDetails = clinic.can('appointment:read')
  const detailQuery = useQuery({
    queryKey: ['clinic', clinic.id, 'appointments', 'detail', appointment.id],
    enabled: canReadDetails,
    queryFn: () => api<AppointmentDetail>(`/appointments/${appointment.id}`, { clinicId: clinic.id }),
  })

  const d = detailQuery.data
  const actions = d
    ? getAllowedAppointmentActions(d, {
        roles: clinic.roles,
        approvesAppointments: clinic.can('appointment:approve'),
        canApprove: d.canApprove,
      })
    : []
  const canApprove = actions.includes('approve') || actions.includes('approveReschedule')
  const canReject = actions.includes('reject')
  const canReschedule = actions.includes('reschedule')
  const canCancel = actions.includes('cancel')

  return (
    <div className="grid gap-5">
      {backTo && (
        <Button type="button" variant="ghost" size="sm" className="-ml-2 w-fit gap-1.5 text-muted-foreground" onClick={() => onBack(backTo)}>
          <ArrowLeft aria-hidden className="size-4" />
          Back to {backTo.kind === 'date' ? formatDay(backTo.date, { day: 'numeric', month: 'short' }) : backTo.doctor.displayName}
        </Button>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-sm font-semibold text-foreground">{d?.appointmentNumber ?? appointment.appointmentNumber}</span>
        <StatusBadge tone={APPOINTMENT_STATUS_TONES[d?.status ?? appointment.status]}>
          {APPOINTMENT_STATUS_LABELS[d?.status ?? appointment.status]}
        </StatusBadge>
      </div>

      {detailQuery.isLoading ? (
        <div className="grid gap-2" role="status" aria-label="Loading booking details">
          <Skeleton className="h-16 rounded-lg" />
          <Skeleton className="h-24 rounded-lg" />
        </div>
      ) : detailQuery.isError ? (
        <div role="alert" className="rounded-lg border border-destructive bg-alert/30 p-3 text-sm text-alert-foreground">
          {detailQuery.error.message}
        </div>
      ) : d ? (
        <>
          <section className="grid gap-2 rounded-xl border bg-muted/25 p-4">
            <h3 className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
              <UserRound aria-hidden className="size-3.5" /> Patient
            </h3>
            <p className="font-heading text-base font-bold text-foreground">{d.patient.fullName}</p>
            <div className="grid gap-1 text-sm text-muted-foreground">
              <span className="flex items-center gap-2 tabular-nums">
                <Phone aria-hidden className="size-3.5" />
                {d.patient.phone ?? 'No phone recorded'}
              </span>
              {d.patient.email && (
                <span className="flex items-center gap-2 break-all">
                  <Mail aria-hidden className="size-3.5" />
                  {d.patient.email}
                </span>
              )}
            </div>
          </section>

          <dl className="grid gap-3 rounded-xl border p-4 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">Doctor</dt>
              <dd className="mt-0.5 font-medium">{d.doctor.displayName}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Branch</dt>
              <dd className="mt-0.5 font-medium">{d.branch.name}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Date & time</dt>
              <dd className="mt-0.5 flex items-center gap-1.5 font-medium tabular-nums">
                <CalendarClock aria-hidden className="size-3.5 text-muted-foreground" />
                {formatDateTime(d.startsAt, clinic.timezone)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Appointment type</dt>
              <dd className="mt-0.5 font-medium">{d.appointmentType || 'Standard consultation'}</dd>
            </div>
            {d.notes && (
              <div className="sm:col-span-2">
                <dt className="text-xs text-muted-foreground">Notes</dt>
                <dd className="mt-0.5 whitespace-pre-wrap text-foreground">{d.notes}</dd>
              </div>
            )}
          </dl>

          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link to={`/c/${clinic.id}/appointments/${d.id}`}>
                <ExternalLink aria-hidden className="size-3.5" />
                View Details
              </Link>
            </Button>
            {canApprove && (
              <Button size="sm" onClick={() => onAction('approve', d)}>Approve</Button>
            )}
            {canReject && (
              <Button variant="outline" size="sm" onClick={() => onAction('reject', d)}>Reject</Button>
            )}
            {canReschedule && (
              <Button variant="outline" size="sm" onClick={() => onAction('reschedule', d)}>Reschedule</Button>
            )}
            {canCancel && (
              <Button variant="destructive" size="sm" onClick={() => onAction('cancel', d)}>Cancel</Button>
            )}
          </div>
        </>
      ) : (
        <dl className="grid gap-3 rounded-xl border p-4 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-muted-foreground">Doctor</dt><dd className="font-medium">{doctor.displayName}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Date & time</dt><dd className="font-medium tabular-nums">{formatDay(day.date)} · {formatTimes(appointment)}</dd></div>
        </dl>
      )}
    </div>
  )
}

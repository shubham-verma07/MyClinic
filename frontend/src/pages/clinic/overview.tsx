import { useQuery } from '@tanstack/react-query'
import {
  CalendarDays, CalendarPlus, Check, ChevronRight, Clock3, MessageSquareText, Plane, UserPlus, Users,
} from 'lucide-react'
import { AnimatePresence, useReducedMotion } from 'motion/react'
import * as m from 'motion/react-m'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { AuditList, Chip, EmptyState, Figures, Loaded, Panel, Section, Welcome, type Figure } from '@/components/common'
import { DayTimeline, TimelineLegend } from '@/components/day-timeline'
import { DoctorPhoto } from '@/components/doctor-photo'
import { ConflictsPanel, conflictsQuery, describeLeave, LeaveDialog } from '@/components/leave'
import { NoticeList } from '@/components/notices'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/lib/api'
import { appointmentSummaryQuery } from '@/lib/appointments'
import { clinicDashboardQuery, useClinicNotices, type ClinicDashboard } from '@/lib/dashboard'
import { listItem, pillHover, slideFromBottom } from '@/lib/motion'
import { addDays, describeMoment, doctorNamesQuery, formatDay, minutesOf, momentAt, useClock, useRights, type Moment } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import type { AuditEntry, Calendar, CalendarAppointment, CalendarDoctor, ClinicAnalytics, Leave, Page, Patient } from '@/lib/types'

const LEAVE_DAYS = 30

export function ClinicOverview() {
  const clinic = useClinic()
  const base = `/c/${clinic.id}`
  const now = useClock(clinic.timezone)
  const seesAll = clinic.can('doctor:read-all')
  const manages = clinic.can('staff:manage')
  const canReadAppointments = clinic.can('appointment:read')
  const canApproveAppointments = clinic.can('appointment:approve')
  const dashboard = useQuery(clinicDashboardQuery(clinic.id))
  const appointmentSummary = useQuery({
    ...appointmentSummaryQuery(clinic.id),
    enabled: canReadAppointments,
    refetchInterval: 60_000,
  })
  const analytics = useQuery({
    queryKey: ['clinic', clinic.id, 'analytics'],
    enabled: canReadAppointments,
    refetchInterval: 120_000,
    queryFn: () => api<ClinicAnalytics>('/clinic/analytics', { clinicId: clinic.id }),
  })
  const calendar = useQuery({
    queryKey: ['clinic', clinic.id, 'calendar', 'today', now.today],
    refetchInterval: 60_000,
    queryFn: () => api<Calendar>(`/calendar/day?date=${now.today}&pageSize=50`, { clinicId: clinic.id }),
  })
  const doctors = useQuery({ ...doctorNamesQuery(clinic.id), enabled: seesAll })
  const conflicts = useQuery({ ...conflictsQuery(clinic.id), enabled: seesAll })
  const patients = useQuery({
    queryKey: ['clinic', clinic.id, 'patients', 'count'],
    enabled: clinic.can('patient:read'),
    // Only `total` is wanted. A page beyond the end names no patient, so nothing is written to access logs
    queryFn: () => api<Page<Patient>>('/clinic/patients?pageSize=1&page=10000', { clinicId: clinic.id }),
  })
  const notices = useClinicNotices()
  const items = notices.items.filter((n) => n.id !== 'moves')
  const here = { ...notices, items, total: items.length }
  const conflictIds = new Set((conflicts.data?.items ?? []).map((c) => c.appointmentId))
  const photo = (d: CalendarDoctor, className: string) => (
    <DoctorPhoto clinicId={clinic.id} className={className} doctor={{ ...d, photoUpdatedAt: doctors.data?.items.find((x) => x.id === d.id)?.photoUpdatedAt ?? null }} />
  )
  const isNew = dashboard.data && manages && (dashboard.data.activeBranches === 0 || dashboard.data.doctors === 0 || !dashboard.data.profileComplete)

  const booked = calendar.data && calendar.data.doctors.total <= calendar.data.doctors.items.length
    ? calendar.data.doctors.items.flatMap((d) => d.days[0].appointments)
    : undefined
  const pendingApprovalCount = appointmentSummary.data
    ? (appointmentSummary.data.approvablePendingApproval ?? appointmentSummary.data.pendingApproval)
    : 0
  const figures: Figure[] = [
    ...(appointmentSummary.data ? [
      { label: 'Appointments today', value: appointmentSummary.data.today, note: booked ? describeStatuses(booked) : undefined, to: `${base}/appointments` },
      ...(canApproveAppointments || pendingApprovalCount > 0 ? [{
        label: 'Pending approvals',
        value: pendingApprovalCount,
        to: canApproveAppointments ? `${base}/approvals` : `${base}/appointments?status=PENDING_APPROVAL`,
      }] : []),
    ] : booked ? [
      { label: 'Appointments today', value: booked.length, note: describeStatuses(booked), to: `${base}/calendar?view=day` },
      { label: 'Still to come today', value: booked.filter((a) => !['NO_SHOW', 'COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED'].includes(a.status) && minutesOf(a.start) >= now.minute).length },
    ] : []),
    ...(patients.data ? [{ label: 'Patients', value: patients.data.total, to: `${base}/patients` }] : []),
    ...(dashboard.data && seesAll ? [{ label: 'Doctors', value: dashboard.data.doctors, to: `${base}/doctors` }] : []),
    ...(dashboard.data ? [{ label: 'Open branches', value: dashboard.data.activeBranches, to: `${base}/branches` }] : []),
  ]

  return (
    <>
      <Welcome
        title="Today"
        note={formatDay(now.today, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
        figures={figures.length > 0 && <Figures items={figures} />}
      >
        <QuickActions base={base} />
      </Welcome>

      {dashboard.isError && <Loaded query={dashboard}>{() => null}</Loaded>}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
        {canReadAppointments && pendingApprovalCount > 0 && (
          <m.div
            {...slideFromBottom}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-waiting/30 bg-pending/70 px-5 py-3.5 text-pending-foreground"
          >
            <div className="flex items-center gap-3">
              <Clock3 aria-hidden className="size-5 shrink-0" />
              <p className="text-sm font-medium">
                {pendingApprovalCount === 1
                  ? '1 appointment is waiting for approval.'
                  : `${pendingApprovalCount} appointments are waiting for approval.`}
              </p>
            </div>
            <Button asChild size="sm" variant="navy">
              <Link to={canApproveAppointments ? `${base}/approvals` : `${base}/appointments?status=PENDING_APPROVAL`}>
                {canApproveAppointments ? 'Review approvals' : 'View pending'}
                <ChevronRight aria-hidden />
              </Link>
            </Button>
          </m.div>
        )}

        {isNew && <Setup dashboard={dashboard.data} base={base} />}

        {!(isNew && dashboard.data.doctors === 0) && (
          <>
            <Panel>
              <Loaded query={calendar} skeleton={<TimelineSkeleton />}>
                {(data) => {
                  const list = data.doctors.items
                  const working = list.filter((d) => d.days[0].status === 'WORKING')
                  const closed = data.holidays.find((h) => !h.branch)
                  if (working.length === 0 && list.every((d) => d.days[0].appointments.length === 0)) {
                    return (
                      <EmptyState
                        art="dayOff"
                        title={closed ? `Closed for ${closed.name}` : list.length === 0 ? 'No doctors yet' : seesAll ? 'No doctor works today' : 'You do not work today'}
                        action={<Button asChild variant="outline"><Link to={`${base}/calendar`}>See the week</Link></Button>}
                      />
                    )
                  }
                  return (
                    <>
                      <DaySummary doctors={list} seesAll={seesAll} holidays={data.holidays.map((h) => h.name + (h.branch ? `, only ${h.branch.name}` : ''))} />
                      <DayTimeline doctors={list} now={now.minute} conflicts={conflictIds} hrefOf={(d) => `${base}/doctors/${d.id}`} avatar={(d) => photo(d, 'size-9 rounded-full text-xs max-md:size-7')} />
                      <TimelineLegend />
                      {data.doctors.total > list.length && (
                        <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
                          Showing the first {list.length} of {data.doctors.total} doctors.{' '}
                          <Link className="font-semibold text-primary underline underline-offset-4" to={`${base}/calendar?view=day`}>
                            See all in the calendar
                          </Link>
                        </p>
                      )}
                    </>
                  )
                }}
              </Loaded>
            </Panel>

            <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
              <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
                <ConflictsPanel limit={6} />
                {canReadAppointments && analytics.data && analytics.data.appointments.total > 0 && (
                  <AppointmentDistributionPanel data={analytics.data} base={base} />
                )}
                {(manages || seesAll) && (here.total > 0 || notices.total === 0) && (
                  <NoticeList title="Waiting for you" notices={here} nothing="Requests and appointments that need moving will show up here." />
                )}
                {clinic.can('audit:read') && <RecentActivity base={base} />}
              </div>

              <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
                {seesAll && calendar.data && calendar.data.doctors.items.length > 0 && (
                  <AvailableNow doctors={calendar.data.doctors.items} minute={now.minute} photo={(d) => photo(d, 'size-9 rounded-full text-xs')} />
                )}
                <UpcomingLeave today={now.today} showDoctor={seesAll} base={base} />
              </div>
            </div>
          </>
        )}
      </div>
    </>
  )
}

function AppointmentDistributionPanel({ data, base }: { data: ClinicAnalytics; base: string }) {
  const prefersReduced = useReducedMotion()
  const rows = [
    { name: 'Confirmed', value: data.appointments.confirmed, fill: 'var(--primary)' },
    { name: 'Pending', value: data.appointments.pendingApproval, fill: 'var(--waiting)' },
    { name: 'Completed', value: data.appointments.completed, fill: 'var(--navy)' },
    { name: 'Cancelled', value: data.appointments.cancelled, fill: 'var(--away)' },
    { name: 'No-show', value: data.appointments.noShow, fill: 'var(--destructive)' },
  ].filter((r) => r.value > 0)

  if (rows.length === 0) return null

  return (
    <Panel
      title="Appointment outcomes"
      description={`${data.appointments.total.toLocaleString('en-IN')} total recorded appointments`}
      action={<Link to={`${base}/analytics`} className="text-xs font-semibold text-primary underline-offset-4 hover:underline">Open analytics</Link>}
    >
      <div className="h-52 px-4 pt-4 pb-2" role="img" aria-label={`Appointment status breakdown across ${data.appointments.total} appointments`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 4, right: 12, left: -16, bottom: 0 }}>
            <XAxis dataKey="name" tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }} axisLine={false} tickLine={false} />
            <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }} axisLine={false} tickLine={false} />
            <Tooltip
              cursor={{ fill: 'var(--muted)', opacity: 0.6 }}
              contentStyle={{
                background: 'var(--popover)',
                border: '1px solid var(--border)',
                borderRadius: '0.625rem',
                color: 'var(--popover-foreground)',
                fontSize: '0.8125rem',
              }}
            />
            <Bar dataKey="value" radius={[6, 6, 0, 0]} maxBarSize={44} isAnimationActive={!prefersReduced} animationBegin={0} animationDuration={450} animationEasing="ease-out">
              {rows.map((entry) => <Cell key={entry.name} fill={entry.fill} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Panel>
  )
}

function describeStatuses(appointments: CalendarAppointment[]): string | undefined {
  const words: Record<CalendarAppointment['status'], string> = {
    PENDING_APPROVAL: 'pending',
    CONFIRMED: 'confirmed',
    RESCHEDULE_REQUESTED: 'reschedule requested',
    COMPLETED: 'completed',
    NO_SHOW: 'no-show',
    CANCELLED: 'cancelled',
    REJECTED: 'rejected',
    EXPIRED: 'expired',
  }
  return Object.entries(words)
    .map(([status, word]) => [appointments.filter((a) => a.status === status).length, word] as const)
    .filter(([n]) => n > 0)
    .map(([n, word]) => `${n} ${word}`)
    .join(', ') || undefined
}

function RecentActivity({ base }: { base: string }) {
  const clinic = useClinic()
  const activity = useQuery({
    queryKey: ['audit', clinic.id, 'recent'],
    queryFn: () => api<Page<AuditEntry>>('/clinic/audit-logs?pageSize=6', { clinicId: clinic.id }),
  })
  return (
    <Section title="Recent activity" action={<Link to={`${base}/activity`} className="text-xs font-semibold text-primary underline underline-offset-4">View all activity</Link>}>
      <div className="mt-2 overflow-hidden rounded-xl border border-border bg-card shadow-[var(--shadow-card)]">
        <Loaded query={activity}>{(data) => <AuditList entries={data.items} timeZone={clinic.timezone} />}</Loaded>
      </div>
    </Section>
  )
}

const TimelineSkeleton = () => (
  <div className="grid gap-4 p-5" aria-busy="true" aria-label="Loading">
    {[0, 1, 2].map((i) => (
      <div key={i} className="grid gap-4 md:grid-cols-[15rem_1fr]">
        <Skeleton className="h-10 rounded-lg" />
        <Skeleton className="h-12 rounded-lg" />
      </div>
    ))}
  </div>
)

function QuickActions({ base }: { base: string }) {
  const clinic = useClinic()
  const right = useRights().leave
  const [adding, setAdding] = useState(false)
  const own = !clinic.can('doctor:read-all')
  const ghostLight = 'border-white/20 bg-white/10 text-white hover:border-white/35 hover:bg-white/18 hover:text-white dark:border-white/15 dark:bg-white/8'
  return (
    <>
      <m.div {...pillHover}>
        <Button asChild variant="outline" size="sm" className={ghostLight}>
          <Link to={`${base}/calendar`}><CalendarDays />Calendar</Link>
        </Button>
      </m.div>
      {clinic.can('patient:read') && (
        <m.div {...pillHover}>
          <Button asChild variant="outline" size="sm" className={ghostLight}>
            <Link to={`${base}/patients`}><Users />Patients</Link>
          </Button>
        </m.div>
      )}
      {clinic.can('patient:manage') && (
        <m.div {...pillHover}>
          <Button asChild variant="outline" size="sm" className={ghostLight}>
            <Link to={`${base}/inbox`}><MessageSquareText />Inbox</Link>
          </Button>
        </m.div>
      )}
      {clinic.can('holiday:manage') && (
        <m.div {...pillHover}>
          <Button asChild variant="outline" size="sm" className={ghostLight}>
            <Link to={`${base}/holidays?add`}><CalendarPlus />Add holiday</Link>
          </Button>
        </m.div>
      )}
      {clinic.can('staff:manage') && (
        <m.div {...pillHover}>
          <Button asChild variant="outline" size="sm" className={ghostLight}>
            <Link to={`${base}/staff?add`}><UserPlus />Invite staff</Link>
          </Button>
        </m.div>
      )}
      {right !== 'NONE' && (own ? (
        <m.div {...pillHover}>
          <Button asChild size="sm" className="bg-white text-navy hover:bg-sage">
            <Link to={`${base}/me`}><Plane />{right === 'APPROVAL' ? 'Request leave' : 'Add leave'}</Link>
          </Button>
        </m.div>
      ) : (
        <m.div {...pillHover}>
          <Button size="sm" className="bg-white text-navy hover:bg-sage" onClick={() => setAdding(true)}>
            <Plane />Add leave
          </Button>
        </m.div>
      ))}
      <LeaveDialog open={adding} asks={right === 'APPROVAL'} onClose={() => setAdding(false)} />
    </>
  )
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

function DaySummary({ doctors, seesAll, holidays }: { doctors: CalendarDoctor[]; seesAll: boolean; holidays: string[] }) {
  const days = doctors.map((d) => d.days[0])
  const appointments = days.reduce((sum, d) => sum + d.appointmentCount, 0)
  const working = days.filter((d) => d.status === 'WORKING').length
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-b border-border px-5 py-3.5">
      <h2 className="font-heading text-base font-bold text-foreground">
        {seesAll ? `${working} of ${plural(days.length, 'doctor', 'doctors')} work today` : 'Your day'}
      </h2>
      <p className="text-xs font-medium text-muted-foreground tabular-nums">
        {[appointments === 0 ? 'No appointments' : plural(appointments, 'appointment', 'appointments'), ...holidays].join(' · ')}
      </p>
    </div>
  )
}

const RANK: Record<Moment['kind'], number> = { FREE: 0, BOOKED: 1, BREAK: 2, OFF: 3, LEAVE: 4, HOLIDAY: 5, INACTIVE: 6 }
const DOTS: Record<Moment['kind'], string> = { FREE: 'bg-primary', BOOKED: 'bg-highlight', BREAK: 'bg-highlight', OFF: 'bg-away', LEAVE: 'bg-away', HOLIDAY: 'bg-away', INACTIVE: 'bg-away' }

function AvailableNow({ doctors, minute, photo }: { doctors: CalendarDoctor[]; minute: number; photo: (d: CalendarDoctor) => ReactNode }) {
  const rows = doctors.map((doctor) => ({ doctor, moment: momentAt(doctor.days[0], minute) })).sort((a, b) => RANK[a.moment.kind] - RANK[b.moment.kind])
  const free = rows.filter((r) => r.moment.kind === 'FREE').length
  return (
    <Section title="Available now" action={<span className="text-xs font-medium text-muted-foreground tabular-nums">{free === 0 ? 'Nobody' : `${free} of ${doctors.length}`}</span>}>
      <ul className="divide-y divide-border/70">
        {rows.slice(0, 8).map(({ doctor, moment }) => (
          <m.li key={doctor.id} {...listItem} className="flex items-center gap-3 py-2.5">
            <span className="relative shrink-0">
              {photo(doctor)}
              <span aria-hidden className={`absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-background ${DOTS[moment.kind]}`} />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold text-foreground">{doctor.displayName}</span>
              <span className="block text-xs text-muted-foreground">{describeMoment(moment)}</span>
            </span>
          </m.li>
        ))}
      </ul>
    </Section>
  )
}

function UpcomingLeave({ today, showDoctor, base }: { today: string; showDoctor: boolean; base: string }) {
  const clinic = useClinic()
  const leaves = useQuery({
    queryKey: ['clinic', clinic.id, 'leaves', 'upcoming', today],
    queryFn: () => api<Page<Leave>>(`/leaves?status=APPROVED&from=${today}&to=${addDays(today, LEAVE_DAYS)}&pageSize=100`, { clinicId: clinic.id }),
  })
  return (
    <Section title="Upcoming leave" action={<Link to={`${base}/leave`} className="text-xs font-semibold text-primary underline underline-offset-4">All leave</Link>}>
      <Loaded query={leaves}>
        {({ items }) => items.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">None in the next {LEAVE_DAYS} days.</p>
        ) : (
          <ul className="divide-y divide-border/70">
            <AnimatePresence initial={false}>
              {items.toReversed().slice(0, 5).map((l) => (
                <m.li key={l.id} {...listItem} className="flex items-start gap-3 py-2.5">
                  <span aria-hidden className="hatched mt-0.5 h-9 w-1.5 shrink-0 rounded-full" />
                  <span className="min-w-0 text-sm">
                    {showDoctor && <span className="block font-semibold text-foreground">{l.doctor.displayName}</span>}
                    <span className={showDoctor ? 'block text-xs text-muted-foreground' : 'text-foreground'}>{describeLeave(l)}</span>
                  </span>
                  {l.startDate <= today && <span className="ml-auto"><Chip tone="bg-secondary text-secondary-foreground">Today</Chip></span>}
                </m.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
      </Loaded>
    </Section>
  )
}

function Setup({ dashboard: d, base }: { dashboard: ClinicDashboard; base: string }) {
  const steps = [
    { done: d.profileComplete, text: 'Add the clinic’s phone number and address', to: `${base}/profile`, action: 'Open profile' },
    { done: d.activeBranches > 0, text: 'Add the first branch', to: `${base}/branches`, action: 'Open branches' },
    { done: d.doctors > 0, text: 'Add a doctor who can sign in', to: `${base}/doctors?add`, action: 'Add doctor' },
  ]
  const next = steps.findIndex((s) => !s.done)
  return (
    <Panel title="Set up your clinic" description={`${steps.filter((s) => s.done).length} of ${steps.length} steps done`}>
      <ol className="divide-y divide-border px-5">
        {steps.map((s, i) => (
          <li key={s.text} className="flex min-h-14 flex-wrap items-center gap-3 py-3">
            <span
              aria-hidden
              className={`grid size-7 place-content-center rounded-full text-xs font-bold ${
                s.done ? 'bg-primary text-primary-foreground' : i === next ? 'bg-navy text-white' : 'bg-secondary text-secondary-foreground'
              }`}
            >
              {s.done ? <Check className="size-4" /> : i + 1}
            </span>
            <span className={`text-sm ${s.done ? 'text-muted-foreground line-through' : 'font-medium text-foreground'}`}>
              {s.text}{s.done && <span className="sr-only"> (done)</span>}
            </span>
            {!s.done && (
              <Button asChild size="sm" variant={i === next ? 'default' : 'outline'} className="ml-auto">
                <Link to={s.to}>{s.action}<ChevronRight /></Link>
              </Button>
            )}
          </li>
        ))}
      </ol>
    </Panel>
  )
}

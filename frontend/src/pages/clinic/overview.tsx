import { useQuery } from '@tanstack/react-query'
import { CalendarDays, CalendarPlus, Check, ChevronRight, Clock3, Plane, UserPlus } from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import * as m from 'motion/react-m'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { AuditList, Chip, EmptyState, Figures, Loaded, Panel, Section, Welcome, type Figure } from '@/components/common'
import { DayTimeline, TimelineLegend } from '@/components/day-timeline'
import { DoctorPhoto } from '@/components/doctor-photo'
import { Illustration } from '@/components/illustration'
import { ConflictsPanel, conflictsQuery, describeLeave, LeaveDialog } from '@/components/leave'
import { NoticeList } from '@/components/notices'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/lib/api'
import { appointmentSummaryQuery } from '@/lib/appointments'
import { clinicDashboardQuery, useClinicNotices, type ClinicDashboard } from '@/lib/dashboard'
import { listItem } from '@/lib/motion'
import { addDays, describeMoment, doctorNamesQuery, formatDay, minutesOf, momentAt, useClock, useRights, type Moment } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import type { AuditEntry, Calendar, CalendarAppointment, CalendarDoctor, Leave, Page, Patient } from '@/lib/types'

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
  const calendar = useQuery({
    queryKey: ['clinic', clinic.id, 'calendar', 'today', now.today], refetchInterval: 60_000,
    queryFn: () => api<Calendar>(`/calendar/day?date=${now.today}&pageSize=50`, { clinicId: clinic.id }),
  })
  const doctors = useQuery({ ...doctorNamesQuery(clinic.id), enabled: seesAll })
  const conflicts = useQuery({ ...conflictsQuery(clinic.id), enabled: seesAll })
  const patients = useQuery({
    queryKey: ['clinic', clinic.id, 'patients', 'count'], enabled: clinic.can('patient:read'),
    // Only `total` is wanted. A page beyond the end names no patient, so nothing is written to their access logs
    queryFn: () => api<Page<Patient>>('/clinic/patients?pageSize=1&page=10000', { clinicId: clinic.id }),
  })
  const notices = useClinicNotices()
  // Appointments to move have their own list on this page
  const items = notices.items.filter((n) => n.id !== 'moves')
  const here = { ...notices, items, total: items.length }
  const conflictIds = new Set((conflicts.data?.items ?? []).map((c) => c.appointmentId))
  const photo = (d: CalendarDoctor, className: string) => (
    <DoctorPhoto clinicId={clinic.id} className={className} doctor={{ ...d, photoUpdatedAt: doctors.data?.items.find((x) => x.id === d.id)?.photoUpdatedAt ?? null }} />
  )
  const isNew = dashboard.data && manages && (dashboard.data.activeBranches === 0 || dashboard.data.doctors === 0 || !dashboard.data.profileComplete)

  const booked = calendar.data && calendar.data.doctors.total <= calendar.data.doctors.items.length ? calendar.data.doctors.items.flatMap((d) => d.days[0].appointments) : undefined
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
        title="Today" note={formatDay(now.today, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} art="dashboardClinic"
        figures={figures.length > 0 && <Figures items={figures} />}
      ><QuickActions base={base} /></Welcome>
      {dashboard.isError && <Loaded query={dashboard}>{() => null}</Loaded>}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-10">
        {canReadAppointments && pendingApprovalCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/20 bg-pending/60 px-5 py-3.5 text-pending-foreground">
            <div className="flex items-center gap-3">
              <Clock3 aria-hidden className="size-5 shrink-0" />
              <p className="font-medium">
                {pendingApprovalCount === 1
                  ? '1 appointment is waiting for approval.'
                  : `${pendingApprovalCount} appointments are waiting for approval.`}
              </p>
            </div>
            <Button asChild size="sm">
              <Link to={canApproveAppointments ? `${base}/approvals` : `${base}/appointments?status=PENDING_APPROVAL`}>
                {canApproveAppointments ? 'Review approvals' : 'View pending'}
                <ChevronRight aria-hidden />
              </Link>
            </Button>
          </div>
        )}
        {isNew && <Setup dashboard={dashboard.data} base={base} />}
        {/* Without doctors there is no day to show: only the setup steps */}
        {!(isNew && dashboard.data.doctors === 0) && <>
        <Panel>
          <Loaded query={calendar} skeleton={<TimelineSkeleton />}>
            {(data) => {
              const items = data.doctors.items
              const working = items.filter((d) => d.days[0].status === 'WORKING')
              const closed = data.holidays.find((h) => !h.branch)
              if (working.length === 0 && items.every((d) => d.days[0].appointments.length === 0)) {
                return (
                  <EmptyState
                    art="dayOff" title={closed ? `Closed for ${closed.name}` : items.length === 0 ? 'No doctors yet' : seesAll ? 'No doctor works today' : 'You do not work today'}
                    action={<Button asChild variant="outline"><Link to={`${base}/calendar`}>See the week</Link></Button>}
                  />
                )
              }
              return (
                <>
                  <DaySummary doctors={items} seesAll={seesAll} holidays={data.holidays.map((h) => h.name + (h.branch ? `, only ${h.branch.name}` : ''))} />
                  <DayTimeline doctors={items} now={now.minute} conflicts={conflictIds} hrefOf={(d) => `${base}/doctors/${d.id}`} avatar={(d) => photo(d, 'size-9 rounded-full text-sm max-md:size-7 max-md:text-xs')} />
                  <TimelineLegend />
                  {data.doctors.total > items.length && <p className="border-t px-5 py-3 text-sm">The first {items.length} of {data.doctors.total} doctors. <Link className="font-medium text-primary underline underline-offset-4" to={`${base}/calendar?view=day`}>See all in the calendar</Link></p>}
                </>
              )
            }}
          </Loaded>
        </Panel>
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <div className="grid grid-cols-[minmax(0,1fr)] gap-10">
            <ConflictsPanel limit={6} />
            {(manages || seesAll) && (here.total > 0 || notices.total === 0) && <NoticeList title="Waiting for you" notices={here} nothing="Requests and appointments that need moving will show up here." />}
            {clinic.can('audit:read') && <RecentActivity base={base} />}
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-10">
            {seesAll && calendar.data && calendar.data.doctors.items.length > 0 && <AvailableNow doctors={calendar.data.doctors.items} minute={now.minute} photo={(d) => photo(d, 'size-10 rounded-full text-sm')} />}
            <UpcomingLeave today={now.today} showDoctor={seesAll} base={base} />
          </div>
        </div>
        </>}
      </div>
    </>
  )
}

/** '3 confirmed, 1 pending', in the order in which an appointment passes through them */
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
  return Object.entries(words).map(([status, word]) => [appointments.filter((a) => a.status === status).length, word] as const)
    .filter(([n]) => n > 0).map(([n, word]) => `${n} ${word}`).join(', ') || undefined
}

function RecentActivity({ base }: { base: string }) {
  const clinic = useClinic()
  const activity = useQuery({ queryKey: ['audit', clinic.id, 'recent'], queryFn: () => api<Page<AuditEntry>>('/clinic/audit-logs?pageSize=6', { clinicId: clinic.id }) })
  return (
    <Section title="Recent activity" action={<Link to={`${base}/activity`} className="font-medium text-primary underline underline-offset-4">View all activity</Link>}>
      <div className="-mx-4 lg:-mx-5"><Loaded query={activity}>{(data) => <AuditList entries={data.items} timeZone={clinic.timezone} />}</Loaded></div>
    </Section>
  )
}

const TimelineSkeleton = () => (
  <div className="grid gap-4 p-5" aria-busy="true" aria-label="Loading">{[0, 1, 2].map((i) => <div key={i} className="grid gap-4 md:grid-cols-[15rem_1fr]"><Skeleton className="h-10" /><Skeleton className="h-12" /></div>)}</div>
)

function QuickActions({ base }: { base: string }) {
  const clinic = useClinic()
  const right = useRights().leave
  const [adding, setAdding] = useState(false)
  const own = !clinic.can('doctor:read-all')
  return (
    <>
      <Button asChild variant="outline"><Link to={`${base}/calendar`}><CalendarDays />Calendar</Link></Button>
      {clinic.can('holiday:manage') && <Button asChild variant="outline"><Link to={`${base}/holidays?add`}><CalendarPlus />Add holiday</Link></Button>}
      {clinic.can('staff:manage') && <Button asChild variant="outline"><Link to={`${base}/staff?add`}><UserPlus />Invite staff</Link></Button>}
      {right !== 'NONE' && (own
        ? <Button asChild><Link to={`${base}/me`}><Plane />{right === 'APPROVAL' ? 'Request leave' : 'Add leave'}</Link></Button>
        : <Button onClick={() => setAdding(true)}><Plane />Add leave</Button>)}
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
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-b px-5 py-3.5">
      <h2 className="text-lg font-semibold">{seesAll ? `${working} of ${plural(days.length, 'doctor', 'doctors')} work today` : 'Your day'}</h2>
      <p className="text-muted-foreground">{[appointments === 0 ? 'No appointments' : plural(appointments, 'appointment', 'appointments'), ...holidays].join(', ')}</p>
    </div>
  )
}

const RANK: Record<Moment['kind'], number> = { FREE: 0, BOOKED: 1, BREAK: 2, OFF: 3, LEAVE: 4, HOLIDAY: 5, INACTIVE: 6 }
const DOTS: Record<Moment['kind'], string> = { FREE: 'bg-primary', BOOKED: 'bg-highlight', BREAK: 'bg-highlight', OFF: 'bg-away', LEAVE: 'bg-away', HOLIDAY: 'bg-away', INACTIVE: 'bg-away' }

function AvailableNow({ doctors, minute, photo }: { doctors: CalendarDoctor[]; minute: number; photo: (d: CalendarDoctor) => ReactNode }) {
  const rows = doctors.map((doctor) => ({ doctor, moment: momentAt(doctor.days[0], minute) })).sort((a, b) => RANK[a.moment.kind] - RANK[b.moment.kind])
  const free = rows.filter((r) => r.moment.kind === 'FREE').length
  return (
    <Section title="Available now" action={<span className="text-muted-foreground">{free === 0 ? 'Nobody' : `${free} of ${doctors.length}`}</span>}>
      <ul className="py-2">
        {rows.slice(0, 8).map(({ doctor, moment }) => (
          <m.li key={doctor.id} {...listItem} className="flex items-center gap-3 py-2">
            <span className="relative">{photo(doctor)}<span aria-hidden className={`absolute -right-0.5 -bottom-0.5 size-3.5 rounded-full border-2 border-card ${DOTS[moment.kind]}`} /></span>
            <span className="min-w-0"><span className="block truncate font-medium">{doctor.displayName}</span><span className="block text-sm text-muted-foreground">{describeMoment(moment)}</span></span>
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
    <Section title="Upcoming leave" action={<Link to={`${base}/leave`} className="font-medium text-primary underline underline-offset-4">All leave</Link>}>
      <Loaded query={leaves}>
        {({ items }) => items.length === 0 ? <p className="py-4 text-muted-foreground">None in the next {LEAVE_DAYS} days.</p> : (
          <ul className="py-2">
            <AnimatePresence initial={false}>
              {items.toReversed().slice(0, 5).map((l) => (
                <m.li key={l.id} {...listItem} className="flex items-start gap-3 py-2">
                  <span aria-hidden className="hatched mt-1 h-9 w-1.5 shrink-0 rounded-full" />
                  <span className="min-w-0">{showDoctor && <span className="block font-medium">{l.doctor.displayName}</span>}<span className={showDoctor ? 'block text-sm text-muted-foreground' : ''}>{describeLeave(l)}</span></span>
                  {l.startDate <= today && <span className="ml-auto"><Chip tone="bg-secondary">Today</Chip></span>}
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
    <Panel className="grid items-center gap-x-8 overflow-hidden md:grid-cols-[18rem_1fr]">
      <div className="grid h-full place-items-center p-4 max-md:hidden"><Illustration art="noClinics" className="w-52" /></div>
      <div className="p-5">
        <h2 className="text-xl font-semibold">Set up your clinic</h2>
        <p className="text-muted-foreground">{steps.filter((s) => s.done).length} of {steps.length} steps done</p>
        <ol className="mt-3 divide-y">
          {steps.map((s, i) => (
            <li key={s.text} className="flex min-h-14 flex-wrap items-center gap-3 py-2">
              <span aria-hidden className={`grid size-7 place-content-center rounded-full text-sm font-semibold ${s.done ? 'bg-primary text-primary-foreground' : i === next ? 'bg-highlight text-highlight-foreground' : 'bg-secondary'}`}>{s.done ? <Check className="size-4" /> : i + 1}</span>
              <span className={s.done ? 'text-muted-foreground' : ''}>{s.text}{s.done && <span className="sr-only"> (done)</span>}</span>
              {!s.done && <Button asChild variant={i === next ? 'default' : 'outline'} className="ml-auto"><Link to={s.to}>{s.action}<ChevronRight /></Link></Button>}
            </li>
          ))}
        </ol>
      </div>
    </Panel>
  )
}

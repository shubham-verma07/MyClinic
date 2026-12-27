import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { Chip, ConfirmButton, Empty, Filter, Loaded, PageHeader, Pager, Panel, Status } from '@/components/common'
import { DoctorForm } from '@/components/doctor-form'
import { DoctorPhoto, PhotoButtons } from '@/components/doctor-photo'
import { describeLeave, LeaveDialog, LeaveList } from '@/components/leave'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { api, query } from '@/lib/api'
import { describeAudit, formatDateTime } from '@/lib/format'
import {
  addDays, BREAK_LABELS, byWeekday, DAY_LABELS, describeSizes, formatDay, formatDays, formatTimes, NOW_LABELS, NOW_TONES, REQUEST_LABELS, REQUEST_TONES,
  scheduleChanged, todayIn, WEEKDAYS,
} from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import type { Availability, Doctor, DoctorSchedule, Leave, Page, Schedule, ScheduleChange, ScheduleSession, SelfService } from '@/lib/types'
import { rulesQuery } from './doctors'

export const doctorQuery = (clinicId: string, id: string) => ({
  queryKey: ['clinic', clinicId, 'doctors', 'one', id], queryFn: () => api<Doctor>(`/doctors/${id}`, { clinicId }),
})
export const scheduleQuery = (clinicId: string, id: string) => ({
  queryKey: ['clinic', clinicId, 'schedule', id], queryFn: () => api<DoctorSchedule>(`/doctors/${id}/schedule`, { clinicId }),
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

export function DoctorPage() {
  const clinic = useClinic()
  const { doctorId = '' } = useParams()
  const doctor = useQuery(doctorQuery(clinic.id, doctorId))
  return <Loaded query={doctor}>{(d) => <DoctorView key={d.id} doctor={d} title={d.displayName} />}</Loaded>
}

export function MyDoctorPage() {
  const clinic = useClinic()
  const doctor = useQuery({ queryKey: ['clinic', clinic.id, 'doctors', 'me'], queryFn: () => api<Doctor>('/doctors/me', { clinicId: clinic.id }) })
  return <Loaded query={doctor}>{(d) => <DoctorView doctor={d} title="My schedule" />}</Loaded>
}

function DoctorView({ doctor: d, title }: { doctor: Doctor; title: string }) {
  const clinic = useClinic()
  const clinicId = clinic.id
  const canManage = clinic.can('doctor:manage')
  const [editing, setEditing] = useState(false)
  const setActive = async (on: boolean) => {
    await api(`/doctors/${d.id}/${on ? 'activate' : 'deactivate'}`, { method: 'POST', clinicId })
    await scheduleChanged(clinicId)
  }
  const facts = [
    ['Specialization', d.specialization], ['Qualification', d.qualification], ['Registration no.', d.registrationNumber], ['Email', d.email], ['Phone', d.phone],
    ['Branches', d.branches.map((b) => (b.isActive ? b.name : `${b.name} (closed)`)).join(', ')], ['Appointments', describeSizes(d)],
  ].filter(([, value]) => value)

  return (
    <>
      <PageHeader title={title}>
        <Button asChild variant="outline"><Link to={`/c/${clinicId}/calendar?doctor=${d.id}`}>Calendar</Link></Button>
        {canManage && <Button variant="outline" onClick={() => setEditing(true)}>Edit profile</Button>}
        {canManage && (d.isActive ? (
          <ConfirmButton
            key="off" destructive label="Stop appointments" confirm="Stop appointments" done="No new appointments" title={`Stop appointments for ${d.displayName}?`}
            description="Nobody can book them from now on. Existing appointments stay and are listed as appointments to move. They can still sign in."
            action={() => setActive(false)}
          />
        ) : (
          <ConfirmButton
            key="on" label="Take appointments" confirm="Take appointments" done="Taking appointments again" title={`Take appointments for ${d.displayName} again?`}
            description="Their working hours can be booked again immediately." action={() => setActive(true)}
          />
        ))}
      </PageHeader>
      <div className="grid gap-6">
        <Panel>
          <div className="flex flex-wrap gap-5 p-5">
            <div className="grid content-start gap-2">
              <DoctorPhoto clinicId={clinicId} doctor={d} className="size-28 text-3xl" />
              {canManage && <PhotoButtons clinicId={clinicId} doctor={d} />}
            </div>
            <div className="min-w-0 basis-72 grow">
              <h2 className="mb-3 flex flex-wrap items-center gap-2 text-xl font-semibold">
                {d.displayName} <Chip tone={NOW_TONES[d.availability]}>{NOW_LABELS[d.availability]}</Chip>{d.access !== 'ACTIVE' && <Status value={d.access} />}
              </h2>
              <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[9rem_minmax(0,1fr)]">
                {facts.map(([label, value]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="mb-2 break-words sm:mb-0">{value}</dd></div>)}
              </dl>
              {d.description && <p className="mt-4 max-w-prose whitespace-pre-line">{d.description}</p>}
            </div>
          </div>
        </Panel>
        <HoursPanel doctor={d} />
        <FreeTimes doctor={d} />
        <LeavePanel doctor={d} />
        {(clinic.can('schedule:manage') || clinic.can('schedule:request')) && <HistoryPanel doctorId={d.id} />}
      </div>
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
          {editing && <DoctorForm clinicId={clinicId} doctor={d} onDone={() => { setEditing(false); void scheduleChanged(clinicId) }} />}
        </DialogContent>
      </Dialog>
    </>
  )
}

const Sessions = ({ sessions }: { sessions: ScheduleSession[] }) => sessions.length === 0 ? <span className="text-muted-foreground">Day off</span> : (
  <ul className="grid gap-1">
    {sessions.map((s) => (
      <li key={s.id}>
        <span className="font-medium tabular-nums">{formatTimes(s)}</span>, {s.branch.name}
        {s.breaks.map((b) => <span key={b.id} className="block text-muted-foreground">{b.label || (b.kind === 'CUSTOM' ? 'Break' : `${BREAK_LABELS[b.kind]} break`)} {formatTimes(b)}</span>)}
      </li>
    ))}
  </ul>
)

/** A week like the board beside a clinic door; one row for a single date. */
export function HoursTable({ schedule }: { schedule: Pick<Schedule, 'kind' | 'sessions'> }) {
  if (schedule.kind === 'OVERRIDE') return <Sessions sessions={schedule.sessions} />
  return (
    <dl className="divide-y">
      {byWeekday(schedule.sessions).map(({ weekday, sessions }) => (
        <div key={weekday} className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 py-2"><dt className="font-medium">{WEEKDAYS[weekday]}</dt><dd><Sessions sessions={sessions} /></dd></div>
      ))}
    </dl>
  )
}

function HoursPanel({ doctor }: { doctor: Doctor }) {
  const clinic = useClinic()
  const right = useRights().hours
  const schedule = useQuery(scheduleQuery(clinic.id, doctor.id))
  const edit = `/c/${clinic.id}/doctors/${doctor.id}/hours`
  const cancel = async (id: string) => {
    await api(`/doctors/${doctor.id}/schedule/${id}`, { method: 'DELETE', clinicId: clinic.id })
    await scheduleChanged(clinic.id)
  }
  return (
    <Panel title="Weekly hours" action={right !== 'NONE' && (
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline"><Link to={`${edit}?one=day`}>{right === 'APPROVAL' ? 'Request another day' : 'Change one day'}</Link></Button>
        <Button asChild><Link to={edit}>{right === 'APPROVAL' ? 'Request other hours' : 'Change weekly hours'}</Link></Button>
      </div>
    )}>
      <Loaded query={schedule}>
        {(s) => {
          const others = [...s.requests, ...s.upcoming, ...s.overrides]
          return (
            <>
              {s.current ? (
                <div className="p-5">
                  <p className="mb-2 text-muted-foreground">
                    {s.current.effectiveTo ? `Until ${formatDay(s.current.effectiveTo)}` : `Since ${formatDay(s.current.effectiveFrom)}`}
                    {describeSizes(s.current) && `. ${describeSizes(s.current)}`}
                  </p>
                  <HoursTable schedule={s.current} />
                </div>
              ) : <Empty>No weekly hours in force. Without them nobody can book this doctor.</Empty>}
              {others.length > 0 && (
                <ul className="divide-y border-t">
                  {others.map((o) => {
                    const dates = formatDays(o.effectiveFrom, o.effectiveTo)
                    return (
                      <li key={o.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
                        <div className="min-w-0 basis-72 grow">
                          <h3 className="mb-1 flex flex-wrap items-center gap-2 font-semibold">
                            {o.kind === 'OVERRIDE' ? dates : `Weekly hours ${dates}`} {o.status === 'PENDING' && <Chip tone={REQUEST_TONES.PENDING}>{REQUEST_LABELS.PENDING}</Chip>}
                          </h3>
                          {o.note && <p className="break-words text-muted-foreground">{o.note}</p>}
                          <HoursTable schedule={o} />
                        </div>
                        {(right === 'DIRECT' || (right === 'APPROVAL' && o.status === 'PENDING')) && (
                          <ConfirmButton
                            destructive label={o.status === 'PENDING' ? 'Withdraw request' : 'Remove change'} confirm={o.status === 'PENDING' ? 'Withdraw request' : 'Remove change'} done="Removed"
                            title={o.status === 'PENDING' ? 'Withdraw this request?' : 'Remove this change?'} description={`${dates}. The normal weekly hours apply instead.`} action={() => cancel(o.id)}
                          />
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </>
          )
        }}
      </Loaded>
    </Panel>
  )
}

const LENGTHS = Object.fromEntries([10, 15, 20, 30, 45, 60, 90].map((n) => [n, `${n} minutes`]))

function FreeTimes({ doctor }: { doctor: Doctor }) {
  const clinic = useClinic()
  const today = todayIn(clinic.timezone)
  const [from, setFrom] = useState(today)
  const [duration, setDuration] = useState('')
  const free = useQuery({
    queryKey: ['clinic', clinic.id, 'availability', doctor.id, from, duration], placeholderData: keepPreviousData,
    queryFn: () => api<Availability>(`/doctors/${doctor.id}/availability${query({ from, to: addDays(from, 6), duration })}`, { clinicId: clinic.id }),
  })
  const time = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: clinic.timezone })
  return (
    <Panel title="Free times" action={
      <div className="flex flex-wrap gap-2">
        <Filter label="Length of the appointment" all="Usual length" options={LENGTHS} value={duration} onChange={setDuration} />
        <Button variant="outline" disabled={from <= today} onClick={() => setFrom(addDays(from, -7))}>Earlier</Button>
        <Button variant="outline" onClick={() => setFrom(addDays(from, 7))}>Later</Button>
      </div>
    }>
      <Loaded query={free}>
        {(data) => (
          <dl className="divide-y px-5" aria-live="polite">
            {data.days.map((day) => (
              <div key={day.date} className="grid gap-x-3 gap-y-1 py-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
                <dt className="font-medium">{formatDay(day.date, { weekday: 'short', day: 'numeric', month: 'short' })}</dt>
                <dd>
                  {day.slots.length > 0 ? (
                    <ul className="flex flex-wrap gap-1.5">
                      {day.slots.map((s) => <li key={s.startsAt} className="rounded border bg-muted px-2 py-0.5 text-sm tabular-nums">{time.format(new Date(s.startsAt))}</li>)}
                    </ul>
                  ) : <span className="text-muted-foreground">{day.status === 'WORKING' ? 'Nothing free' : DAY_LABELS[day.status]}</span>}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Loaded>
    </Panel>
  )
}

function LeavePanel({ doctor }: { doctor: Doctor }) {
  const clinic = useClinic()
  const right = useRights().leave
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(false)
  const leaves = useQuery({
    queryKey: ['clinic', clinic.id, 'leaves', doctor.id, 'own', page], placeholderData: keepPreviousData,
    queryFn: () => api<Page<Leave>>(`/doctors/${doctor.id}/leaves${query({ page, pageSize: 5 })}`, { clinicId: clinic.id }),
  })
  return (
    <Panel title="Leave" action={right !== 'NONE' && <Button variant="outline" onClick={() => setAdding(true)}>{right === 'APPROVAL' ? 'Request leave' : 'Add leave'}</Button>}>
      <Loaded query={leaves}>
        {(data) => data.items.length === 0 ? <Empty>No leave entered yet.</Empty> : (
          <><LeaveList leaves={data.items} canChange={right !== 'NONE'} asks={right === 'APPROVAL'} /><Pager data={data} onPage={setPage} /></>
        )}
      </Loaded>
      <LeaveDialog open={adding} doctorId={doctor.id} asks={right === 'APPROVAL'} onClose={() => setAdding(false)} />
    </Panel>
  )
}

function HistoryPanel({ doctorId }: { doctorId: string }) {
  const clinic = useClinic()
  const [page, setPage] = useState(1)
  const history = useQuery({
    queryKey: ['clinic', clinic.id, 'history', doctorId, page], placeholderData: keepPreviousData,
    queryFn: () => api<Page<ScheduleChange>>(`/doctors/${doctorId}/schedule-history${query({ page, pageSize: 10 })}`, { clinicId: clinic.id }),
  })
  return (
    <Panel title="Changes to hours and leave">
      <Loaded query={history}>
        {(data) => data.items.length === 0 ? <Empty>No changes yet.</Empty> : (
          <>
            <ul className="divide-y">
              {data.items.map((c) => (
                <li key={c.id} className="px-5 py-3">
                  <div className="flex flex-col gap-x-6 sm:flex-row sm:justify-between">
                    <span><span className="font-medium">{c.actorName}</span> {describeAudit({ action: c.action, metadata: { name: 'this doctor' } })}</span>
                    <time dateTime={c.createdAt} className="shrink-0 text-sm text-muted-foreground">{formatDateTime(c.createdAt, clinic.timezone)}</time>
                  </div>
                  <Snapshot of={c.snapshot} />
                </li>
              ))}
            </ul>
            <Pager data={data} onPage={setPage} />
          </>
        )}
      </Loaded>
    </Panel>
  )
}

function Snapshot({ of: s }: { of: ScheduleChange['snapshot'] }) {
  if (s.sessions && s.kind && s.effectiveFrom) {
    return (
      <details className="text-muted-foreground">
        <summary className="cursor-pointer py-1">{formatDays(s.effectiveFrom, s.effectiveTo ?? null)}</summary>
        <HoursTable schedule={{ kind: s.kind, sessions: s.sessions }} />
      </details>
    )
  }
  if (s.startDate) return <p className="text-muted-foreground">{describeLeave(s as Leave)}</p>
  return s.start && s.end ? <p className="text-muted-foreground">{s.weekday ? `${WEEKDAYS[s.weekday]}, ` : ''}{formatTimes({ start: s.start, end: s.end })}</p> : null
}

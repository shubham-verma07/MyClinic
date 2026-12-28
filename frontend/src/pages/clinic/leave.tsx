import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Empty, Filter, Loaded, PageHeader, Pager, Panel } from '@/components/common'
import { ConflictsPanel, DecisionButtons, LeaveDialog, LeaveList } from '@/components/leave'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api, query } from '@/lib/api'
import { formatDays, REQUEST_LABELS, useDoctorNames, useRights } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import type { Doctor, Leave, Page, Schedule } from '@/lib/types'
import { HoursTable } from './doctor'

export function LeavePage() {
  const clinic = useClinic()
  const clinicId = clinic.id
  const seesAll = clinic.can('doctor:read-all')
  const right = useRights().leave
  const [doctorId, setDoctorId] = useState('')
  const [status, setStatus] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(false)
  const names = useDoctorNames(clinicId, seesAll)
  const own = useQuery({ queryKey: ['clinic', clinicId, 'doctors', 'me'], enabled: !seesAll, queryFn: () => api<Doctor>('/doctors/me', { clinicId }) })
  const leaves = useQuery({
    queryKey: ['clinic', clinicId, 'leaves', doctorId, status, from, to, page],
    queryFn: () => api<Page<Leave>>(`/leaves${query({ doctorId, status, from, to, page })}`, { clinicId }), placeholderData: keepPreviousData,
  })
  const filter = (set: (v: string) => void) => (v: string) => { set(v); setPage(1) }

  return (
    <>
      <PageHeader title="Leave" art="calendar">
        {right !== 'NONE' && (seesAll || own.data) && <Button onClick={() => setAdding(true)}>{right === 'APPROVAL' ? 'Request leave' : 'Add leave'}</Button>}
      </PageHeader>
      {clinic.can('schedule:approve') && <HoursRequests />}
      <div className="mb-6"><ConflictsPanel always /></div>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        {seesAll && <Filter label="Doctor" all="All doctors" options={names} value={doctorId} onChange={filter(setDoctorId)} />}
        <Filter label="Status" all="All statuses" options={REQUEST_LABELS} value={status} onChange={filter(setStatus)} />
        <label className="grid gap-1 text-sm font-medium">From<Input type="date" value={from} max={to || undefined} onChange={(e) => filter(setFrom)(e.target.value)} /></label>
        <label className="grid gap-1 text-sm font-medium">To<Input type="date" value={to} min={from || undefined} onChange={(e) => filter(setTo)(e.target.value)} /></label>
      </div>
      <Panel title={seesAll ? 'Leave of all doctors' : 'My leave'}>
        <Loaded query={leaves}>
          {(data) => data.items.length === 0 ? <Empty>{doctorId || status || from || to ? 'No leave matches these filters.' : 'No leave entered yet.'}</Empty> : (
            <><LeaveList leaves={data.items} showDoctor={seesAll} canChange={right !== 'NONE'} asks={right === 'APPROVAL'} /><Pager data={data} onPage={setPage} /></>
          )}
        </Loaded>
      </Panel>
      <LeaveDialog open={adding} doctorId={own.data?.id} asks={right === 'APPROVAL'} onClose={() => setAdding(false)} />
    </>
  )
}

/** Hidden while nobody is waiting. */
function HoursRequests() {
  const clinic = useClinic()
  const [page, setPage] = useState(1)
  const requests = useQuery({
    queryKey: ['clinic', clinic.id, 'requests', page], placeholderData: keepPreviousData,
    queryFn: () => api<Page<Schedule & { doctor: { displayName: string } }>>(`/schedule-requests${query({ page })}`, { clinicId: clinic.id }),
  })
  if (requests.data?.total === 0) return null
  return (
    <Panel title="Doctors ask for other hours" className="mb-6">
      <Loaded query={requests}>
        {(data) => (
          <>
            <ul className="divide-y">
              {data.items.map((r) => (
                <li key={r.id} className="grid gap-3 px-5 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="font-semibold">{r.doctor.displayName}</h3>
                      <p>{r.kind === 'OVERRIDE' ? 'Only on ' : 'Every week '}{formatDays(r.effectiveFrom, r.effectiveTo)}</p>
                      {r.note && <p className="break-words text-muted-foreground">{r.note}</p>}
                    </div>
                    <div className="flex gap-2">
                      <DecisionButtons path={`/schedule-requests/${r.id}`} about={`${r.doctor.displayName}, hours ${formatDays(r.effectiveFrom, r.effectiveTo)}`} done={{ approve: 'Hours approved', reject: 'Hours refused' }} />
                    </div>
                  </div>
                  <HoursTable schedule={r} />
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

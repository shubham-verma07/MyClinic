import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckCircle2, Megaphone, Play, RefreshCw, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { appointmentErrorMessage } from '@/components/appointment-dialogs'
import { Chip, EmptyState, Filter, Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api, query } from '@/lib/api'
import { formatClock } from '@/lib/format'
import { doctorNamesQuery } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import { branchesQuery } from '@/pages/clinic/branches'

interface QueueRow {
  id: string
  queueNumber: number
  queueLabel: string
  status: 'SCHEDULED' | 'CHECKED_IN' | 'WAITING' | 'CALLED' | 'IN_CONSULTATION' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW'
  priority: 'NORMAL' | 'PRIORITY' | 'EMERGENCY'
  priorityReason: string | null
  version: number
  position: number | null
  patientsAhead: number | null
  estimatedWaitMinutes: number | null
  waitingMinutes: number
  arrivalAt: string
  patient: { id: string; fullName: string; phoneMasked: string | null }
  branch: { id: string; name: string }
  doctor: { id: string; displayName: string }
  appointment: { id: string; appointmentNumber: string; isWalkIn: boolean; startsAt: string; endsAt: string; visitReason: string | null }
}

interface QueueResponse {
  date: string
  timezone: string
  queuePriorityFirst: boolean
  items: QueueRow[]
}

const Q_TONE: Record<string, 'good' | 'waiting' | 'off' | 'alert'> = {
  SCHEDULED: 'off',
  CHECKED_IN: 'waiting',
  WAITING: 'waiting',
  CALLED: 'good',
  IN_CONSULTATION: 'good',
  COMPLETED: 'off',
  CANCELLED: 'off',
  NO_SHOW: 'alert',
}

const PRIO_TONE: Record<string, string> = {
  NORMAL: 'bg-secondary text-secondary-foreground',
  PRIORITY: 'bg-pending text-pending-foreground',
  EMERGENCY: 'bg-alert text-alert-foreground',
}

export function PatientQueuePage() {
  const clinic = useClinic()
  const base = `/c/${clinic.id}`
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [branchId, setBranchId] = useState('')
  const [doctorId, setDoctorId] = useState('')
  const [priority, setPriority] = useState('')
  const [appointmentType, setAppointmentType] = useState('ALL')

  const branches = useQuery(branchesQuery(clinic.id))
  const doctors = useQuery({ ...doctorNamesQuery(clinic.id), enabled: clinic.can('doctor:read-all') })
  const queue = useQuery({
    queryKey: ['clinic', clinic.id, 'patient-queue', { date, branchId, doctorId, priority, appointmentType }],
    refetchInterval: 5_000,
    queryFn: () => api<QueueResponse>(
      `/patient-queue${query({
        date: date || undefined,
        branchId: branchId || undefined,
        doctorId: doctorId || undefined,
        priority: priority || undefined,
        appointmentType: appointmentType !== 'ALL' ? appointmentType : undefined,
      })}`,
      { clinicId: clinic.id },
    ),
  })

  const callNext = useMutation({
    mutationFn: (payload: { branchId: string; doctorId: string }) =>
      api('/patient-queue/call-next', { method: 'POST', clinicId: clinic.id, body: { ...payload, date } }),
    onSuccess: async () => {
      toast.success('Next patient called')
      await queue.refetch()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const act = useMutation({
    mutationFn: ({ id, action, expectedVersion }: { id: string; action: 'call' | 'start-consultation' | 'complete' | 'return-to-waiting'; expectedVersion: number }) =>
      api(`/patient-queue/${id}/${action}`, { method: 'POST', clinicId: clinic.id, body: { expectedVersion } }),
    onSuccess: async () => {
      await queue.refetch()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const branchOptions = Object.fromEntries((branches.data ?? []).map((b) => [b.id, b.name]))
  const doctorOptions = Object.fromEntries((doctors.data?.items ?? []).map((d) => [d.id, d.displayName]))

  return (
    <div className="space-y-5">
      <PageHeader
        title="Patient queue"
        note="Live doctor-wise waiting room queue (auto-refreshes every 5 seconds)."
      >
        <Button variant="outline" onClick={() => void queue.refetch()}>
          <RefreshCw aria-hidden />
          Refresh
        </Button>
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2.5">
        <Input type="date" aria-label="Queue date" value={date} onChange={(e) => setDate(e.target.value)} className="w-40" />
        {Object.keys(branchOptions).length > 1 && (
          <Filter label="Branch" all="All branches" options={branchOptions} value={branchId} onChange={setBranchId} />
        )}
        {clinic.can('doctor:read-all') && (
          <Filter label="Doctor" all="All doctors" options={doctorOptions} value={doctorId} onChange={setDoctorId} />
        )}
        <Filter
          label="Priority"
          all="All priorities"
          options={{ NORMAL: 'Normal', PRIORITY: 'Priority', EMERGENCY: 'Emergency' }}
          value={priority}
          onChange={setPriority}
        />
        <Filter
          label="Type"
          all="All types"
          options={{ WALK_IN: 'Walk-ins', BOOKED: 'Scheduled' }}
          value={appointmentType === 'ALL' ? '' : appointmentType}
          onChange={(v) => setAppointmentType(v || 'ALL')}
        />
      </div>

      <Loaded query={queue}>
        {(data) => {
          if (data.items.length === 0) {
            return (
              <EmptyState art="calendar" title="No patients in queue">
                Check in confirmed appointments or register a walk-in patient to populate the daily queue.
              </EmptyState>
            )
          }
          const byDoctor = new Map<string, { doctorId: string; displayName: string; branchId: string; branchName: string; rows: QueueRow[] }>()
          for (const row of data.items) {
            const key = `${row.branch.id}:${row.doctor.id}`
            const bucket = byDoctor.get(key) ?? { doctorId: row.doctor.id, displayName: row.doctor.displayName, branchId: row.branch.id, branchName: row.branch.name, rows: [] }
            bucket.rows.push(row)
            byDoctor.set(key, bucket)
          }

          return (
            <div className="grid gap-5 lg:grid-cols-2">
              {Array.from(byDoctor.values()).map((group) => {
                const current = group.rows.find((r) => r.status === 'IN_CONSULTATION' || r.status === 'CALLED')
                const waiting = group.rows.filter((r) => r.status === 'WAITING' || r.status === 'CHECKED_IN')
                return (
                  <Panel
                    key={`${group.branchId}:${group.doctorId}`}
                    title={`${group.displayName} — ${group.branchName}`}
                    action={waiting.length > 0 ? (
                      <Button
                        size="sm"
                        disabled={callNext.isPending}
                        onClick={() => callNext.mutate({ branchId: group.branchId, doctorId: group.doctorId })}
                      >
                        <Megaphone aria-hidden />
                        Call next
                      </Button>
                    ) : undefined}
                  >
                    <div className="divide-y">
                      {current && (
                        <div className="bg-ok/25 p-4">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="font-heading text-xl font-bold tabular-nums">#{current.queueLabel}</span>
                              <span className="font-medium">{current.patient.fullName}</span>
                              <StatusBadge tone={Q_TONE[current.status]}>{current.status.replaceAll('_', ' ')}</StatusBadge>
                              {current.appointment.isWalkIn && <Chip tone="bg-secondary text-secondary-foreground">Walk-in</Chip>}
                            </div>
                            <div className="flex gap-1.5">
                              {current.status === 'CALLED' && (
                                <Button size="sm" onClick={() => act.mutate({ id: current.id, action: 'start-consultation', expectedVersion: current.version })}>
                                  <Play aria-hidden />
                                  Start
                                </Button>
                              )}
                              {current.status === 'IN_CONSULTATION' && (
                                <Button size="sm" onClick={() => act.mutate({ id: current.id, action: 'complete', expectedVersion: current.version })}>
                                  <CheckCircle2 aria-hidden />
                                  Complete
                                </Button>
                              )}
                              <Button size="sm" variant="outline" onClick={() => act.mutate({ id: current.id, action: 'return-to-waiting', expectedVersion: current.version })} aria-label="Return to waiting">
                                <RotateCcw aria-hidden />
                              </Button>
                            </div>
                          </div>
                        </div>
                      )}
                      {group.rows.filter((r) => r.id !== current?.id).map((row) => (
                        <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold tabular-nums">#{row.queueLabel}</span>
                              <Link to={`${base}/appointments/${row.appointment.id}`} className="font-medium text-primary hover:underline">
                                {row.patient.fullName}
                              </Link>
                              <Chip tone={PRIO_TONE[row.priority]}>{row.priority}</Chip>
                              {row.appointment.isWalkIn && <Chip tone="bg-secondary text-secondary-foreground">Walk-in</Chip>}
                              <StatusBadge tone={Q_TONE[row.status] ?? 'off'}>{row.status.replaceAll('_', ' ')}</StatusBadge>
                            </div>
                            <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                              Arrived {formatClock(row.arrivalAt, data.timezone)} · Wait {row.waitingMinutes}m
                              {row.estimatedWaitMinutes !== null && ` · Est. wait ~${row.estimatedWaitMinutes}m`}
                              {row.patientsAhead !== null && ` · ${row.patientsAhead} ahead`}
                            </div>
                          </div>
                          {row.status === 'WAITING' && (
                            <Button size="sm" variant="outline" onClick={() => act.mutate({ id: row.id, action: 'call', expectedVersion: row.version })}>
                              Call
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  </Panel>
                )
              })}
            </div>
          )
        }}
      </Loaded>
    </div>
  )
}

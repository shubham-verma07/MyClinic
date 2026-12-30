import { useMutation, useQuery } from '@tanstack/react-query'
import {
  ArrowDown, ArrowUp, BarChart3, CheckCircle2, Copy, History, Megaphone, Play, Plus, QrCode, Radio,
  RefreshCw, RotateCcw, Settings2, SkipForward, TicketCheck, Tv, UserPlus, XCircle,
} from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import * as m from 'motion/react-m'
import QRCode from 'qrcode'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { appointmentErrorMessage } from '@/components/appointment-dialogs'
import { Chip, EmptyState, Filter, Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { api, query } from '@/lib/api'
import { formatClock } from '@/lib/format'
import { listItem } from '@/lib/motion'
import {
  formatMinutes, QUEUE_STATUS_TONE, queueStatusLabel, useQueueStream,
  type EligibleAppointmentRow, type QueueHistoryRow, type QueuePriority, type QueueResponse, type QueueRow, type QueueSessionStatus,
} from '@/lib/queue'
import { doctorNamesQuery } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import { cn } from '@/lib/utils'
import { branchesQuery } from '@/pages/clinic/branches'

const PRIO_TONE: Record<QueuePriority, string> = {
  NORMAL: 'bg-secondary text-secondary-foreground',
  PRIORITY: 'bg-pending text-pending-foreground',
  EMERGENCY: 'bg-alert text-alert-foreground',
}

function QrLinkDialog({ open, onClose, title, path }: { open: boolean; onClose: () => void; title: string; path: string | null }) {
  const [qrUrl, setQrUrl] = useState('')
  const fullUrl = path ? `${window.location.origin}${path}` : ''

  useEffect(() => {
    if (!open || !fullUrl) {
      setQrUrl('')
      return
    }
    let active = true
    void QRCode.toDataURL(fullUrl, { width: 220, margin: 1 }).then((url) => {
      if (active) setQrUrl(url)
    })
    return () => { active = false }
  }, [open, fullUrl])

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Share this private Mera Number link or QR code with the patient. It shows queue status only — no medical records.
          </DialogDescription>
        </DialogHeader>
        {qrUrl && (
          <div className="flex justify-center py-2">
            <img src={qrUrl} alt="QR code for patient queue tracking link" className="rounded-xl border border-border bg-white p-2" />
          </div>
        )}
        <div className="flex items-center gap-2">
          <Input readOnly value={fullUrl} aria-label="Patient tracking URL" className="text-xs" />
          <Button
            variant="outline"
            size="icon"
            aria-label="Copy tracking URL"
            onClick={() => {
              void navigator.clipboard.writeText(fullUrl)
              toast.success('Tracking link copied')
            }}
          >
            <Copy className="size-4" aria-hidden />
          </Button>
        </div>
        <DialogFooter>
          {fullUrl && (
            <Button asChild variant="outline">
              <a href={fullUrl} target="_blank" rel="noreferrer">Open tracker</a>
            </Button>
          )}
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function PatientQueuePage() {
  const clinic = useClinic()
  const base = `/c/${clinic.id}`
  const canManage = clinic.can('appointment:manage')
  const canOperate = canManage || clinic.can('appointment:approve')
  const [date, setDate] = useState(() => new Date().toLocaleDateString('en-CA', { timeZone: clinic.timezone }))
  const [branchId, setBranchId] = useState('')
  const [doctorId, setDoctorId] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [priority, setPriority] = useState('')
  const [search, setSearch] = useState('')

  const [walkInOpen, setWalkInOpen] = useState(false)
  const [assignOpen, setAssignOpen] = useState(false)
  const [trackingModal, setTrackingModal] = useState<{ title: string; path: string | null } | null>(null)
  const [historyRow, setHistoryRow] = useState<QueueRow | null>(null)

  const [wiBranch, setWiBranch] = useState('')
  const [wiDoctor, setWiDoctor] = useState('')
  const [wiName, setWiName] = useState('')
  const [wiPhone, setWiPhone] = useState('')
  const [wiPriority, setWiPriority] = useState<QueuePriority>('NORMAL')
  const [wiShared, setWiShared] = useState(false)

  const branches = useQuery(branchesQuery(clinic.id))
  const doctors = useQuery({ ...doctorNamesQuery(clinic.id), enabled: clinic.can('doctor:read-all') })
  const queue = useQuery({
    queryKey: ['clinic', clinic.id, 'patient-queue', { date, branchId, doctorId, statusFilter, priority, search }],
    refetchInterval: 5_000,
    queryFn: () => api<QueueResponse>(
      `/patient-queue${query({
        date: date || undefined,
        branchId: branchId || undefined,
        doctorId: doctorId || undefined,
        status: statusFilter || undefined,
        priority: priority || undefined,
        search: search.trim() || undefined,
      })}`,
      { clinicId: clinic.id },
    ),
  })

  const eligible = useQuery({
    queryKey: ['clinic', clinic.id, 'queue-eligible', { date, branchId, doctorId }],
    enabled: assignOpen,
    queryFn: () => api<{ items: EligibleAppointmentRow[] }>(
      `/patient-queue/eligible-appointments${query({
        date: date || undefined,
        branchId: branchId || undefined,
        doctorId: doctorId || undefined,
      })}`,
      { clinicId: clinic.id },
    ),
  })

  const history = useQuery({
    queryKey: ['clinic', clinic.id, 'queue-history', historyRow?.id],
    enabled: Boolean(historyRow),
    queryFn: () => api<QueueHistoryRow[]>(`/patient-queue/${historyRow!.id}/history`, { clinicId: clinic.id }),
  })

  const onStreamEvent = useCallback(() => {
    void queue.refetch()
  }, [queue])

  const streamState = useQueueStream(`/api/v1/patient-queue/stream`, onStreamEvent)

  const callNext = useMutation({
    mutationFn: (payload: { branchId: string; doctorId: string }) =>
      api('/patient-queue/call-next', { method: 'POST', clinicId: clinic.id, body: { ...payload, date } }),
    onSuccess: async () => {
      toast.success('Next token called')
      await queue.refetch()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const act = useMutation({
    mutationFn: ({
      id,
      action,
      expectedVersion,
      reason,
    }: {
      id: string
      action: 'call' | 'recall' | 'start-consultation' | 'complete' | 'skip' | 'cancel' | 'no-show' | 'return-to-waiting'
      expectedVersion: number
      reason?: string
    }) =>
      api(`/patient-queue/${id}/${action}`, { method: 'POST', clinicId: clinic.id, body: { expectedVersion, reason } }),
    onSuccess: async () => {
      await queue.refetch()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const reorder = useMutation({
    mutationFn: ({ id, offset, expectedVersion }: { id: string; offset: number; expectedVersion: number }) =>
      api(`/patient-queue/${id}/reorder`, {
        method: 'POST',
        clinicId: clinic.id,
        body: { manualOrderOffset: offset, expectedVersion, reason: 'Manual desk queue adjustment' },
      }),
    onSuccess: async () => {
      toast.success('Queue order adjusted')
      await queue.refetch()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const setSessionStatus = useMutation({
    mutationFn: (payload: { branchId: string; doctorId: string; status: QueueSessionStatus }) =>
      api('/queue/sessions/status', { method: 'POST', clinicId: clinic.id, body: { ...payload, date } }),
    onSuccess: async (_res, vars) => {
      toast.success(`Queue marked ${vars.status.toLowerCase()}`)
      await queue.refetch()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const issueLink = useMutation({
    mutationFn: (id: string) =>
      api<{ tokenCode: string; path: string }>(`/patient-queue/${id}/tracking-link`, { method: 'POST', clinicId: clinic.id }),
    onSuccess: (res) => {
      setTrackingModal({ title: `Token ${res.tokenCode} — Mera Number`, path: res.path })
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const createWalkIn = useMutation({
    mutationFn: () =>
      api<{ queueEntry: { tokenCode: string; trackingPath: string | null } | null }>('/appointments/walk-in', {
        method: 'POST',
        clinicId: clinic.id,
        body: {
          branchId: wiBranch || branches.data?.[0]?.id,
          doctorId: wiDoctor || doctors.data?.items?.[0]?.id,
          patientName: wiName.trim(),
          patientPhone: wiPhone.trim() || undefined,
          priority: wiPriority,
          allowSharedPhone: wiShared,
          autoCheckIn: true,
        },
      }),
    onSuccess: async (res) => {
      setWalkInOpen(false)
      setWiName('')
      setWiPhone('')
      setWiPriority('NORMAL')
      setWiShared(false)
      toast.success(`Token ${res.queueEntry?.tokenCode ?? ''} issued`)
      if (res.queueEntry?.trackingPath) {
        setTrackingModal({ title: `Token ${res.queueEntry.tokenCode} — Mera Number`, path: res.queueEntry.trackingPath })
      }
      await queue.refetch()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const assignToken = useMutation({
    mutationFn: (appointmentId: string) =>
      api<{ queueEntry: { tokenCode: string; trackingPath: string | null } }>(`/appointments/${appointmentId}/check-in`, {
        method: 'POST',
        clinicId: clinic.id,
        body: { method: 'RECEPTION', allowLate: true },
      }),
    onSuccess: async (res) => {
      toast.success(`Assigned token ${res.queueEntry.tokenCode}`)
      await Promise.all([queue.refetch(), eligible.refetch()])
      if (res.queueEntry.trackingPath) {
        setTrackingModal({ title: `Token ${res.queueEntry.tokenCode} — Mera Number`, path: res.queueEntry.trackingPath })
      }
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const branchOptions = Object.fromEntries((branches.data ?? []).map((b) => [b.id, b.name]))
  const doctorOptions = Object.fromEntries((doctors.data?.items ?? []).map((d) => [d.id, d.displayName]))

  const effectiveBranchList = branches.data ?? []
  const effectiveDoctorList = doctors.data?.items ?? []

  return (
    <div className="space-y-5">
      <PageHeader
        title="Token & live queue"
        note={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>Manage daily clinic tokens, call order, and patient wait estimates.</span>
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold',
                streamState === 'live' ? 'bg-ok text-ok-foreground' : 'bg-pending text-pending-foreground',
              )}
            >
              <Radio className="size-3" aria-hidden />
              {streamState === 'live' ? 'Live' : streamState === 'reconnecting' ? 'Reconnecting' : 'Polling (5s)'}
            </span>
          </span>
        }
      >
        {canManage && (
          <>
            <Button onClick={() => {
              if (!wiBranch && effectiveBranchList[0]) setWiBranch(effectiveBranchList[0].id)
              if (!wiDoctor && effectiveDoctorList[0]) setWiDoctor(effectiveDoctorList[0].id)
              setWalkInOpen(true)
            }}>
              <UserPlus aria-hidden />
              Walk-in token
            </Button>
            <Button variant="outline" onClick={() => setAssignOpen(true)}>
              <TicketCheck aria-hidden />
              Assign to appointment
            </Button>
          </>
        )}
        <Button asChild variant="outline">
          <Link to={`${base}/queue/summary`}>
            <BarChart3 aria-hidden />
            Aaj Ka Hisaab
          </Link>
        </Button>
        <Button asChild variant="outline">
          <Link to={`${base}/settings/queue`}>
            {clinic.can('clinic:update') ? <Tv aria-hidden /> : <Settings2 aria-hidden />}
            Queue settings
          </Link>
        </Button>
        <Button variant="ghost" size="icon" aria-label="Refresh queue" onClick={() => void queue.refetch()}>
          <RefreshCw className="size-4" aria-hidden />
        </Button>
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2.5">
        <Input
          type="search"
          aria-label="Search tokens, patients, or appointment numbers"
          placeholder="Search token, patient, or #…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-56"
        />
        <Input type="date" aria-label="Queue date" value={date} onChange={(e) => setDate(e.target.value)} className="w-40" />
        {Object.keys(branchOptions).length > 1 && (
          <Filter label="Branch" all="All branches" options={branchOptions} value={branchId} onChange={setBranchId} />
        )}
        {clinic.can('doctor:read-all') && (
          <Filter label="Doctor" all="All doctors" options={doctorOptions} value={doctorId} onChange={setDoctorId} />
        )}
        <Filter
          label="Status"
          all="All statuses"
          options={{
            WAITING: 'Waiting',
            CALLED: 'Called',
            IN_CONSULTATION: 'In consultation',
            SKIPPED: 'Skipped',
            COMPLETED: 'Completed',
            CANCELLED: 'Cancelled',
            NO_SHOW: 'No-show',
          }}
          value={statusFilter}
          onChange={setStatusFilter}
        />
        <Filter
          label="Priority"
          all="All priorities"
          options={{ NORMAL: 'Normal', PRIORITY: 'Priority', EMERGENCY: 'Emergency' }}
          value={priority}
          onChange={setPriority}
        />
      </div>

      <Loaded query={queue}>
        {(data) => {
          if (data.items.length === 0) {
            return (
              <EmptyState art="calendar" title="No tokens in this queue">
                Generate a walk-in token or assign a token to a confirmed appointment to start calling patients.
              </EmptyState>
            )
          }
          const byDoctor = new Map<string, { doctorId: string; displayName: string; branchId: string; branchName: string; sessionStatus: QueueSessionStatus; room: string | null; rows: QueueRow[] }>()
          for (const row of data.items) {
            const key = `${row.branch.id}:${row.doctor.id}`
            const bucket = byDoctor.get(key) ?? {
              doctorId: row.doctor.id,
              displayName: row.doctor.displayName,
              branchId: row.branch.id,
              branchName: row.branch.name,
              sessionStatus: row.sessionStatus,
              room: row.consultationRoom,
              rows: [],
            }
            bucket.rows.push(row)
            byDoctor.set(key, bucket)
          }

          const groups = Array.from(byDoctor.values())
          return (
            <div className={cn('grid gap-5', groups.length > 1 ? 'xl:grid-cols-2' : 'max-w-4xl')}>
              {groups.map((group) => {
                const current = group.rows.find((r) => r.status === 'IN_CONSULTATION' || r.status === 'CALLED')
                const waiting = group.rows.filter((r) => r.status === 'WAITING' || r.status === 'CHECKED_IN')
                return (
                  <Panel
                    key={`${group.branchId}:${group.doctorId}`}
                    title={`${group.displayName} — ${group.branchName}${group.room ? ` · ${group.room}` : ''}`}
                    action={
                      <div className="flex flex-wrap items-center gap-1.5">
                        {canOperate && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setSessionStatus.mutate({
                                branchId: group.branchId,
                                doctorId: group.doctorId,
                                status: group.sessionStatus === 'OPEN' ? 'PAUSED' : 'OPEN',
                              })
                            }
                          >
                            {group.sessionStatus === 'OPEN' ? 'Pause' : 'Reopen'}
                          </Button>
                        )}
                        {canOperate && waiting.length > 0 && group.sessionStatus === 'OPEN' && (
                          <Button
                            size="sm"
                            disabled={callNext.isPending}
                            onClick={() => callNext.mutate({ branchId: group.branchId, doctorId: group.doctorId })}
                          >
                            <Megaphone aria-hidden />
                            Call next ({waiting.length})
                          </Button>
                        )}
                      </div>
                    }
                  >
                    <div className="divide-y divide-border">
                      {current && (
                        <m.div layout className="bg-ok/30 p-4">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-heading text-2xl font-extrabold text-navy tabular-nums dark:text-white">{current.tokenCode}</span>
                                <Link to={`${base}/appointments/${current.appointment.id}`} className="font-semibold text-primary hover:underline">
                                  {current.patient.fullName}
                                </Link>
                                <StatusBadge tone={QUEUE_STATUS_TONE[current.status]}>{queueStatusLabel(current.status)}</StatusBadge>
                                {current.appointment.isWalkIn && <Chip tone="bg-secondary text-secondary-foreground">Walk-in</Chip>}
                                {current.recallCount > 0 && <Chip tone="bg-pending text-pending-foreground">Recall ×{current.recallCount}</Chip>}
                              </div>
                              <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                                Arrived {formatClock(current.arrivalAt, data.timezone)} · Wait {formatMinutes(current.waitingMinutes)}
                              </p>
                            </div>
                            {canOperate && (
                              <div className="flex flex-wrap gap-1.5">
                                {current.status === 'CALLED' && (
                                  <>
                                    <Button size="sm" onClick={() => act.mutate({ id: current.id, action: 'start-consultation', expectedVersion: current.version })}>
                                      <Play aria-hidden />
                                      Start
                                    </Button>
                                    <Button size="sm" variant="outline" onClick={() => act.mutate({ id: current.id, action: 'recall', expectedVersion: current.version })}>
                                      <Megaphone aria-hidden />
                                      Re-call
                                    </Button>
                                    <Button size="sm" variant="outline" onClick={() => act.mutate({ id: current.id, action: 'skip', expectedVersion: current.version, reason: 'No immediate response' })}>
                                      <SkipForward aria-hidden />
                                      Skip
                                    </Button>
                                  </>
                                )}
                                {current.status === 'IN_CONSULTATION' && (
                                  <Button size="sm" onClick={() => act.mutate({ id: current.id, action: 'complete', expectedVersion: current.version })}>
                                    <CheckCircle2 aria-hidden />
                                    Complete
                                  </Button>
                                )}
                                <Button size="sm" variant="outline" aria-label="Return to waiting" onClick={() => act.mutate({ id: current.id, action: 'return-to-waiting', expectedVersion: current.version })}>
                                  <RotateCcw aria-hidden />
                                </Button>
                              </div>
                            )}
                          </div>
                        </m.div>
                      )}

                      <AnimatePresence initial={false}>
                        {group.rows.filter((r) => r.id !== current?.id).map((row) => (
                          <m.div key={row.id} {...listItem} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-heading text-base font-bold tabular-nums">{row.tokenCode}</span>
                                <Link to={`${base}/appointments/${row.appointment.id}`} className="font-medium text-primary hover:underline">
                                  {row.patient.fullName}
                                </Link>
                                <Chip tone={PRIO_TONE[row.priority]}>{row.priority}</Chip>
                                {row.appointment.isWalkIn && <Chip tone="bg-secondary text-secondary-foreground">Walk-in</Chip>}
                                <StatusBadge tone={QUEUE_STATUS_TONE[row.status]}>{queueStatusLabel(row.status)}</StatusBadge>
                              </div>
                              <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                                Arrived {formatClock(row.arrivalAt, data.timezone)} · Wait {formatMinutes(row.waitingMinutes)}
                                {row.patientsAhead !== null && ` · ${row.patientsAhead} ahead`}
                                {row.estimatedWait && (
                                  <span>
                                    {' · '}Est. {formatMinutes(row.estimatedWait.estimatedWaitMinutes)}
                                    {row.estimatedWait.basis === 'OBSERVED' ? ' (observed)' : ''}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1">
                              {canManage && row.status === 'WAITING' && (
                                <>
                                  <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    aria-label={`Move ${row.tokenCode} earlier`}
                                    onClick={() => reorder.mutate({ id: row.id, offset: row.manualOrderOffset - 1, expectedVersion: row.version })}
                                  >
                                    <ArrowUp className="size-3.5" aria-hidden />
                                  </Button>
                                  <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    aria-label={`Move ${row.tokenCode} later`}
                                    onClick={() => reorder.mutate({ id: row.id, offset: row.manualOrderOffset + 1, expectedVersion: row.version })}
                                  >
                                    <ArrowDown className="size-3.5" aria-hidden />
                                  </Button>
                                </>
                              )}
                              {canOperate && (row.status === 'WAITING' || row.status === 'SKIPPED') && (
                                <Button size="sm" variant="outline" onClick={() => act.mutate({ id: row.id, action: row.status === 'SKIPPED' ? 'recall' : 'call', expectedVersion: row.version })}>
                                  {row.status === 'SKIPPED' ? 'Re-call' : 'Call'}
                                </Button>
                              )}
                              {canOperate && row.status === 'WAITING' && (
                                <>
                                  <Button size="icon-sm" variant="ghost" aria-label={`Skip ${row.tokenCode}`} onClick={() => act.mutate({ id: row.id, action: 'skip', expectedVersion: row.version, reason: 'Patient not present' })}>
                                    <SkipForward className="size-3.5" aria-hidden />
                                  </Button>
                                  <Button size="icon-sm" variant="ghost" aria-label={`Cancel ${row.tokenCode}`} onClick={() => act.mutate({ id: row.id, action: 'cancel', expectedVersion: row.version, reason: 'Cancelled at reception' })}>
                                    <XCircle className="size-3.5" aria-hidden />
                                  </Button>
                                </>
                              )}
                              {canManage && (
                                <Button size="icon-sm" variant="ghost" aria-label={`Tracking link for ${row.tokenCode}`} onClick={() => issueLink.mutate(row.id)}>
                                  <QrCode className="size-3.5" aria-hidden />
                                </Button>
                              )}
                              <Button size="icon-sm" variant="ghost" aria-label={`History for ${row.tokenCode}`} onClick={() => setHistoryRow(row)}>
                                <History className="size-3.5" aria-hidden />
                              </Button>
                            </div>
                          </m.div>
                        ))}
                      </AnimatePresence>
                    </div>
                  </Panel>
                )
              })}
            </div>
          )
        }}
      </Loaded>

      {/* Generate Walk-in Token Dialog */}
      <Dialog open={walkInOpen} onOpenChange={setWalkInOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Generate walk-in token</DialogTitle>
            <DialogDescription>Registers the walk-in through DocDin scheduling and issues a live queue token with a Mera Number link.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3.5">
            {effectiveBranchList.length > 1 && (
              <div className="grid gap-1.5">
                <Label htmlFor="wi-branch">Branch</Label>
                <Select value={wiBranch} onValueChange={setWiBranch}>
                  <SelectTrigger id="wi-branch"><SelectValue placeholder="Select branch" /></SelectTrigger>
                  <SelectContent>
                    {effectiveBranchList.map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="wi-doctor">Doctor</Label>
              <Select value={wiDoctor} onValueChange={setWiDoctor}>
                <SelectTrigger id="wi-doctor"><SelectValue placeholder="Select doctor" /></SelectTrigger>
                <SelectContent>
                  {effectiveDoctorList.map((d) => <SelectItem key={d.id} value={d.id}>{d.displayName}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="wi-name">Patient full name</Label>
              <Input id="wi-name" value={wiName} onChange={(e) => setWiName(e.target.value)} placeholder="e.g. Rajesh Kumar" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="wi-phone">Mobile number (optional)</Label>
              <Input id="wi-phone" value={wiPhone} onChange={(e) => setWiPhone(e.target.value)} placeholder="+91 98765 43210" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="wi-priority">Priority</Label>
              <Select value={wiPriority} onValueChange={(v) => setWiPriority(v as QueuePriority)}>
                <SelectTrigger id="wi-priority"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="NORMAL">Normal</SelectItem>
                  <SelectItem value="PRIORITY">Priority</SelectItem>
                  <SelectItem value="EMERGENCY">Emergency</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input type="checkbox" checked={wiShared} onChange={(e) => setWiShared(e.target.checked)} />
              Allow shared family mobile number (creates separate patient record)
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setWalkInOpen(false)}>Cancel</Button>
            <Button
              disabled={createWalkIn.isPending || !wiName.trim()}
              onClick={() => createWalkIn.mutate()}
            >
              <Plus aria-hidden />
              Issue token
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Assign Token to Existing Confirmed Appointment Dialog */}
      <Dialog open={assignOpen} onOpenChange={setAssignOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Assign token to confirmed appointment</DialogTitle>
            <DialogDescription>Confirmed appointments for {date} without an active queue token.</DialogDescription>
          </DialogHeader>
          <Loaded query={eligible}>
            {(res) => res.items.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">All confirmed appointments for this day already have tokens (or none are scheduled).</p>
            ) : (
              <ul className="max-h-80 divide-y divide-border overflow-y-auto">
                {res.items.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium text-foreground">{a.patient.fullName}</p>
                      <p className="text-xs text-muted-foreground">
                        {a.doctor.displayName} · {a.branch.name} · {formatClock(a.startsAt, clinic.timezone)}
                      </p>
                    </div>
                    <Button size="sm" disabled={assignToken.isPending} onClick={() => assignToken.mutate(a.id)}>
                      Issue token
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Loaded>
        </DialogContent>
      </Dialog>

      {/* Token Audit History Dialog */}
      <Dialog open={Boolean(historyRow)} onOpenChange={(o) => !o && setHistoryRow(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Token {historyRow?.tokenCode} history</DialogTitle>
            <DialogDescription>Immutable audit log of status, recall, priority, and order updates.</DialogDescription>
          </DialogHeader>
          <Loaded query={history}>
            {(rows) => (
              <ul className="max-h-80 divide-y divide-border overflow-y-auto text-sm">
                {rows.map((h) => (
                  <li key={h.id} className="py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground">{h.action.replace('queue.', '').replaceAll('_', ' ')}</span>
                      <span className="text-xs text-muted-foreground tabular-nums">{formatClock(h.createdAt, clinic.timezone)}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {h.fromStatus ? `${h.fromStatus} → ${h.toStatus}` : h.toStatus}
                      {h.actorName ? ` · ${h.actorName}` : ''}
                    </p>
                    {h.reason && <p className="mt-0.5 text-xs text-foreground/80">{h.reason}</p>}
                  </li>
                ))}
              </ul>
            )}
          </Loaded>
        </DialogContent>
      </Dialog>

      <QrLinkDialog
        open={Boolean(trackingModal)}
        onClose={() => setTrackingModal(null)}
        title={trackingModal?.title ?? ''}
        path={trackingModal?.path ?? null}
      />
    </div>
  )
}

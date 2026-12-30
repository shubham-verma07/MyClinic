import { useMutation, useQuery } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { appointmentErrorMessage } from '@/components/appointment-dialogs'
import { EmptyState, Filter, Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs } from '@/components/ui/tabs'
import { api, query } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { useClinic } from '@/lib/session'
import type { Page } from '@/lib/types'

interface NoShowReviewItem {
  id: string
  appointmentId: string
  status: string
  reason: string | null
  notes: string | null
  eligibleAt: string
  gracePeriodMinutes: number
  reviewedAt: string | null
  timezone: string
  appointment: {
    id: string
    appointmentNumber: string
    startsAt: string
    status: string
    patientName: string
    patientPhoneMasked: string | null
    branch: { id: string; name: string }
    doctor: { id: string; displayName: string }
    checkedInAt: string | null
    isLate: boolean
  }
}

interface NoShowAnalytics {
  totals: {
    eligibleAppointments: number
    confirmedNoShows: number
    excusedAbsences: number
    lateArrivals: number
    noShowRatePercent: number
  }
  byDoctor: { doctorId: string; displayName: string; eligible: number; confirmedNoShows: number; excused: number; lateArrivals: number; noShowRatePercent: number }[]
  byBranch: { branchId: string; name: string; eligible: number; confirmedNoShows: number; excused: number; lateArrivals: number; noShowRatePercent: number }[]
}

const NS_TONE: Record<string, 'good' | 'waiting' | 'off' | 'alert'> = {
  ELIGIBLE_FOR_REVIEW: 'waiting',
  PENDING_REVIEW: 'waiting',
  CONFIRMED_NO_SHOW: 'alert',
  EXCUSED_ABSENCE: 'good',
  LATE_ARRIVAL: 'good',
  CANCELLED_BEFORE_DEADLINE: 'off',
}

export function NoShowsPage() {
  const clinic = useClinic()
  const base = `/c/${clinic.id}`
  const [status, setStatus] = useState('')
  const [tab, setTab] = useState<'reviews' | 'analytics'>('reviews')
  const [confirmTarget, setConfirmTarget] = useState<NoShowReviewItem | null>(null)
  const [excuseTarget, setExcuseTarget] = useState<NoShowReviewItem | null>(null)
  const [reason, setReason] = useState<'DID_NOT_ARRIVE' | 'UNREACHABLE' | 'ARRIVED_LATE' | 'OTHER'>('DID_NOT_ARRIVE')
  const [notes, setNotes] = useState('')

  const reviews = useQuery({
    queryKey: ['clinic', clinic.id, 'no-show-reviews', status],
    queryFn: () => api<Page<NoShowReviewItem>>(`/no-show/reviews${query({ status: status || undefined, pageSize: 50 })}`, { clinicId: clinic.id }),
  })
  const analytics = useQuery({
    queryKey: ['clinic', clinic.id, 'no-show-analytics'],
    queryFn: () => api<NoShowAnalytics>('/no-show/analytics', { clinicId: clinic.id }),
  })

  const confirm = useMutation({
    mutationFn: () => api(`/appointments/${confirmTarget!.appointmentId}/no-show/confirm`, {
      method: 'POST',
      clinicId: clinic.id,
      body: { reason, notes: notes.trim() || undefined },
    }),
    onSuccess: async () => {
      toast.success('No-show confirmed')
      setConfirmTarget(null)
      setNotes('')
      await Promise.all([reviews.refetch(), analytics.refetch()])
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const excuse = useMutation({
    mutationFn: () => api(`/appointments/${excuseTarget!.appointmentId}/no-show/excuse`, {
      method: 'POST',
      clinicId: clinic.id,
      body: { notes: notes.trim() },
    }),
    onSuccess: async () => {
      toast.success('Absence marked as excused')
      setExcuseTarget(null)
      setNotes('')
      await Promise.all([reviews.refetch(), analytics.refetch()])
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  return (
    <div className="space-y-5">
      <PageHeader
        title="No-show review"
        note="Review overdue appointments past the clinic grace period. Excused absences are excluded from confirmed no-show rates."
      />

      <Tabs
        value={tab}
        onChange={(v) => setTab(v as 'reviews' | 'analytics')}
        label="No-show views"
        items={[
          { value: 'reviews', label: 'Review queue' },
          { value: 'analytics', label: 'Analytics' },
        ]}
      />

      {tab === 'reviews' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <Filter
              label="Status"
              all="All statuses"
              options={{
                ELIGIBLE_FOR_REVIEW: 'Eligible for review',
                PENDING_REVIEW: 'Pending review',
                CONFIRMED_NO_SHOW: 'Confirmed no-show',
                EXCUSED_ABSENCE: 'Excused absence',
                LATE_ARRIVAL: 'Late arrival',
                CANCELLED_BEFORE_DEADLINE: 'Cancelled',
              }}
              value={status}
              onChange={setStatus}
            />
          </div>
          <Loaded query={reviews}>
            {(data) => data.items.length === 0 ? (
              <EmptyState art="allClear" title="No no-show reviews">
                Overdue confirmed appointments appear here after the configured grace period.
              </EmptyState>
            ) : (
              <Panel>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Appointment</TableHead>
                        <TableHead>Patient</TableHead>
                        <TableHead>Doctor &amp; branch</TableHead>
                        <TableHead>Grace elapsed</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.items.map((r) => (
                        <TableRow key={r.id}>
                          <TableCell>
                            <Link to={`${base}/appointments/${r.appointmentId}`} className="font-medium text-primary hover:underline">
                              {r.appointment.appointmentNumber}
                            </Link>
                            <div className="text-xs text-muted-foreground tabular-nums">{formatDateTime(r.appointment.startsAt, r.timezone)}</div>
                          </TableCell>
                          <TableCell>
                            <div className="font-medium">{r.appointment.patientName}</div>
                            <div className="text-xs text-muted-foreground tabular-nums">{r.appointment.patientPhoneMasked ?? 'No phone'}</div>
                          </TableCell>
                          <TableCell>
                            <div>{r.appointment.doctor.displayName}</div>
                            <div className="text-xs text-muted-foreground">{r.appointment.branch.name}</div>
                          </TableCell>
                          <TableCell className="tabular-nums text-xs text-muted-foreground">
                            {formatDateTime(r.eligibleAt, r.timezone)} ({r.gracePeriodMinutes}m grace)
                          </TableCell>
                          <TableCell>
                            <StatusBadge tone={NS_TONE[r.status] ?? 'off'}>{r.status.replaceAll('_', ' ')}</StatusBadge>
                          </TableCell>
                          <TableCell className="text-right">
                            {['ELIGIBLE_FOR_REVIEW', 'PENDING_REVIEW'].includes(r.status) && !r.appointment.checkedInAt && (
                              <div className="flex justify-end gap-1.5">
                                <Button size="sm" variant="outline" onClick={() => { setNotes(''); setExcuseTarget(r) }}>
                                  <Check aria-hidden />
                                  Excuse
                                </Button>
                                <Button size="sm" variant="destructive" onClick={() => { setReason('DID_NOT_ARRIVE'); setNotes(''); setConfirmTarget(r) }}>
                                  Confirm no-show
                                </Button>
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </Panel>
            )}
          </Loaded>
        </div>
      ) : (
        <div className="space-y-4">
          <Loaded query={analytics}>
            {(a) => (
              <div className="space-y-4">
                <Panel className="overflow-hidden">
                  <dl className="grid grid-cols-2 gap-px bg-border sm:grid-cols-5">
                    <div className="bg-card p-4"><dt className="text-xs text-muted-foreground">Eligible appointments</dt><dd className="mt-1 font-heading text-2xl font-bold tabular-nums">{a.totals.eligibleAppointments}</dd></div>
                    <div className="bg-card p-4"><dt className="text-xs text-muted-foreground">Confirmed no-shows</dt><dd className="mt-1 font-heading text-2xl font-bold tabular-nums">{a.totals.confirmedNoShows}</dd></div>
                    <div className="bg-card p-4"><dt className="text-xs text-muted-foreground">Excused absences</dt><dd className="mt-1 font-heading text-2xl font-bold tabular-nums">{a.totals.excusedAbsences}</dd></div>
                    <div className="bg-card p-4"><dt className="text-xs text-muted-foreground">Late arrivals</dt><dd className="mt-1 font-heading text-2xl font-bold tabular-nums">{a.totals.lateArrivals}</dd></div>
                    <div className="bg-card p-4"><dt className="text-xs text-muted-foreground">No-show rate</dt><dd className="mt-1 font-heading text-2xl font-bold tabular-nums">{a.totals.noShowRatePercent}%</dd></div>
                  </dl>
                </Panel>
                <div className="grid gap-4 lg:grid-cols-2">
                  <Panel title="By doctor">
                    <Table>
                      <TableHeader><TableRow><TableHead>Doctor</TableHead><TableHead>Eligible</TableHead><TableHead>No-shows</TableHead><TableHead>Excused</TableHead><TableHead>Rate</TableHead></TableRow></TableHeader>
                      <TableBody>
                        {a.byDoctor.map((d) => (
                          <TableRow key={d.doctorId}><TableCell>{d.displayName}</TableCell><TableCell className="tabular-nums">{d.eligible}</TableCell><TableCell className="tabular-nums">{d.confirmedNoShows}</TableCell><TableCell className="tabular-nums">{d.excused}</TableCell><TableCell className="tabular-nums">{d.noShowRatePercent}%</TableCell></TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </Panel>
                  <Panel title="By branch">
                    <Table>
                      <TableHeader><TableRow><TableHead>Branch</TableHead><TableHead>Eligible</TableHead><TableHead>No-shows</TableHead><TableHead>Excused</TableHead><TableHead>Rate</TableHead></TableRow></TableHeader>
                      <TableBody>
                        {a.byBranch.map((b) => (
                          <TableRow key={b.branchId}><TableCell>{b.name}</TableCell><TableCell className="tabular-nums">{b.eligible}</TableCell><TableCell className="tabular-nums">{b.confirmedNoShows}</TableCell><TableCell className="tabular-nums">{b.excused}</TableCell><TableCell className="tabular-nums">{b.noShowRatePercent}%</TableCell></TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </Panel>
                </div>
              </div>
            )}
          </Loaded>
        </div>
      )}

      <Dialog open={Boolean(confirmTarget)} onOpenChange={() => setConfirmTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm no-show</DialogTitle>
            <DialogDescription>Marks the appointment as NO_SHOW and queues a polite, consent-checked follow-up message.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            <div className="grid gap-1.5">
              <Label htmlFor="ns-reason">Reason</Label>
              <select id="ns-reason" className="h-9 rounded-md border bg-background px-2 text-sm" value={reason} onChange={(e) => setReason(e.target.value as typeof reason)}>
                <option value="DID_NOT_ARRIVE">Patient did not arrive</option>
                <option value="UNREACHABLE">Patient could not be contacted</option>
                <option value="ARRIVED_LATE">Arrived after permitted window</option>
                <option value="OTHER">Other</option>
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="ns-notes">Internal notes (optional)</Label>
              <Input id="ns-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmTarget(null)}>Cancel</Button>
            <Button variant="destructive" disabled={confirm.isPending} onClick={() => confirm.mutate()}>Confirm no-show</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(excuseTarget)} onOpenChange={() => setExcuseTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Excuse absence</DialogTitle>
            <DialogDescription>Excused absences are excluded from confirmed no-show rate analytics.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5 py-2">
            <Label htmlFor="ex-notes">Reason for excusing absence</Label>
            <Input id="ex-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="Required (min 3 characters)" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setExcuseTarget(null)}>Cancel</Button>
            <Button disabled={notes.trim().length < 3 || excuse.isPending} onClick={() => excuse.mutate()}>Mark excused</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

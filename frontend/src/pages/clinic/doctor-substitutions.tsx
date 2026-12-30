import { useMutation, useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { appointmentErrorMessage } from '@/components/appointment-dialogs'
import { Chip, EmptyState, Filter, Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api, query } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { doctorNamesQuery } from '@/lib/schedule'
import { useClinic } from '@/lib/session'

interface AffectedAppointment {
  id: string
  appointmentNumber: string
  status: string
  startsAt: string
  endsAt: string
  branch: { id: string; name: string }
  patient: { id: string; fullName: string; phoneMasked: string | null }
  latestSubstitution: { id: string; status: string; proposedDoctorId: string } | null
}

interface AffectedResponse {
  doctor: { id: string; displayName: string; specialization: string | null }
  affectedCount: number
  pendingReassignment: number
  items: AffectedAppointment[]
}

interface SubstituteSuggestion {
  doctorId: string
  displayName: string
  specialization: string | null
  sameSpecialty: boolean
  availableAtSameTime: boolean
  conflictReason: string | null
}

interface SubRequestRow {
  id: string
  status: string
  reason: string
  createdAt: string
  appointment: { id: string; appointmentNumber: string; status: string }
  patient: { id: string; fullName: string }
  branch: { id: string; name: string }
  originalDoctor: { id: string; membership: { displayName: string } }
  proposedDoctor: { id: string; membership: { displayName: string } }
}

const SUB_TONE: Record<string, 'good' | 'waiting' | 'off' | 'alert'> = {
  PENDING_PATIENT_APPROVAL: 'waiting',
  ACCEPTED: 'good',
  AUTO_APPLIED: 'good',
  REJECTED: 'alert',
  EXPIRED: 'off',
  CANCELLED: 'off',
}

export function DoctorSubstitutionsPage() {
  const clinic = useClinic()
  const [doctorId, setDoctorId] = useState('')
  const [from, setFrom] = useState(new Date().toISOString().slice(0, 10))
  const [to, setTo] = useState(new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10))
  const [targetAppt, setTargetAppt] = useState<AffectedAppointment | null>(null)
  const [selectedSubId, setSelectedSubId] = useState('')
  const [reason, setReason] = useState('Doctor unavailable')

  const doctors = useQuery({ ...doctorNamesQuery(clinic.id), enabled: clinic.can('doctor:read-all') })
  const activeDoctorId = doctorId || doctors.data?.items[0]?.id || ''

  const affected = useQuery({
    queryKey: ['clinic', clinic.id, 'sub-affected', activeDoctorId, from, to],
    enabled: Boolean(activeDoctorId),
    queryFn: () => api<AffectedResponse>(`/doctor-substitutions/affected${query({ doctorId: activeDoctorId, from, to })}`, { clinicId: clinic.id }),
  })

  const requests = useQuery({
    queryKey: ['clinic', clinic.id, 'sub-requests'],
    queryFn: () => api<SubRequestRow[]>('/doctor-substitutions', { clinicId: clinic.id }),
  })

  const suggestions = useQuery({
    queryKey: ['clinic', clinic.id, 'sub-suggest', targetAppt?.id],
    enabled: Boolean(targetAppt),
    queryFn: () => api<{ substitutes: SubstituteSuggestion[] }>(`/doctor-substitutions/appointments/${targetAppt!.id}/suggest`, { clinicId: clinic.id }),
  })

  const submit = useMutation({
    mutationFn: () => api('/doctor-substitutions', {
      method: 'POST',
      clinicId: clinic.id,
      body: {
        appointmentId: targetAppt!.id,
        proposedDoctorId: selectedSubId,
        reason: reason.trim(),
      },
    }),
    onSuccess: async () => {
      toast.success('Substitution request created and queued for patient approval')
      setTargetAppt(null)
      setSelectedSubId('')
      await Promise.all([affected.refetch(), requests.refetch()])
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const respond = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'accept' | 'reject' }) =>
      api(`/doctor-substitutions/${id}/${action}`, { method: 'POST', clinicId: clinic.id }),
    onSuccess: async () => {
      toast.success('Substitution updated')
      await Promise.all([affected.refetch(), requests.refetch()])
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const doctorOptions = Object.fromEntries((doctors.data?.items ?? []).map((d) => [d.id, d.displayName]))

  return (
    <div className="space-y-5">
      <PageHeader
        title="Doctor substitutions"
        note="Find appointments affected by doctor unavailability, validate substitutes, and obtain patient approval."
      >
        <Button variant="outline" onClick={() => void Promise.all([affected.refetch(), requests.refetch()])}>
          <RefreshCw aria-hidden />
          Refresh
        </Button>
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2.5">
        <Filter label="Doctor" all="Select doctor" options={doctorOptions} value={activeDoctorId} onChange={setDoctorId} />
        <Input type="date" aria-label="From date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" />
        <Input type="date" aria-label="To date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" />
      </div>

      <Loaded query={affected}>
        {(data) => (
          <Panel title={`${data.doctor.displayName} — ${data.affectedCount} affected (${data.pendingReassignment} pending)`}>
            {data.items.length === 0 ? (
              <div className="p-6 text-sm text-muted-foreground">No active appointments found in this window.</div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Appointment</TableHead><TableHead>Patient</TableHead><TableHead>Branch</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Action</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {data.items.map((a) => (
                    <TableRow key={a.id}>
                      <TableCell>
                        <div className="font-medium">{a.appointmentNumber}</div>
                        <div className="text-xs text-muted-foreground tabular-nums">{formatDateTime(a.startsAt, clinic.timezone)}</div>
                      </TableCell>
                      <TableCell>{a.patient.fullName}</TableCell>
                      <TableCell>{a.branch.name}</TableCell>
                      <TableCell><StatusBadge tone="waiting">{a.latestSubstitution ? a.latestSubstitution.status.replaceAll('_', ' ') : a.status}</StatusBadge></TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" variant="outline" onClick={() => { setSelectedSubId(''); setTargetAppt(a) }}>
                          Suggest substitute
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Panel>
        )}
      </Loaded>

      <Loaded query={requests}>
        {(rows) => rows.length === 0 ? (
          <EmptyState art="allClear" title="No substitution history yet">
            Proposed doctor substitutions and patient approvals appear here.
          </EmptyState>
        ) : (
          <Panel title="Substitution requests">
            <Table>
              <TableHeader><TableRow><TableHead>Appointment</TableHead><TableHead>Original → Proposed</TableHead><TableHead>Reason</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>{r.appointment.appointmentNumber}<div className="text-xs text-muted-foreground">{r.patient.fullName}</div></TableCell>
                    <TableCell>{r.originalDoctor.membership.displayName} → <strong>{r.proposedDoctor.membership.displayName}</strong></TableCell>
                    <TableCell className="text-sm">{r.reason}</TableCell>
                    <TableCell><StatusBadge tone={SUB_TONE[r.status] ?? 'off'}>{r.status.replaceAll('_', ' ')}</StatusBadge></TableCell>
                    <TableCell className="text-right">
                      {r.status === 'PENDING_PATIENT_APPROVAL' && (
                        <div className="flex justify-end gap-1.5">
                          <Button size="sm" onClick={() => respond.mutate({ id: r.id, action: 'accept' })}>Accept</Button>
                          <Button size="sm" variant="outline" onClick={() => respond.mutate({ id: r.id, action: 'reject' })}>Reject</Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
        )}
      </Loaded>

      <Dialog open={Boolean(targetAppt)} onOpenChange={() => setTargetAppt(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Select substitute doctor</DialogTitle>
            <DialogDescription>Only active doctors assigned to {targetAppt?.branch.name} are shown with live conflict checks.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <Loaded query={suggestions}>
              {(s) => (
                <div className="max-h-56 divide-y overflow-y-auto rounded-md border">
                  {s.substitutes.map((doc) => (
                    <button
                      key={doc.doctorId}
                      type="button"
                      disabled={!doc.availableAtSameTime}
                      onClick={() => setSelectedSubId(doc.doctorId)}
                      className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm disabled:opacity-50 ${selectedSubId === doc.doctorId ? 'bg-accent font-medium' : 'hover:bg-accent/50'}`}
                    >
                      <div>
                        <div>{doc.displayName}</div>
                        <div className="text-xs text-muted-foreground">{doc.specialization ?? 'General'}{doc.sameSpecialty ? ' · Same specialty' : ''}</div>
                      </div>
                      <Chip tone={doc.availableAtSameTime ? 'bg-ok text-ok-foreground' : 'bg-alert text-alert-foreground'}>
                        {doc.availableAtSameTime ? 'Available' : 'Conflict'}
                      </Chip>
                    </button>
                  ))}
                </div>
              )}
            </Loaded>
            <div className="grid gap-1.5">
              <Label htmlFor="sub-reason">Reason</Label>
              <Input id="sub-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={240} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTargetAppt(null)}>Cancel</Button>
            <Button disabled={!selectedSubId || reason.trim().length < 3 || submit.isPending} onClick={() => submit.mutate()}>Send substitution request</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

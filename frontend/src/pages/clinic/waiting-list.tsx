import { useMutation, useQuery } from '@tanstack/react-query'
import { Pause, Play, Plus, Send, XCircle } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { appointmentErrorMessage } from '@/components/appointment-dialogs'
import { Chip, EmptyState, Filter, Loaded, PageHeader, Panel, SearchBox, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api, query } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { doctorNamesQuery } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import { branchesQuery } from '@/pages/clinic/branches'
import type { Page, PatientSearchItem } from '@/lib/types'

interface WaitlistOfferItem {
  id: string
  status: string
  slotStartsAt: string
  slotEndsAt: string
  offeredAt: string
  expiresAt: string
  appointmentId: string | null
}

interface WaitlistItem {
  id: string
  status: string
  priority: 'NORMAL' | 'PRIORITY' | 'EMERGENCY'
  source: string
  specialty: string | null
  preferredDate: string
  preferredTimeWindow: 'ANY' | 'MORNING' | 'AFTERNOON' | 'EVENING'
  preferredLanguage: string
  notes: string | null
  expiresAt: string
  createdAt: string
  waitingMinutes: number
  patient: { id: string; fullName: string; phoneMasked: string | null }
  branch: { id: string; name: string }
  doctor: { id: string; displayName: string } | null
  offers: WaitlistOfferItem[]
}

const STATUS_TONE: Record<string, 'good' | 'waiting' | 'off' | 'alert'> = {
  WAITING: 'waiting',
  PAUSED: 'off',
  SLOT_AVAILABLE: 'good',
  OFFER_SENT: 'good',
  ACCEPTED: 'good',
  FULFILLED: 'good',
  DECLINED: 'off',
  OFFER_EXPIRED: 'alert',
  CANCELLED: 'off',
  EXPIRED: 'off',
  REMOVED: 'off',
}

const PRIO_TONE: Record<string, string> = {
  NORMAL: 'bg-secondary text-secondary-foreground',
  PRIORITY: 'bg-pending text-pending-foreground',
  EMERGENCY: 'bg-alert text-alert-foreground',
}

export function WaitingListPage() {
  const clinic = useClinic()
  const [branchId, setBranchId] = useState('')
  const [doctorId, setDoctorId] = useState('')
  const [status, setStatus] = useState('')
  const [priority, setPriority] = useState('')
  const [search, setSearch] = useState('')
  const [date, setDate] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [offerEntry, setOfferEntry] = useState<WaitlistItem | null>(null)

  const branches = useQuery(branchesQuery(clinic.id))
  const doctors = useQuery({ ...doctorNamesQuery(clinic.id), enabled: clinic.can('doctor:read-all') })
  const list = useQuery({
    queryKey: ['clinic', clinic.id, 'waiting-list', { branchId, doctorId, status, priority, search, date }],
    queryFn: () => api<Page<WaitlistItem>>(
      `/waiting-list${query({
        branchId: branchId || undefined,
        doctorId: doctorId || undefined,
        status: status || undefined,
        priority: priority || undefined,
        search: search || undefined,
        date: date || undefined,
        pageSize: 50,
      })}`,
      { clinicId: clinic.id },
    ),
  })

  const mutateStatus = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'pause' | 'resume' | 'cancel' }) =>
      api(`/waiting-list/${id}/${action}`, { method: 'POST', clinicId: clinic.id }),
    onSuccess: async () => {
      toast.success('Waiting-list entry updated')
      await list.refetch()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const branchOptions = Object.fromEntries((branches.data ?? []).map((b) => [b.id, b.name]))
  const doctorOptions = Object.fromEntries((doctors.data?.items ?? []).map((d) => [d.id, d.displayName]))

  return (
    <div className="space-y-5">
      <PageHeader
        title="Waiting list"
        note="Manage patient slot interest, temporary offers, expirations, and priority order."
      >
        <Button onClick={() => setAddOpen(true)}>
          <Plus aria-hidden />
          Add to waiting list
        </Button>
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2.5">
        <SearchBox label="Search patient name" value={search} onSearch={setSearch} />
        <Input type="date" aria-label="Preferred date" value={date} onChange={(e) => setDate(e.target.value)} className="w-40" />
        {Object.keys(branchOptions).length > 1 && (
          <Filter label="Branch" all="All branches" options={branchOptions} value={branchId} onChange={setBranchId} />
        )}
        <Filter label="Doctor" all="All doctors" options={doctorOptions} value={doctorId} onChange={setDoctorId} />
        <Filter
          label="Status"
          all="All statuses"
          options={{ WAITING: 'Waiting', PAUSED: 'Paused', OFFER_SENT: 'Offer sent', FULFILLED: 'Fulfilled', OFFER_EXPIRED: 'Offer expired', DECLINED: 'Declined', CANCELLED: 'Cancelled' }}
          value={status}
          onChange={setStatus}
        />
        <Filter
          label="Priority"
          all="All priorities"
          options={{ NORMAL: 'Normal', PRIORITY: 'Priority', EMERGENCY: 'Emergency' }}
          value={priority}
          onChange={setPriority}
        />
      </div>

      <Loaded query={list}>
        {(data) => data.items.length === 0 ? (
          <EmptyState art="calendar" title="No waiting-list entries">
            Patients appear here when added by staff or after opting in on WhatsApp when a date is full.
          </EmptyState>
        ) : (
          <Panel>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Patient</TableHead>
                    <TableHead>Doctor &amp; branch</TableHead>
                    <TableHead>Preferred</TableHead>
                    <TableHead>Priority</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Waiting</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.items.map((item) => {
                    const activeOffer = item.offers.find((o) => o.status === 'OFFER_SENT')
                    return (
                      <TableRow key={item.id}>
                        <TableCell>
                          <div className="font-medium">{item.patient.fullName}</div>
                          <div className="text-xs text-muted-foreground tabular-nums">{item.patient.phoneMasked ?? 'No phone'}</div>
                        </TableCell>
                        <TableCell>
                          <div className="font-medium">{item.doctor?.displayName ?? 'Any available doctor'}</div>
                          <div className="text-xs text-muted-foreground">{item.branch.name}</div>
                        </TableCell>
                        <TableCell className="tabular-nums">
                          <div>{item.preferredDate}</div>
                          <div className="text-xs text-muted-foreground">{item.preferredTimeWindow}</div>
                        </TableCell>
                        <TableCell>
                          <Chip tone={PRIO_TONE[item.priority] ?? PRIO_TONE.NORMAL}>{item.priority}</Chip>
                        </TableCell>
                        <TableCell>
                          <StatusBadge tone={STATUS_TONE[item.status] ?? 'off'}>{item.status.replaceAll('_', ' ')}</StatusBadge>
                          {activeOffer && (
                            <div className="mt-1 text-xs text-muted-foreground tabular-nums">
                              Offer expires {formatDateTime(activeOffer.expiresAt, clinic.timezone)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="tabular-nums text-sm text-muted-foreground">
                          {item.waitingMinutes < 60 ? `${item.waitingMinutes}m` : `${Math.floor(item.waitingMinutes / 60)}h`}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1.5">
                            {['WAITING', 'OFFER_EXPIRED', 'DECLINED'].includes(item.status) && (
                              <Button size="sm" variant="outline" onClick={() => setOfferEntry(item)}>
                                <Send aria-hidden />
                                Offer slot
                              </Button>
                            )}
                            {item.status === 'WAITING' && (
                              <Button size="sm" variant="ghost" onClick={() => mutateStatus.mutate({ id: item.id, action: 'pause' })} aria-label="Pause">
                                <Pause aria-hidden />
                              </Button>
                            )}
                            {item.status === 'PAUSED' && (
                              <Button size="sm" variant="ghost" onClick={() => mutateStatus.mutate({ id: item.id, action: 'resume' })} aria-label="Resume">
                                <Play aria-hidden />
                              </Button>
                            )}
                            {['WAITING', 'PAUSED', 'OFFER_SENT'].includes(item.status) && (
                              <Button size="sm" variant="ghost" onClick={() => mutateStatus.mutate({ id: item.id, action: 'cancel' })} aria-label="Cancel">
                                <XCircle aria-hidden />
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          </Panel>
        )}
      </Loaded>

      <AddWaitlistDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        branches={branches.data ?? []}
        doctors={doctors.data?.items ?? []}
        onSaved={() => void list.refetch()}
      />

      {offerEntry && (
        <ManualOfferDialog
          entry={offerEntry}
          doctors={doctors.data?.items ?? []}
          onClose={() => setOfferEntry(null)}
          onSaved={() => {
            setOfferEntry(null)
            void list.refetch()
          }}
        />
      )}
    </div>
  )
}

function AddWaitlistDialog({
  open, onOpenChange, branches, doctors, onSaved,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  branches: { id: string; name: string }[]
  doctors: { id: string; displayName: string }[]
  onSaved: () => void
}) {
  const clinic = useClinic()
  const [searchText, setSearchText] = useState('')
  const [patientId, setPatientId] = useState('')
  const [branchId, setBranchId] = useState(branches[0]?.id ?? '')
  const [doctorId, setDoctorId] = useState('')
  const [preferredDate, setPreferredDate] = useState(new Date().toISOString().slice(0, 10))
  const [preferredTimeWindow, setPreferredTimeWindow] = useState('ANY')
  const [priority, setPriority] = useState('NORMAL')
  const [notes, setNotes] = useState('')

  const patients = useQuery({
    queryKey: ['clinic', clinic.id, 'patients', 'wl-search', searchText],
    enabled: open && searchText.trim().length >= 2,
    queryFn: () => api<PatientSearchItem[]>(`/clinic/patients/search${query({ q: searchText.trim() })}`, { clinicId: clinic.id }),
  })

  const create = useMutation({
    mutationFn: () => api('/waiting-list', {
      method: 'POST',
      clinicId: clinic.id,
      body: {
        branchId: branchId || branches[0]?.id,
        doctorId: doctorId || undefined,
        patientId,
        preferredDate,
        preferredTimeWindow,
        priority,
        notes: notes || undefined,
      },
    }),
    onSuccess: () => {
      toast.success('Patient added to waiting list')
      onOpenChange(false)
      setPatientId('')
      setNotes('')
      onSaved()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add patient to waiting list</DialogTitle>
          <DialogDescription>Select an existing patient, branch, preferred date, and optional doctor.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <div className="grid gap-1.5">
            <Label htmlFor="wl-search">Search patient</Label>
            <Input id="wl-search" value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Type name or phone..." />
            {(patients.data ?? []).length > 0 && (
              <div className="max-h-32 overflow-y-auto rounded-md border">
                {(patients.data ?? []).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPatientId(p.id)}
                    className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-accent ${patientId === p.id ? 'bg-accent font-medium' : ''}`}
                  >
                    <span>{p.fullName}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{p.phone ?? 'No phone'}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="wl-branch">Branch</Label>
              <select id="wl-branch" className="h-9 rounded-md border bg-background px-2 text-sm" value={branchId || branches[0]?.id || ''} onChange={(e) => setBranchId(e.target.value)}>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="wl-doctor">Doctor (optional)</Label>
              <select id="wl-doctor" className="h-9 rounded-md border bg-background px-2 text-sm" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
                <option value="">Any available doctor</option>
                {doctors.map((d) => <option key={d.id} value={d.id}>{d.displayName}</option>)}
              </select>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid gap-1.5">
              <Label htmlFor="wl-date">Date</Label>
              <Input id="wl-date" type="date" value={preferredDate} onChange={(e) => setPreferredDate(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="wl-window">Time window</Label>
              <select id="wl-window" className="h-9 rounded-md border bg-background px-2 text-sm" value={preferredTimeWindow} onChange={(e) => setPreferredTimeWindow(e.target.value)}>
                <option value="ANY">Any</option>
                <option value="MORNING">Morning</option>
                <option value="AFTERNOON">Afternoon</option>
                <option value="EVENING">Evening</option>
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="wl-prio">Priority</Label>
              <select id="wl-prio" className="h-9 rounded-md border bg-background px-2 text-sm" value={priority} onChange={(e) => setPriority(e.target.value)}>
                <option value="NORMAL">Normal</option>
                <option value="PRIORITY">Priority</option>
                <option value="EMERGENCY">Emergency</option>
              </select>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="wl-notes">Notes (non-clinical)</Label>
            <Input id="wl-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="Optional scheduling note" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!patientId || create.isPending} onClick={() => create.mutate()}>Save entry</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ManualOfferDialog({
  entry, doctors, onClose, onSaved,
}: {
  entry: WaitlistItem
  doctors: { id: string; displayName: string }[]
  onClose: () => void
  onSaved: () => void
}) {
  const clinic = useClinic()
  const [doctorId, setDoctorId] = useState(entry.doctor?.id ?? doctors[0]?.id ?? '')
  const [startsAt, setStartsAt] = useState(`${entry.preferredDate}T10:00`)

  const send = useMutation({
    mutationFn: () => api(`/waiting-list/${entry.id}/offer`, {
      method: 'POST',
      clinicId: clinic.id,
      body: { doctorId, startsAt: new Date(startsAt).toISOString() },
    }),
    onSuccess: () => {
      toast.success('Slot offer created and queued')
      onSaved()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Offer slot to {entry.patient.fullName}</DialogTitle>
          <DialogDescription>Holds the slot temporarily and sends a consent-checked offer notification.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <div className="grid gap-1.5">
            <Label htmlFor="mo-doc">Doctor</Label>
            <select id="mo-doc" className="h-9 rounded-md border bg-background px-2 text-sm" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
              {doctors.map((d) => <option key={d.id} value={d.id}>{d.displayName}</option>)}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="mo-start">Slot start (local time)</Label>
            <Input id="mo-start" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!doctorId || !startsAt || send.isPending} onClick={() => send.mutate()}>Send offer</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

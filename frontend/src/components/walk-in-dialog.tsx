import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { appointmentErrorMessage } from '@/components/appointment-dialogs'
import { api, query } from '@/lib/api'
import { invalidateAppointments } from '@/lib/appointments'
import { doctorNamesQuery } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import { branchesQuery } from '@/pages/clinic/branches'
import type { PatientSearchItem } from '@/lib/types'

export function WalkInDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const clinic = useClinic()
  const [searchText, setSearchText] = useState('')
  const [patientId, setPatientId] = useState('')
  const [patientName, setPatientName] = useState('')
  const [patientPhone, setPatientPhone] = useState('')
  const [allowSharedPhone, setAllowSharedPhone] = useState(false)
  const [branchId, setBranchId] = useState('')
  const [doctorId, setDoctorId] = useState('')
  const [priority, setPriority] = useState<'NORMAL' | 'PRIORITY' | 'EMERGENCY'>('NORMAL')
  const [visitReason, setVisitReason] = useState('')
  const [autoCheckIn, setAutoCheckIn] = useState(true)

  const branches = useQuery(branchesQuery(clinic.id))
  const doctors = useQuery({ ...doctorNamesQuery(clinic.id), enabled: open && clinic.can('doctor:read-all') })
  const matches = useQuery({
    queryKey: ['clinic', clinic.id, 'patients', 'walk-in-search', searchText],
    enabled: open && searchText.trim().length >= 2,
    queryFn: () => api<PatientSearchItem[]>(`/clinic/patients/search${query({ q: searchText.trim() })}`, { clinicId: clinic.id }),
  })

  const create = useMutation({
    mutationFn: () => api<{ appointment: { appointmentNumber: string }; queueEntry?: { queueLabel: string } | null }>('/appointments/walk-in', {
      method: 'POST',
      clinicId: clinic.id,
      body: {
        branchId: branchId || branches.data?.[0]?.id,
        doctorId: doctorId || doctors.data?.items[0]?.id,
        ...(patientId
          ? { patientId }
          : { patientName: patientName.trim(), patientPhone: patientPhone.trim() || undefined, allowSharedPhone }),
        priority,
        visitReason: visitReason.trim() || undefined,
        autoCheckIn,
      },
    }),
    onSuccess: async (res) => {
      toast.success(
        res.queueEntry
          ? `Walk-in registered (${res.appointment.appointmentNumber}) — Queue #${res.queueEntry.queueLabel}`
          : `Walk-in registered (${res.appointment.appointmentNumber})`,
      )
      await invalidateAppointments(clinic.id)
      onOpenChange(false)
      setPatientId('')
      setPatientName('')
      setPatientPhone('')
      setVisitReason('')
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const canSubmit = Boolean((branchId || branches.data?.[0]?.id) && (doctorId || doctors.data?.items[0]?.id) && (patientId || patientName.trim()))

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New walk-in appointment</DialogTitle>
          <DialogDescription>Check for an existing patient first. Assigns the next available slot using clinic scheduling rules.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <div className="grid gap-1.5">
            <Label htmlFor="wi-search">Find existing patient</Label>
            <Input id="wi-search" value={searchText} onChange={(e) => { setSearchText(e.target.value); setPatientId('') }} placeholder="Search by name or phone..." />
            {(matches.data ?? []).length > 0 && (
              <div className="max-h-28 overflow-y-auto rounded-md border">
                {(matches.data ?? []).map((p) => (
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
          {!patientId && (
            <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="wi-name">New patient name</Label>
                <Input id="wi-name" value={patientName} onChange={(e) => setPatientName(e.target.value)} placeholder="Full name" />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="wi-phone">Phone (optional)</Label>
                <Input id="wi-phone" value={patientPhone} onChange={(e) => setPatientPhone(e.target.value)} placeholder="+91..." />
              </div>
              <label className="flex items-center gap-2 text-xs text-muted-foreground sm:col-span-2">
                <Checkbox checked={allowSharedPhone} onCheckedChange={(v) => setAllowSharedPhone(v === true)} />
                Separate family member sharing an existing phone number
              </label>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="wi-branch">Branch</Label>
              <select id="wi-branch" className="h-9 rounded-md border bg-background px-2 text-sm" value={branchId || branches.data?.[0]?.id || ''} onChange={(e) => setBranchId(e.target.value)}>
                {(branches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="wi-doc">Doctor</Label>
              <select id="wi-doc" className="h-9 rounded-md border bg-background px-2 text-sm" value={doctorId || doctors.data?.items[0]?.id || ''} onChange={(e) => setDoctorId(e.target.value)}>
                {(doctors.data?.items ?? []).map((d) => <option key={d.id} value={d.id}>{d.displayName}</option>)}
              </select>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="wi-prio">Priority</Label>
              <select id="wi-prio" className="h-9 rounded-md border bg-background px-2 text-sm" value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)}>
                <option value="NORMAL">Normal</option>
                <option value="PRIORITY">Priority</option>
                <option value="EMERGENCY">Emergency (follow clinic protocol)</option>
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="wi-reason">Visit category (optional)</Label>
              <Input id="wi-reason" value={visitReason} onChange={(e) => setVisitReason(e.target.value)} maxLength={160} placeholder="Follow-up, consultation..." />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={autoCheckIn} onCheckedChange={(v) => setAutoCheckIn(v === true)} />
            Check in immediately and assign a queue number
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!canSubmit || create.isPending} onClick={() => create.mutate()}>Register walk-in</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, CalendarClock, Check, CircleAlert, Clock3, Search, UserRound } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Chip, Empty } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { api, ApiError, query } from '@/lib/api'
import { createIdempotencyKey, invalidateAppointments } from '@/lib/appointments'
import { formatClock, formatDateTime, formatPhone } from '@/lib/format'
import { isPartOfNumber, patientSearch } from '@/lib/patients'
import { DAY_LABELS, doctorNamesQuery, formatDay, rulesQuery, todayIn } from '@/lib/schedule'
import { queryClient, useClinic } from '@/lib/session'
import { branchesQuery } from '@/pages/clinic/branches'
import type {
  AppointmentAvailability, AppointmentDetail, AppointmentListItem, AppointmentRescheduleRequest,
  AppointmentTypeRule, PatientMergeResult, PatientSearchItem,
} from '@/lib/types'
import { cn } from '@/lib/utils'

const ERROR_MESSAGES: Record<string, string> = {
  SLOT_TAKEN: 'This time is no longer free. Choose another slot.',
  APPOINTMENT_EXPIRED: 'This approval window has expired. The appointment has been marked expired.',
  RESCHEDULE_EXPIRED: 'This reschedule request has expired. Refresh to see the latest status.',
  APPROVAL_FORBIDDEN: 'You do not have permission to decide this appointment.',
  MANAGE_FORBIDDEN: 'You do not have permission to update this appointment.',
  RESCHEDULE_DISABLED: 'Rescheduling is disabled by clinic policy.',
  MAX_RESCHEDULES_REACHED: 'This appointment has reached the maximum number of reschedules allowed.',
  CANCEL_CUTOFF_PASSED: 'This appointment is past the cancellation cutoff time.',
  INVALID_TRANSITION: 'This action is no longer valid for the current appointment status.',
  HOLD_INVALID: 'The slot hold is no longer valid. Select a slot again.',
  HOLD_EXPIRED: 'Your slot hold expired before booking. Choose a slot and try again.',
  HOLD_MISMATCH: 'Your slot hold does not match the selected doctor, branch, or time.',
  PATIENT_ERASED: 'Cannot book or merge an erased patient record.',
  PATIENT_MERGED: 'This patient record was already merged into another record.',
  PATIENT_INACTIVE: 'Cannot book an appointment for an inactive patient.',
  BRANCH_INACTIVE: 'This branch is closed and cannot accept appointments.',
  TOO_EARLY: 'An appointment cannot be marked completed or no-show before its start time.',
  SAME_PATIENT: 'Choose a different patient record to merge into.',
}

/** Maps backend appointment/patient error codes to clear inline messages. */
export function appointmentErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'SLOT_CONFLICT') {
      return error.message || 'This slot conflicts with another booking, leave, holiday, or working hours.'
    }
    if (error.code in ERROR_MESSAGES) return ERROR_MESSAGES[error.code]
    return error.message
  }
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.'
}

/** Ticks `Date.now()` once per second only while `active` is true. */
export function useNowTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}

export function InlineAlert({ children, className }: { children: string; className?: string }) {
  return (
    <p
      role="alert"
      className={cn(
        'flex items-start gap-2 rounded-lg border border-destructive bg-alert px-3 py-2 text-sm font-medium text-alert-foreground',
        className,
      )}
    >
      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>{children}</span>
    </p>
  )
}

export interface SlotSelection {
  startsAt: string
  endsAt: string
  branchId: string
}

export function SlotPicker({
  clinicId,
  timeZone,
  doctorId,
  branchId,
  date,
  appointmentType,
  selectedStartsAt,
  preferredTime,
  onSelect,
  refreshKey,
  disabled,
}: {
  clinicId: string
  timeZone: string
  doctorId: string
  branchId: string
  date: string
  appointmentType: string | null
  selectedStartsAt: string | null
  preferredTime?: string
  onSelect: (slot: SlotSelection | null) => void
  refreshKey?: number
  disabled?: boolean
}) {
  const ready = Boolean(doctorId && branchId && date)
  const autoAppliedRef = useRef<string | null>(null)
  const availability = useQuery({
    queryKey: ['clinic', clinicId, 'appointments', 'availability', doctorId, branchId, date, appointmentType ?? '', refreshKey ?? 0],
    enabled: ready,
    staleTime: 0,
    queryFn: () => api<AppointmentAvailability>(
      `/appointments/availability${query({
        doctorId,
        branchId,
        from: date,
        to: date,
        appointmentType: appointmentType ?? undefined,
      })}`,
      { clinicId },
    ),
  })

  useEffect(() => {
    const key = preferredTime ? `${doctorId}|${branchId}|${date}|${preferredTime}` : null
    if (!key) {
      autoAppliedRef.current = null
      return
    }
    if (selectedStartsAt || autoAppliedRef.current === key) return
    const slots = availability.data?.days[0]?.slots ?? []
    if (slots.length === 0) return
    const [ph, pm] = preferredTime!.split(':').map(Number)
    const targetMin = (ph || 0) * 60 + (pm || 0)
    const fmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone })
    const toMin = (iso: string) => {
      const [h, m] = fmt.format(new Date(iso)).split(':').map(Number)
      return (h % 24) * 60 + m
    }
    const match = slots.find((s) => toMin(s.startsAt) === targetMin)
      ?? slots.find((s) => toMin(s.startsAt) >= targetMin)
      ?? slots[0]
    if (match) {
      autoAppliedRef.current = key
      onSelect(match)
    }
  }, [availability.data, doctorId, branchId, date, preferredTime, selectedStartsAt, timeZone, onSelect])

  if (!ready) {
    return (
      <p className="rounded-lg border border-dashed px-4 py-5 text-center text-sm text-muted-foreground">
        Choose a branch, doctor, and date to load available times.
      </p>
    )
  }

  if (availability.isPending) {
    return (
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" aria-busy="true" aria-label="Loading available times">
        {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-10 rounded-lg" />)}
      </div>
    )
  }

  if (availability.isError) {
    return (
      <div role="alert" className="grid justify-items-start gap-2 rounded-lg border border-destructive bg-alert p-3 text-sm text-alert-foreground">
        <p className="flex items-start gap-2 font-medium">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{appointmentErrorMessage(availability.error)}</span>
        </p>
        <Button type="button" size="sm" variant="outline" onClick={() => void availability.refetch()}>
          Retry
        </Button>
      </div>
    )
  }

  const day = availability.data.days[0]
  const slots = day?.slots ?? []

  if (!day || day.status !== 'WORKING') {
    const label = day ? DAY_LABELS[day.status] : 'Unavailable'
    return (
      <p className="rounded-lg border border-dashed px-4 py-5 text-center text-sm text-muted-foreground">
        No slots on {formatDay(date)} ({label.toLowerCase()}). Try another date or branch.
      </p>
    )
  }

  if (slots.length === 0) {
    return (
      <p className="rounded-lg border border-dashed px-4 py-5 text-center text-sm text-muted-foreground">
        No free times left on {formatDay(date)}. Choose another date.
      </p>
    )
  }

  return (
    <div role="radiogroup" aria-label={`Available times for ${formatDay(date)}`} className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
      {slots.map((slot) => {
        const active = selectedStartsAt === slot.startsAt
        const startLabel = formatClock(slot.startsAt, timeZone)
        const endLabel = formatClock(slot.endsAt, timeZone)
        return (
          <button
            key={slot.startsAt}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onSelect(active ? null : slot)}
            className={cn(
              'flex min-h-10 flex-col items-center justify-center rounded-lg border px-2 py-1.5 text-sm font-medium transition-colors outline-none',
              'focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50',
              active
                ? 'border-primary bg-ok text-ok-foreground shadow-xs'
                : 'border-border bg-card text-foreground hover:border-primary/60 hover:bg-accent',
            )}
          >
            <span className="tabular-nums">{startLabel}</span>
            <span className={cn('text-xs tabular-nums', active ? 'text-ok-foreground/80' : 'text-muted-foreground')}>
              to {endLabel}
            </span>
          </button>
        )
      })}
    </div>
  )
}

export type AppointmentSummaryTarget = Pick<
  AppointmentListItem | AppointmentDetail,
  'id' | 'appointmentNumber' | 'status' | 'startsAt' | 'endsAt' | 'appointmentType' | 'canApprove' | 'doctor' | 'branch' | 'patient'
>

function AppointmentBrief({
  appointment,
  timeZone,
}: {
  appointment: AppointmentSummaryTarget
  timeZone: string
}) {
  return (
    <div className="rounded-lg border bg-muted/40 px-3.5 py-2.5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-foreground">{appointment.patient.fullName}</span>
        <span className="font-mono text-xs text-muted-foreground">{appointment.appointmentNumber}</span>
      </div>
      <p className="mt-1 text-muted-foreground">
        {formatDateTime(appointment.startsAt, timeZone)} · {appointment.doctor.displayName} · {appointment.branch.name}
      </p>
    </div>
  )
}

function AppointmentTypeOptions({ types }: { types: AppointmentTypeRule[] }) {
  return (
    <>
      <SelectItem value="DEFAULT">Standard consultation</SelectItem>
      {types.map((t) => (
        <SelectItem key={t.code} value={t.code}>
          {t.label} ({t.durationMinutes} min)
        </SelectItem>
      ))}
    </>
  )
}

export function ApproveAppointmentDialog({
  open,
  appointment,
  pendingReschedule,
  onClose,
  onDone,
}: {
  open: boolean
  appointment: AppointmentSummaryTarget | null
  pendingReschedule?: AppointmentRescheduleRequest | null
  onClose: () => void
  onDone?: () => void
}) {
  const clinic = useClinic()
  const noteId = useId()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const idempotencyKeyRef = useRef<string>('')
  const appointmentId = appointment?.id
  const appointmentStatus = appointment?.status
  const isReschedule = appointmentStatus === 'RESCHEDULE_REQUESTED'

  useEffect(() => {
    if (open && appointmentId) {
      setNote('')
      setError(null)
      idempotencyKeyRef.current = createIdempotencyKey()
    }
  }, [open, appointmentId, appointmentStatus])

  async function submit() {
    if (!appointment) return
    setBusy(true)
    setError(null)
    try {
      const path = isReschedule
        ? `/appointments/${appointment.id}/approve-reschedule`
        : `/appointments/${appointment.id}/approve`
      await api(path, {
        method: 'POST',
        clinicId: clinic.id,
        headers: { 'Idempotency-Key': idempotencyKeyRef.current || createIdempotencyKey() },
        body: isReschedule ? { note: note.trim() || null } : undefined,
      })
      await invalidateAppointments(clinic.id)
      toast.success(isReschedule ? 'Reschedule approved' : 'Appointment approved')
      onDone?.()
      onClose()
    } catch (err) {
      const msg = appointmentErrorMessage(err)
      setError(msg)
      if (err instanceof ApiError && (err.code === 'APPOINTMENT_EXPIRED' || err.code === 'RESCHEDULE_EXPIRED' || err.code === 'INVALID_TRANSITION')) {
        await invalidateAppointments(clinic.id)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open && appointment !== null} onOpenChange={(isOpen) => { if (!isOpen && !busy) onClose() }}>
      {appointment && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{isReschedule ? 'Approve reschedule request?' : 'Approve appointment?'}</DialogTitle>
            <DialogDescription>
              {isReschedule
                ? 'The slot will be re-checked and moved to the proposed time.'
                : 'The slot will be re-checked against live doctor hours, leave, holidays, and bookings.'}
            </DialogDescription>
          </DialogHeader>
          <AppointmentBrief appointment={appointment} timeZone={clinic.timezone} />
          {isReschedule && pendingReschedule && (
            <div className="rounded-lg border border-primary/25 bg-ok/40 px-3.5 py-2.5 text-sm">
              <p className="font-semibold text-ok-foreground">Proposed time</p>
              <p className="mt-0.5 tabular-nums">
                {formatDateTime(pendingReschedule.proposedStartsAt, clinic.timezone)} at {pendingReschedule.proposedBranch.name}
              </p>
            </div>
          )}
          {isReschedule && (
            <div className="grid gap-1.5">
              <Label htmlFor={noteId}>Decision note (optional)</Label>
              <Textarea
                id={noteId}
                rows={2}
                maxLength={500}
                value={note}
                onChange={(e) => {
                  setNote(e.target.value)
                  idempotencyKeyRef.current = createIdempotencyKey()
                }}
                placeholder="Add a brief note for the appointment log"
              />
            </div>
          )}
          {error && <InlineAlert>{error}</InlineAlert>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="button" disabled={busy} onClick={() => void submit()}>
              <Check aria-hidden />
              {busy ? 'Approving…' : isReschedule ? 'Approve reschedule' : 'Approve appointment'}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}

export function RejectAppointmentDialog({
  open,
  appointment,
  onClose,
  onDone,
}: {
  open: boolean
  appointment: AppointmentSummaryTarget | null
  onClose: () => void
  onDone?: () => void
}) {
  const clinic = useClinic()
  const reasonId = useId()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const appointmentId = appointment?.id
  const isReschedule = appointment?.status === 'RESCHEDULE_REQUESTED'

  useEffect(() => {
    if (open && appointmentId) {
      setReason('')
      setError(null)
    }
  }, [open, appointmentId])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!appointment) return
    const trimmed = reason.trim()
    if (!trimmed) {
      setError('Enter a reason before continuing.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await api(`/appointments/${appointment.id}/reject`, {
        method: 'POST',
        clinicId: clinic.id,
        body: { reason: trimmed },
      })
      await invalidateAppointments(clinic.id)
      toast.success(isReschedule ? 'Reschedule declined' : 'Appointment rejected')
      onDone?.()
      onClose()
    } catch (err) {
      setError(appointmentErrorMessage(err))
      if (err instanceof ApiError && err.code === 'INVALID_TRANSITION') {
        await invalidateAppointments(clinic.id)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open && appointment !== null} onOpenChange={(isOpen) => { if (!isOpen && !busy) onClose() }}>
      {appointment && (
        <DialogContent>
          <form onSubmit={(e) => void submit(e)} noValidate className="grid gap-4">
            <DialogHeader>
              <DialogTitle>{isReschedule ? 'Decline reschedule request?' : 'Reject appointment?'}</DialogTitle>
              <DialogDescription>
                {isReschedule
                  ? 'The proposed slot hold is released and the appointment returns to its previous status.'
                  : 'This marks the request as rejected and records your reason in the appointment history.'}
              </DialogDescription>
            </DialogHeader>
            <AppointmentBrief appointment={appointment} timeZone={clinic.timezone} />
            <div className="grid gap-1.5">
              <Label htmlFor={reasonId}>Reason (required)</Label>
              <Textarea
                id={reasonId}
                rows={3}
                maxLength={500}
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={isReschedule ? 'Explain why the requested time cannot be accepted' : 'Explain why this appointment cannot be approved'}
              />
            </div>
            {error && <InlineAlert>{error}</InlineAlert>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Back</Button>
              <Button type="submit" variant="destructive" disabled={busy}>
                {busy ? 'Saving…' : isReschedule ? 'Decline reschedule' : 'Reject appointment'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  )
}

function SlotProposalDialog({
  mode,
  open,
  appointment,
  onClose,
  onDone,
}: {
  mode: 'reschedule' | 'suggest'
  open: boolean
  appointment: AppointmentSummaryTarget | null
  onClose: () => void
  onDone?: () => void
}) {
  const clinic = useClinic()
  const branchLabelId = useId()
  const doctorLabelId = useId()
  const dateId = useId()
  const typeId = useId()
  const reasonId = useId()
  const directId = useId()

  const branches = useQuery({ ...branchesQuery(clinic.id), enabled: open })
  const rules = useQuery({ ...rulesQuery(clinic.id), enabled: open })
  const canChangeDoctor = mode === 'reschedule' && (
    clinic.roles.includes('CLINIC_ADMIN')
    || (clinic.roles.includes('RECEPTIONIST') && clinic.can('appointment:approve'))
  )
  const doctors = useQuery({ ...doctorNamesQuery(clinic.id), enabled: open && canChangeDoctor })

  const activeBranches = (branches.data ?? []).filter((b) => b.isActive)
  const activeDoctors = (doctors.data?.items ?? []).filter((d) => d.isActive)
  const appointmentTypes = rules.data?.appointmentTypes ?? []
  const isAdmin = clinic.roles.includes('CLINIC_ADMIN')
  const canShowDirect = mode === 'reschedule' && (
    isAdmin || (clinic.roles.includes('RECEPTIONIST') && !clinic.roles.includes('DOCTOR') && clinic.can('appointment:approve'))
  )

  const [branchId, setBranchId] = useState('')
  const [doctorId, setDoctorId] = useState('')
  const [date, setDate] = useState('')
  const [appointmentType, setAppointmentType] = useState('DEFAULT')
  const [slot, setSlot] = useState<SlotSelection | null>(null)
  const [reason, setReason] = useState('')
  const [direct, setDirect] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const directInitRef = useRef(false)
  const appointmentId = appointment?.id
  const appointmentBranchId = appointment?.branch.id
  const appointmentDoctorId = appointment?.doctor.id
  const appointmentStartsAt = appointment?.startsAt
  const appointmentTypeValue = appointment?.appointmentType

  useEffect(() => {
    if (open && appointmentId && appointmentBranchId && appointmentDoctorId && appointmentStartsAt) {
      setBranchId(appointmentBranchId)
      setDoctorId(appointmentDoctorId)
      const apptDay = new Intl.DateTimeFormat('en-CA', {
        timeZone: clinic.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date(appointmentStartsAt))
      const today = todayIn(clinic.timezone)
      setDate(apptDay >= today ? apptDay : today)
      setAppointmentType(appointmentTypeValue ?? 'DEFAULT')
      setSlot(null)
      setReason('')
      setDirect(false)
      directInitRef.current = false
      setError(null)
    }
  }, [open, appointmentId, appointmentBranchId, appointmentStartsAt, appointmentTypeValue, clinic.timezone])

  // Initialize `direct` once scheduling rules arrive without resetting any slot the user already selected.
  useEffect(() => {
    if (open && !directInitRef.current && rules.data) {
      setDirect(canShowDirect && rules.data.reschedulePolicy === 'DIRECT')
      directInitRef.current = true
    }
  }, [open, canShowDirect, rules.data])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!appointment) return
    if (!slot) {
      setError('Select an available time slot first.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const path = mode === 'reschedule'
        ? `/appointments/${appointment.id}/reschedule-request`
        : `/appointments/${appointment.id}/suggest-alternative`
      const body: Record<string, unknown> = {
        branchId: slot.branchId,
        ...(canChangeDoctor && doctorId && doctorId !== appointment.doctor.id ? { doctorId } : {}),
        startsAt: slot.startsAt,
        reason: reason.trim() || null,
        ...(appointmentType !== 'DEFAULT' ? { appointmentType } : appointment.appointmentType ? { appointmentType: null } : {}),
        ...(mode === 'reschedule' && canShowDirect ? { direct } : {}),
      }
      const res = await api<Pick<AppointmentListItem, 'status'>>(path, { method: 'POST', clinicId: clinic.id, body })
      await invalidateAppointments(clinic.id)
      toast.success(
        mode === 'suggest'
          ? 'Alternative time suggested'
          : res.status === 'RESCHEDULE_REQUESTED'
            ? 'Reschedule requested'
            : res.status === 'PENDING_APPROVAL'
              ? 'Appointment updated (still pending approval)'
              : 'Appointment rescheduled',
      )
      onDone?.()
      onClose()
    } catch (err) {
      setError(appointmentErrorMessage(err))
      if (err instanceof ApiError && (err.code === 'SLOT_TAKEN' || err.code === 'SLOT_CONFLICT')) {
        setSlot(null)
        setRefreshKey((k) => k + 1)
      }
      if (err instanceof ApiError && (err.code === 'APPOINTMENT_EXPIRED' || err.code === 'INVALID_TRANSITION')) {
        await invalidateAppointments(clinic.id)
      }
    } finally {
      setBusy(false)
    }
  }

  const title = mode === 'reschedule' ? 'Reschedule appointment' : 'Suggest alternative time'
  const description = mode === 'reschedule'
    ? 'Pick an open slot from the doctor’s live availability.'
    : 'Propose another available time. The new slot is temporarily held while awaiting confirmation.'

  return (
    <Dialog open={open && appointment !== null} onOpenChange={(isOpen) => { if (!isOpen && !busy) onClose() }}>
      {appointment && (
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
          <form onSubmit={(e) => void submit(e)} noValidate className="grid gap-4">
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </DialogHeader>
            <AppointmentBrief appointment={appointment} timeZone={clinic.timezone} />
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor={branchLabelId}>Branch</Label>
                <Select
                  value={branchId}
                  onValueChange={(v) => { setBranchId(v); setSlot(null) }}
                >
                  <SelectTrigger id={branchLabelId} className="w-full"><SelectValue placeholder="Choose a branch" /></SelectTrigger>
                  <SelectContent position="popper">
                    {activeBranches.map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {canChangeDoctor && activeDoctors.length > 1 && (
                <div className="grid gap-1.5 sm:col-span-2">
                  <Label htmlFor={doctorLabelId}>Doctor</Label>
                  <Select
                    value={doctorId}
                    onValueChange={(v) => { setDoctorId(v); setSlot(null) }}
                  >
                    <SelectTrigger id={doctorLabelId} className="w-full"><SelectValue placeholder="Choose a doctor" /></SelectTrigger>
                    <SelectContent position="popper">
                      {activeDoctors.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          {d.displayName}{d.specialization ? ` (${d.specialization})` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="grid gap-1.5">
                <Label htmlFor={dateId}>Date</Label>
                <Input
                  id={dateId}
                  type="date"
                  min={todayIn(clinic.timezone)}
                  value={date}
                  onChange={(e) => { setDate(e.target.value); setSlot(null) }}
                />
              </div>
              {appointmentTypes.length > 0 && (
                <div className="grid gap-1.5 sm:col-span-2">
                  <Label htmlFor={typeId}>Appointment type</Label>
                  <Select value={appointmentType} onValueChange={(v) => { setAppointmentType(v); setSlot(null) }}>
                    <SelectTrigger id={typeId} className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent position="popper">
                      <AppointmentTypeOptions types={appointmentTypes} />
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
            <div className="grid gap-2">
              <span className="text-sm font-medium">Available times ({clinic.timezone})</span>
              <SlotPicker
                clinicId={clinic.id}
                timeZone={clinic.timezone}
                doctorId={doctorId || appointment.doctor.id}
                branchId={branchId}
                date={date}
                appointmentType={appointmentType === 'DEFAULT' ? null : appointmentType}
                selectedStartsAt={slot?.startsAt ?? null}
                onSelect={setSlot}
                refreshKey={refreshKey}
              />
            </div>
            {canShowDirect && (
              <Label htmlFor={directId} className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2 font-normal">
                <Checkbox id={directId} checked={direct} onCheckedChange={(c) => setDirect(c === true)} />
                <span>Swap appointment immediately (skip approval queue)</span>
              </Label>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor={reasonId}>{mode === 'suggest' ? 'Note (optional)' : 'Reason (optional)'}</Label>
              <Textarea
                id={reasonId}
                rows={2}
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Do not enter diagnoses, prescriptions, or clinical notes."
              />
            </div>
            {error && <InlineAlert>{error}</InlineAlert>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={busy || !slot}>
                <CalendarClock aria-hidden />
                {busy
                  ? 'Saving…'
                  : mode === 'suggest'
                    ? 'Send alternative'
                    : direct
                      ? 'Reschedule now'
                      : 'Request reschedule'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  )
}

export function RescheduleAppointmentDialog(props: {
  open: boolean
  appointment: AppointmentSummaryTarget | null
  onClose: () => void
  onDone?: () => void
}) {
  return <SlotProposalDialog mode="reschedule" {...props} />
}

export function SuggestAlternativeDialog(props: {
  open: boolean
  appointment: AppointmentSummaryTarget | null
  onClose: () => void
  onDone?: () => void
}) {
  return <SlotProposalDialog mode="suggest" {...props} />
}

export function CancelAppointmentDialog({
  open,
  appointment,
  onClose,
  onDone,
}: {
  open: boolean
  appointment: AppointmentSummaryTarget | null
  onClose: () => void
  onDone?: () => void
}) {
  const clinic = useClinic()
  const reasonId = useId()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const appointmentId = appointment?.id

  useEffect(() => {
    if (open && appointmentId) {
      setReason('')
      setError(null)
    }
  }, [open, appointmentId])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!appointment) return
    const trimmed = reason.trim()
    if (!trimmed) {
      setError('Enter a reason for cancelling.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await api(`/appointments/${appointment.id}/cancel`, {
        method: 'POST',
        clinicId: clinic.id,
        body: { reason: trimmed },
      })
      await invalidateAppointments(clinic.id)
      toast.success('Appointment cancelled')
      onDone?.()
      onClose()
    } catch (err) {
      setError(appointmentErrorMessage(err))
      if (err instanceof ApiError && err.code === 'INVALID_TRANSITION') {
        await invalidateAppointments(clinic.id)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open && appointment !== null} onOpenChange={(isOpen) => { if (!isOpen && !busy) onClose() }}>
      {appointment && (
        <DialogContent>
          <form onSubmit={(e) => void submit(e)} noValidate className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Cancel appointment?</DialogTitle>
              <DialogDescription>
                The appointment record is never deleted. It stays in history marked cancelled with your reason.
              </DialogDescription>
            </DialogHeader>
            <AppointmentBrief appointment={appointment} timeZone={clinic.timezone} />
            <div className="grid gap-1.5">
              <Label htmlFor={reasonId}>Cancellation reason (required)</Label>
              <Textarea
                id={reasonId}
                rows={3}
                maxLength={500}
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="State why the appointment is being cancelled"
              />
            </div>
            {error && <InlineAlert>{error}</InlineAlert>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Keep appointment</Button>
              <Button type="submit" variant="destructive" disabled={busy}>
                {busy ? 'Cancelling…' : 'Cancel appointment'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  )
}

export function MergePatientDialog({
  open,
  sourcePatient,
  onClose,
  onMerged,
}: {
  open: boolean
  sourcePatient: { id: string; fullName: string; phone: string | null }
  onClose: () => void
  onMerged?: (result: PatientMergeResult) => void
}) {
  const clinic = useClinic()
  const searchId = useId()
  const reasonId = useId()
  const canMerge = clinic.can('patient:merge')

  const [text, setText] = useState('')
  const [debounced, setDebounced] = useState('')
  const [target, setTarget] = useState<PatientSearchItem | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setText('')
      setDebounced('')
      setTarget(null)
      setReason('')
      setError(null)
    }
  }, [open, sourcePatient.id])

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(text.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [text])

  const parsedSearch = patientSearch(debounced)
  const canSearch = Boolean(parsedSearch.search || parsedSearch.phone)

  const results = useQuery({
    queryKey: ['clinic', clinic.id, 'patients', 'search', debounced],
    enabled: open && canMerge && canSearch && !target,
    queryFn: () => api<{ items: PatientSearchItem[] }>(`/clinic/patients/search${query({ q: debounced, limit: 10 })}`, { clinicId: clinic.id }),
  })

  const candidates = (results.data?.items ?? []).filter((p) => p.id !== sourcePatient.id)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!canMerge) return
    if (!target) {
      setError('Search and select the surviving patient record to merge into.')
      return
    }
    const trimmedReason = reason.trim()
    if (trimmedReason.length < 3) {
      setError('Enter a reason of at least 3 characters.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await api<PatientMergeResult>(`/clinic/patients/${sourcePatient.id}/merge`, {
        method: 'POST',
        clinicId: clinic.id,
        body: { targetPatientId: target.id, reason: trimmedReason },
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['clinic', clinic.id, 'patients'] }),
        invalidateAppointments(clinic.id),
      ])
      toast.success(`Merged into ${result.target.fullName}. Moved ${result.movedAppointments} appointment${result.movedAppointments === 1 ? '' : 's'}.`)
      onMerged?.(result)
      onClose()
    } catch (err) {
      setError(appointmentErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen && !busy) onClose() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        {!canMerge ? (
          <>
            <DialogHeader>
              <DialogTitle>Permission required</DialogTitle>
              <DialogDescription>Only authorized clinic admins can merge patient records.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>Close</Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={(e) => void submit(e)} noValidate className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Merge duplicate patient</DialogTitle>
              <DialogDescription>
                Move all appointments from <strong>{sourcePatient.fullName}</strong> into the surviving patient record.
              </DialogDescription>
            </DialogHeader>
            <div className="flex items-start gap-2.5 rounded-lg border border-destructive/40 bg-alert p-3 text-sm text-alert-foreground">
              <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
              <p>
                <strong>This merge is irreversible.</strong> {sourcePatient.fullName}
                {sourcePatient.phone ? ` (${formatPhone(sourcePatient.phone)})` : ''} will be deactivated.
                All consent withdrawals from either record are preserved so a withdrawn consent is never lost.
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={searchId}>Target (surviving) patient</Label>
              {target ? (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-primary/40 bg-ok/40 px-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <UserRound aria-hidden className="size-4 shrink-0 text-primary" />
                    <div className="min-w-0">
                      <p className="truncate font-medium">{target.fullName}</p>
                      <p className="text-xs text-muted-foreground tabular-nums">{target.phone ?? 'No phone number'}</p>
                    </div>
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={() => setTarget(null)}>Change</Button>
                </div>
              ) : (
                <div className="grid gap-2">
                  <div className="relative">
                    <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id={searchId}
                      type="search"
                      className="pl-9"
                      autoComplete="off"
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                      placeholder="Search by name or full phone number"
                    />
                  </div>
                  {debounced && isPartOfNumber(debounced) && (
                    <p className="text-xs text-muted-foreground">Enter the full phone number to search by phone.</p>
                  )}
                  {canSearch && (
                    <div className="max-h-48 overflow-y-auto rounded-lg border bg-card">
                      {results.isPending ? (
                        <div className="grid gap-2 p-3"><Skeleton className="h-6" /><Skeleton className="h-6" /></div>
                      ) : results.isError ? (
                        <p role="alert" className="p-3 text-sm text-destructive">{results.error.message}</p>
                      ) : candidates.length === 0 ? (
                        <Empty>No matching patient found.</Empty>
                      ) : (
                        <ul className="divide-y">
                          {candidates.map((p) => (
                            <li key={p.id}>
                              <button
                                type="button"
                                onClick={() => { setTarget(p); setError(null) }}
                                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset"
                              >
                                <span className="min-w-0">
                                  <span className="block truncate font-medium">{p.fullName}</span>
                                  <span className="block text-xs text-muted-foreground tabular-nums">{p.phone ?? 'No phone'}</span>
                                </span>
                                <span className="flex shrink-0 items-center gap-1.5">
                                  {p.isMinor && <Chip tone="bg-secondary">Under 18</Chip>}
                                  {!p.isActive && <Chip tone="bg-muted text-muted-foreground">Inactive</Chip>}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={reasonId}>Reason for merge (required)</Label>
              <Textarea
                id={reasonId}
                rows={2}
                maxLength={500}
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Duplicate registration created with same phone number"
              />
            </div>
            {error && <InlineAlert>{error}</InlineAlert>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button type="submit" variant="destructive" disabled={busy || !target}>
                {busy ? 'Merging…' : 'Merge permanently'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Small icon chip for pending expiry urgency without Warm Coral small text. */
export function ExpiryChip({ label, expired, urgent }: { label: string; expired: boolean; urgent: boolean }) {
  const Icon = expired || urgent ? AlertTriangle : Clock3
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-sm font-medium whitespace-nowrap tabular-nums',
        expired || urgent ? 'bg-alert text-alert-foreground' : 'bg-pending text-pending-foreground',
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      <span>{label}</span>
    </span>
  )
}

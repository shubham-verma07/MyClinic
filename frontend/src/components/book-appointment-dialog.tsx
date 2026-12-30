import { useQuery } from '@tanstack/react-query'
import { CalendarPlus, Lock, LockOpen, Search, UserRound, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  appointmentErrorMessage, ExpiryChip, InlineAlert, SlotPicker, useNowTick, type SlotSelection,
} from '@/components/appointment-dialogs'
import { Chip, Empty } from '@/components/common'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { api, ApiError, query } from '@/lib/api'
import {
  APPOINTMENT_STATUS_LABELS, createIdempotencyKey, formatExpiryCountdown, invalidateAppointments,
} from '@/lib/appointments'
import { formatDateTime } from '@/lib/format'
import { isPartOfNumber, patientSearch } from '@/lib/patients'
import { doctorNamesQuery, rulesQuery, todayIn } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import { branchesQuery } from '@/pages/clinic/branches'
import type { AppointmentHold, AppointmentListItem, PatientSearchItem } from '@/lib/types'

export interface InitialBookingPatient {
  id: string
  fullName: string
  phone: string | null
}

export function BookAppointmentDialog({
  open,
  onClose,
  initialPatient,
  initialDoctorId,
  initialBranchId,
  initialDate,
  initialTime,
  onBooked,
}: {
  open: boolean
  onClose: () => void
  initialPatient?: InitialBookingPatient
  initialDoctorId?: string
  initialBranchId?: string
  initialDate?: string
  initialTime?: string
  onBooked?: (appointment: AppointmentListItem) => void
}) {
  const clinic = useClinic()
  const patientInputId = useId()
  const branchIdLabel = useId()
  const doctorIdLabel = useId()
  const dateId = useId()
  const typeId = useId()
  const notesId = useId()

  const branches = useQuery({ ...branchesQuery(clinic.id), enabled: open })
  const doctors = useQuery({ ...doctorNamesQuery(clinic.id), enabled: open })
  const rules = useQuery({ ...rulesQuery(clinic.id), enabled: open })

  const activeBranches = (branches.data ?? []).filter((b) => b.isActive)
  const activeDoctors = (doctors.data?.items ?? []).filter((d) => d.isActive)
  const appointmentTypes = rules.data?.appointmentTypes ?? []

  const [patient, setPatient] = useState<InitialBookingPatient | null>(initialPatient ?? null)
  const [searchText, setSearchText] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [branchId, setBranchId] = useState(initialBranchId ?? '')
  const [doctorId, setDoctorId] = useState(initialDoctorId ?? '')
  const [date, setDate] = useState(initialDate ?? todayIn(clinic.timezone))
  const [appointmentType, setAppointmentType] = useState('DEFAULT')
  const [slot, setSlot] = useState<SlotSelection | null>(null)
  const [hold, setHold] = useState<AppointmentHold | null>(null)
  const [holding, setHolding] = useState(false)
  const [notes, setNotes] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const idempotencyKeyRef = useRef<string>(createIdempotencyKey())
  const holdRef = useRef<AppointmentHold | null>(null)
  const mountedRef = useRef(true)
  const openRef = useRef(open)
  const holdGenRef = useRef(0)
  const holdReqIdRef = useRef(0)

  const nowMs = useNowTick(open && hold !== null)
  const holdCountdown = hold ? formatExpiryCountdown(hold.expiresAt, nowMs) : null

  const releaseHoldQuietly = useCallback((holdId: string) => {
    void api(`/appointments/holds/${holdId}`, { method: 'DELETE', clinicId: clinic.id }).catch(() => {})
  }, [clinic.id])

  const dropActiveHold = useCallback(() => {
    holdGenRef.current += 1
    if (holdRef.current) {
      const id = holdRef.current.id
      holdRef.current = null
      setHold(null)
      releaseHoldQuietly(id)
    }
  }, [releaseHoldQuietly])

  const resetIdempotency = () => {
    idempotencyKeyRef.current = createIdempotencyKey()
  }

  // Initialize state cleanly whenever the dialog opens; release any unconsumed hold on close/unmount.
  useEffect(() => {
    openRef.current = open
    holdGenRef.current += 1
    if (open) {
      setPatient(initialPatient ?? null)
      setSearchText('')
      setDebouncedSearch('')
      setBranchId(initialBranchId ?? '')
      setDoctorId(initialDoctorId ?? '')
      setDate(initialDate ?? todayIn(clinic.timezone))
      setAppointmentType('DEFAULT')
      setSlot(null)
      setHold(null)
      setHolding(false)
      setNotes('')
      setError(null)
      idempotencyKeyRef.current = createIdempotencyKey()
      return
    }
    if (holdRef.current) {
      const staleHoldId = holdRef.current.id
      holdRef.current = null
      releaseHoldQuietly(staleHoldId)
    }
  }, [open, initialPatient?.id, initialDoctorId, initialBranchId, initialDate, clinic.timezone, releaseHoldQuietly])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      holdGenRef.current += 1
      if (holdRef.current) {
        const staleHoldId = holdRef.current.id
        holdRef.current = null
        releaseHoldQuietly(staleHoldId)
      }
    }
  }, [releaseHoldQuietly])

  // Auto-select the only active branch when opened without a preselected branch.
  useEffect(() => {
    if (open && !branchId && activeBranches.length === 1) {
      setBranchId(activeBranches[0].id)
    }
  }, [open, branchId, activeBranches])

  const filteredDoctors = branchId
    ? activeDoctors.filter((d) => d.branches.some((b) => b.id === branchId && b.isActive))
    : activeDoctors

  // If changing branch removes the currently selected doctor, clear doctor/slot/hold.
  useEffect(() => {
    if (open && branchId && doctorId && filteredDoctors.length > 0 && !filteredDoctors.some((d) => d.id === doctorId)) {
      dropActiveHold()
      setDoctorId('')
      setSlot(null)
      resetIdempotency()
    }
  }, [open, branchId, doctorId, filteredDoctors, dropActiveHold])

  // If hold expires locally while dialog is open, clear it and prompt re-selection.
  useEffect(() => {
    if (hold && holdCountdown?.expired) {
      holdGenRef.current += 1
      holdRef.current = null
      setHold(null)
      setError('Your 10-minute slot hold expired. Refresh availability or choose the slot again.')
      setRefreshKey((k) => k + 1)
      resetIdempotency()
    }
  }, [hold, holdCountdown?.expired])

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(searchText.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [searchText])

  const parsedSearch = patientSearch(debouncedSearch)
  const canSearch = Boolean(parsedSearch.search || parsedSearch.phone)

  const patientResults = useQuery({
    queryKey: ['clinic', clinic.id, 'patients', 'search', debouncedSearch],
    enabled: open && !patient && canSearch,
    queryFn: () => api<{ items: PatientSearchItem[] }>(
      `/clinic/patients/search${query({ q: debouncedSearch, limit: 10 })}`,
      { clinicId: clinic.id },
    ),
  })

  function handleSlotSelect(next: SlotSelection | null) {
    if (busy) return
    if (!next || !hold || next.startsAt !== hold.startsAt) {
      dropActiveHold()
    }
    setSlot(next)
    setError(null)
    resetIdempotency()
  }

  async function createCheckoutHold() {
    if (!slot || !doctorId || !branchId || busy) return
    const gen = ++holdGenRef.current
    const reqId = ++holdReqIdRef.current
    setHolding(true)
    setError(null)
    try {
      const created = await api<AppointmentHold>('/appointments/holds', {
        method: 'POST',
        clinicId: clinic.id,
        body: {
          doctorId,
          branchId: slot.branchId,
          startsAt: slot.startsAt,
          appointmentType: appointmentType === 'DEFAULT' ? null : appointmentType,
        },
      })
      if (!mountedRef.current || !openRef.current || gen !== holdGenRef.current) {
        releaseHoldQuietly(created.id)
        return
      }
      holdRef.current = created
      setHold(created)
      resetIdempotency()
      toast.success('Slot held for 10 minutes')
    } catch (err) {
      if (!mountedRef.current || !openRef.current || gen !== holdGenRef.current) return
      setError(appointmentErrorMessage(err))
      if (err instanceof ApiError && (err.code === 'SLOT_TAKEN' || err.code === 'SLOT_CONFLICT')) {
        setSlot(null)
        setRefreshKey((k) => k + 1)
      }
    } finally {
      if (mountedRef.current && reqId === holdReqIdRef.current) setHolding(false)
    }
  }

  async function releaseCheckoutHold() {
    if (!hold || busy) return
    const id = hold.id
    const gen = ++holdGenRef.current
    const reqId = ++holdReqIdRef.current
    setHolding(true)
    try {
      await api(`/appointments/holds/${id}`, { method: 'DELETE', clinicId: clinic.id })
      if (holdRef.current?.id === id) {
        holdRef.current = null
      }
      if (!mountedRef.current || !openRef.current || gen !== holdGenRef.current) return
      setHold(null)
      resetIdempotency()
      toast.info('Slot hold released')
    } catch (err) {
      if (!mountedRef.current || !openRef.current || gen !== holdGenRef.current) return
      setError(appointmentErrorMessage(err))
    } finally {
      if (mountedRef.current && reqId === holdReqIdRef.current) setHolding(false)
    }
  }

  function handleClose() {
    if (busy) return
    dropActiveHold()
    onClose()
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!patient) {
      setError('Select a patient before booking.')
      return
    }
    if (!branchId || !doctorId || !slot) {
      setError('Choose a branch, doctor, date, and available time slot.')
      return
    }
    // Invalidate any in-flight hold creation so it releases quietly instead of attaching after submit starts.
    holdGenRef.current += 1
    setBusy(true)
    setError(null)
    try {
      const created = await api<AppointmentListItem>('/appointments', {
        method: 'POST',
        clinicId: clinic.id,
        headers: { 'Idempotency-Key': idempotencyKeyRef.current },
        body: {
          patientId: patient.id,
          doctorId,
          branchId: slot.branchId,
          startsAt: slot.startsAt,
          appointmentType: appointmentType === 'DEFAULT' ? null : appointmentType,
          notes: notes.trim() || null,
          ...(hold ? { holdId: hold.id } : {}),
        },
      })
      // Hold is consumed server-side on success — do not DELETE it on close.
      holdRef.current = null
      setHold(null)
      await invalidateAppointments(clinic.id)
      toast.success(
        `Booked ${created.appointmentNumber} (${APPOINTMENT_STATUS_LABELS[created.status]}).`,
      )
      onBooked?.(created)
      onClose()
    } catch (err) {
      setError(appointmentErrorMessage(err))
      if (err instanceof ApiError && ['SLOT_TAKEN', 'SLOT_CONFLICT', 'HOLD_EXPIRED', 'HOLD_INVALID', 'HOLD_MISMATCH'].includes(err.code)) {
        if (err.code.startsWith('HOLD_')) {
          holdRef.current = null
          setHold(null)
        }
        setRefreshKey((k) => k + 1)
        resetIdempotency()
      }
    } finally {
      setBusy(false)
    }
  }

  const doctorOptions = filteredDoctors.length > 0 ? filteredDoctors : activeDoctors

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) handleClose() }}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={(e) => void submit(e)} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Book appointment</DialogTitle>
            <DialogDescription>
              Search for a patient and pick a live slot from the doctor’s schedule ({clinic.timezone}).
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-1.5">
            <Label htmlFor={patientInputId}>Patient</Label>
            {patient ? (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-primary/40 bg-ok/40 px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <UserRound aria-hidden className="size-4 shrink-0 text-primary" />
                  <div className="min-w-0">
                    <p className="truncate font-semibold">{patient.fullName}</p>
                    <p className="text-xs text-muted-foreground tabular-nums">{patient.phone ?? 'No phone number'}</p>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => { setPatient(null); setError(null); resetIdempotency() }}
                >
                  <X aria-hidden />
                  Change
                </Button>
              </div>
            ) : (
              <div className="grid gap-2">
                <div className="relative">
                  <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id={patientInputId}
                    type="search"
                    autoComplete="off"
                    className="pl-9"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Search patient by name (min 2 chars) or full phone number"
                  />
                </div>
                {debouncedSearch && isPartOfNumber(debouncedSearch) && (
                  <p className="text-xs text-muted-foreground">Enter the complete phone number to look it up.</p>
                )}
                {canSearch && (
                  <>
                    <p className="sr-only" aria-live="polite">
                      {patientResults.isPending
                        ? 'Searching patients…'
                        : patientResults.isError
                          ? patientResults.error.message
                          : patientResults.data.items.length === 0
                            ? 'No matching patients found.'
                            : `${patientResults.data.items.length} matching patient${patientResults.data.items.length === 1 ? '' : 's'} found.`}
                    </p>
                    <div className="max-h-48 overflow-y-auto rounded-lg border bg-card">
                      {patientResults.isPending ? (
                        <div className="grid gap-2 p-3"><Skeleton className="h-6" /><Skeleton className="h-6" /></div>
                      ) : patientResults.isError ? (
                        <p role="alert" className="p-3 text-sm text-destructive">{patientResults.error.message}</p>
                      ) : patientResults.data.items.length === 0 ? (
                        <Empty>No active patient matches this search.</Empty>
                      ) : (
                        <ul className="divide-y" aria-label="Matching patients">
                          {patientResults.data.items.map((item) => (
                            <li key={item.id}>
                              <button
                                type="button"
                                disabled={!item.isActive}
                                onClick={() => {
                                  setPatient({ id: item.id, fullName: item.fullName, phone: item.phone })
                                  setSearchText('')
                                  setError(null)
                                  resetIdempotency()
                                }}
                                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <span className="min-w-0">
                                  <span className="block truncate font-medium">{item.fullName}</span>
                                  <span className="block text-xs text-muted-foreground tabular-nums">{item.phone ?? 'No phone'}</span>
                                </span>
                                <span className="flex shrink-0 items-center gap-1.5">
                                  {item.isMinor && <Chip tone="bg-secondary">Under 18</Chip>}
                                  {!item.isActive && <Chip tone="bg-muted text-muted-foreground">Inactive</Chip>}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor={branchIdLabel}>Branch</Label>
              <Select
                disabled={busy}
                value={branchId}
                onValueChange={(v) => {
                  dropActiveHold()
                  setBranchId(v)
                  setSlot(null)
                  setError(null)
                  resetIdempotency()
                }}
              >
                <SelectTrigger id={branchIdLabel} className="w-full"><SelectValue placeholder="Choose a branch" /></SelectTrigger>
                <SelectContent position="popper">
                  {activeBranches.map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={doctorIdLabel}>Doctor</Label>
              <Select
                disabled={busy}
                value={doctorId}
                onValueChange={(v) => {
                  dropActiveHold()
                  setDoctorId(v)
                  setSlot(null)
                  setError(null)
                  resetIdempotency()
                }}
              >
                <SelectTrigger id={doctorIdLabel} className="w-full"><SelectValue placeholder="Choose a doctor" /></SelectTrigger>
                <SelectContent position="popper">
                  {doctorOptions.map((d) => <SelectItem key={d.id} value={d.id}>{d.displayName}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={dateId}>Date</Label>
              <Input
                id={dateId}
                type="date"
                disabled={busy}
                min={todayIn(clinic.timezone)}
                value={date}
                onChange={(e) => {
                  dropActiveHold()
                  setDate(e.target.value)
                  setSlot(null)
                  setError(null)
                  resetIdempotency()
                }}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={typeId}>Appointment type</Label>
              <Select
                disabled={busy}
                value={appointmentType}
                onValueChange={(v) => {
                  dropActiveHold()
                  setAppointmentType(v)
                  setSlot(null)
                  setError(null)
                  resetIdempotency()
                }}
              >
                <SelectTrigger id={typeId} className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="DEFAULT">Standard consultation</SelectItem>
                  {appointmentTypes.map((t) => (
                    <SelectItem key={t.code} value={t.code}>
                      {t.label} ({t.durationMinutes} min)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">Available slots</span>
              {slot && !hold && (
                <Button type="button" size="sm" variant="outline" disabled={holding || busy} onClick={() => void createCheckoutHold()}>
                  <Lock aria-hidden />
                  {holding ? 'Holding…' : 'Hold slot (10 min)'}
                </Button>
              )}
              {hold && holdCountdown && (
                <div className="flex flex-wrap items-center gap-2">
                  <ExpiryChip label={`Held · ${holdCountdown.label}`} expired={holdCountdown.expired} urgent={holdCountdown.urgent} />
                  <Button type="button" size="sm" variant="ghost" disabled={holding || busy} onClick={() => void releaseCheckoutHold()}>
                    <LockOpen aria-hidden />
                    Release
                  </Button>
                </div>
              )}
            </div>
            <SlotPicker
              clinicId={clinic.id}
              timeZone={clinic.timezone}
              doctorId={doctorId}
              branchId={branchId}
              date={date}
              appointmentType={appointmentType === 'DEFAULT' ? null : appointmentType}
              selectedStartsAt={slot?.startsAt ?? null}
              preferredTime={open ? initialTime : undefined}
              onSelect={handleSlotSelect}
              refreshKey={refreshKey}
              disabled={busy}
            />
            {slot && (
              <p className="text-sm text-muted-foreground tabular-nums">
                Selected: <strong className="text-foreground">{formatDateTime(slot.startsAt, clinic.timezone)}</strong>
              </p>
            )}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor={notesId}>Booking notes (optional)</Label>
            <Textarea
              id={notesId}
              rows={2}
              maxLength={500}
              value={notes}
              onChange={(e) => { setNotes(e.target.value); resetIdempotency() }}
              placeholder="e.g. Wheelchair access requested, follow-up visit"
            />
            <p className="text-xs text-muted-foreground">
              Do not enter diagnoses, prescriptions, or clinical notes.
            </p>
          </div>

          {error && <InlineAlert>{error}</InlineAlert>}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={handleClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !patient || !slot}>
              <CalendarPlus aria-hidden />
              {busy ? 'Booking…' : 'Confirm booking'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

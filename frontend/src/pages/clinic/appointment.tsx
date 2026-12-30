import { useMutation, useQuery } from '@tanstack/react-query'
import {
  ArrowLeft, ArrowRight, Bell, CalendarClock, Check, CheckCircle2, History, Mail, MapPin, Phone, RefreshCw, Stethoscope,
  UserRound, UserX, XCircle,
} from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { toast } from 'sonner'
import {
  appointmentErrorMessage, ApproveAppointmentDialog, CancelAppointmentDialog, ExpiryChip, RejectAppointmentDialog,
  RescheduleAppointmentDialog, SuggestAlternativeDialog, useNowTick,
} from '@/components/appointment-dialogs'
import { Chip, Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api, query } from '@/lib/api'
import {
  APPOINTMENT_SOURCE_LABELS, APPOINTMENT_STATUS_LABELS, APPOINTMENT_STATUS_TONES,
  formatExpiryCountdown, getAllowedAppointmentActions, invalidateAppointments, type AppointmentAction,
} from '@/lib/appointments'
import { formatClock, formatDateTime, formatPhone } from '@/lib/format'
import { CHANNEL_LABELS, DELIVERY_STATUS_LABELS, DELIVERY_STATUS_TONES, formatEventLabel } from '@/lib/notifications'
import { useClinic } from '@/lib/session'
import type { AppointmentDetail, AppointmentHistory, AppointmentRescheduleRequest, PatientSearchItem, Role } from '@/lib/types'

function actorFor(roles: readonly Role[], canApproveFlag: boolean) {
  const isDoctorOnly = roles.includes('DOCTOR') && !roles.includes('CLINIC_ADMIN') && !roles.includes('RECEPTIONIST')
  return {
    roles,
    approvesAppointments: false,
    canApprove: canApproveFlag,
    ...(isDoctorOnly && canApproveFlag ? { membershipId: 'self', appointmentDoctorMembershipId: 'self' } : {}),
  }
}

type ActiveDialog = 'approve' | 'reject' | 'reschedule' | 'suggest' | 'cancel' | 'reassign' | null

export function AppointmentPage() {
  const clinic = useClinic()
  const { appointmentId = '' } = useParams()
  const base = `/c/${clinic.id}`

  const [dialog, setDialog] = useState<ActiveDialog>(null)
  const [busy, setBusy] = useState(false)

  const appointment = useQuery({
    queryKey: ['clinic', clinic.id, 'appointments', 'detail', appointmentId],
    enabled: Boolean(appointmentId),
    queryFn: () => api<AppointmentDetail>(`/appointments/${appointmentId}`, { clinicId: clinic.id }),
  })

  const history = useQuery({
    queryKey: ['clinic', clinic.id, 'appointments', 'history', appointmentId],
    enabled: Boolean(appointmentId),
    queryFn: () => api<AppointmentHistory>(`/appointments/${appointmentId}/history`, { clinicId: clinic.id }),
  })

  const data = appointment.data
  const pendingReschedule = data?.rescheduleRequests.find((r) => r.status === 'PENDING') ?? null
  const hasActiveCountdown = Boolean(
    (data?.status === 'PENDING_APPROVAL' && data.approvalExpiresAt)
    || (data?.status === 'RESCHEDULE_REQUESTED' && pendingReschedule?.expiresAt),
  )
  const nowMs = useNowTick(hasActiveCountdown)

  const retryDelivery = useMutation({
    mutationFn: (id: string) => api(`/notification-deliveries/${id}/retry`, { method: 'POST', clinicId: clinic.id }),
    onSuccess: async () => {
      toast.success('Notification re-queued for retry')
      await appointment.refetch()
    },
    onError: (err) => toast.error(appointmentErrorMessage(err)),
  })

  const checkIn = useMutation({
    mutationFn: (allowLate: boolean) => api<{ queueEntry: { queueLabel: string } }>(`/appointments/${appointmentId}/check-in`, {
      method: 'POST',
      clinicId: clinic.id,
      body: { method: 'RECEPTION', allowLate },
    }),
    onSuccess: async (res) => {
      toast.success(`Checked in — Queue #${res.queueEntry.queueLabel}`)
      await appointment.refetch()
    },
    onError: (err) => toast.error(appointmentErrorMessage(err)),
  })

  const checkOut = useMutation({
    mutationFn: () => api(`/appointments/${appointmentId}/check-out`, { method: 'POST', clinicId: clinic.id, body: {} }),
    onSuccess: async () => {
      toast.success('Check-out recorded')
      await appointment.refetch()
    },
    onError: (err) => toast.error(appointmentErrorMessage(err)),
  })

  async function markOutcome(outcome: 'complete' | 'no-show') {
    if (!data) return
    setBusy(true)
    try {
      await api(`/appointments/${data.id}/${outcome}`, { method: 'POST', clinicId: clinic.id })
      await invalidateAppointments(clinic.id)
      toast.success(outcome === 'complete' ? 'Marked completed' : 'Marked no-show')
    } catch (err) {
      toast.error(appointmentErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  function handleAction(action: AppointmentAction) {
    switch (action) {
      case 'approve':
      case 'approveReschedule':
        setDialog('approve')
        return
      case 'reject':
        setDialog('reject')
        return
      case 'reschedule':
        setDialog('reschedule')
        return
      case 'suggestAlternative':
        setDialog('suggest')
        return
      case 'cancel':
        setDialog('cancel')
        return
      case 'complete':
        void markOutcome('complete')
        return
      case 'noShow':
        void markOutcome('no-show')
        return
    }
  }

  return (
    <>
      <div className="mb-4">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link to={`${base}/appointments`}>
            <ArrowLeft aria-hidden />
            Back to appointments
          </Link>
        </Button>
      </div>

      <Loaded query={appointment}>
        {(appt) => {
          const actions = getAllowedAppointmentActions(appt, actorFor(clinic.roles, appt.canApprove), nowMs)
          const approvalCountdown = appt.status === 'PENDING_APPROVAL'
            ? formatExpiryCountdown(appt.approvalExpiresAt, nowMs)
            : null
          const rescheduleCountdown = appt.status === 'RESCHEDULE_REQUESTED'
            ? formatExpiryCountdown(pendingReschedule?.expiresAt, nowMs)
            : null
          const durationMinutes = Math.round(
            (new Date(appt.endsAt).getTime() - new Date(appt.startsAt).getTime()) / 60_000,
          )

          return (
            <>
              <PageHeader
                title={appt.appointmentNumber}
                note={(
                  <span className="mt-1 flex flex-wrap items-center gap-2">
                    <StatusBadge tone={APPOINTMENT_STATUS_TONES[appt.status]}>
                      {APPOINTMENT_STATUS_LABELS[appt.status]}
                    </StatusBadge>
                    <Chip tone="bg-secondary text-secondary-foreground">{APPOINTMENT_SOURCE_LABELS[appt.source]}</Chip>
                    {appt.isWalkIn && <Chip tone="bg-pending text-pending-foreground">Walk-in</Chip>}
                    {appt.priority && appt.priority !== 'NORMAL' && <Chip tone="bg-alert text-alert-foreground">{appt.priority}</Chip>}
                    {appt.queueEntry && <Chip tone="bg-ok text-ok-foreground">Queue #{appt.queueEntry.queueLabel}</Chip>}
                    {appt.appointmentType && <Chip tone="bg-muted text-muted-foreground">{appt.appointmentType}</Chip>}
                    {approvalCountdown && (
                      <ExpiryChip
                        label={`Approval: ${approvalCountdown.label}`}
                        expired={approvalCountdown.expired}
                        urgent={approvalCountdown.urgent}
                      />
                    )}
                    {rescheduleCountdown && (
                      <ExpiryChip
                        label={`Reschedule: ${rescheduleCountdown.label}`}
                        expired={rescheduleCountdown.expired}
                        urgent={rescheduleCountdown.urgent}
                      />
                    )}
                  </span>
                )}
                art="calendar"
              >
                {clinic.can('appointment:manage') && appt.status === 'CONFIRMED' && !appt.checkIn && (
                  <Button variant="outline" disabled={checkIn.isPending} onClick={() => checkIn.mutate(true)}>
                    Check in
                  </Button>
                )}
                {clinic.can('appointment:manage') && appt.checkIn && !appt.checkIn.checkedOutAt && (
                  <Button variant="outline" disabled={checkOut.isPending} onClick={() => checkOut.mutate()}>
                    Check out
                  </Button>
                )}
                {actions.map((action) => (
                  <ActionButton
                    key={action}
                    action={action}
                    busy={busy}
                    onClick={() => handleAction(action)}
                  />
                ))}
              </PageHeader>

              <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
                <div className="grid gap-6">
                  <Panel title="Appointment details">
                    <dl className="grid gap-4 p-5 sm:grid-cols-2">
                      <div>
                        <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">
                          <CalendarClock aria-hidden className="size-4" />
                          Date &amp; time
                        </dt>
                        <dd className="mt-1 font-medium tabular-nums">
                          {formatDateTime(appt.startsAt, clinic.timezone)} – {formatClock(appt.endsAt, clinic.timezone)}
                          <span className="block text-sm font-normal text-muted-foreground">
                            {durationMinutes} min · {clinic.timezone}
                          </span>
                        </dd>
                      </div>
                      <div>
                        <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">
                          <MapPin aria-hidden className="size-4" />
                          Branch
                        </dt>
                        <dd className="mt-1 font-medium">{appt.branch.name}</dd>
                      </div>
                      <div>
                        <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">
                          <Stethoscope aria-hidden className="size-4" />
                          Doctor
                        </dt>
                        <dd className="mt-1 font-medium">
                          {clinic.can('doctor:read-all') ? (
                            <Link to={`${base}/doctors/${appt.doctor.id}`} className="text-primary underline-offset-4 hover:underline">
                              {appt.doctor.displayName}
                            </Link>
                          ) : appt.doctor.displayName}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-sm text-muted-foreground">Reschedules</dt>
                        <dd className="mt-1 font-medium tabular-nums">{appt.rescheduleCount}</dd>
                      </div>
                      <div>
                        <dt className="text-sm text-muted-foreground">Created by</dt>
                        <dd className="mt-1 text-sm font-medium">{appt.createdByName ?? 'System'}</dd>
                      </div>
                      <div>
                        <dt className="text-sm text-muted-foreground">Last modified by</dt>
                        <dd className="mt-1 text-sm font-medium">
                          {appt.lastModifiedByName ?? '—'}
                          {appt.lastModifiedAt && (
                            <span className="block text-xs font-normal text-muted-foreground tabular-nums">
                              {formatDateTime(appt.lastModifiedAt, clinic.timezone)}
                            </span>
                          )}
                        </dd>
                      </div>
                      {appt.notes && (
                        <div className="sm:col-span-2">
                          <dt className="text-sm text-muted-foreground">Booking notes</dt>
                          <dd className="mt-1 rounded-lg bg-muted/50 px-3 py-2 text-sm whitespace-pre-wrap">{appt.notes}</dd>
                        </div>
                      )}
                      {appt.decisionReason && (
                        <div className="sm:col-span-2">
                          <dt className="text-sm text-muted-foreground">Decision reason</dt>
                          <dd className="mt-1 rounded-lg border border-destructive/30 bg-alert/50 px-3 py-2 text-sm">
                            {appt.decisionReason}
                          </dd>
                        </div>
                      )}
                    </dl>
                  </Panel>

                  <Panel title="Arrival & queue status">
                    <dl className="grid gap-4 p-5 text-sm sm:grid-cols-2">
                      <div>
                        <dt className="text-muted-foreground">Check-in status</dt>
                        <dd className="mt-1 font-medium">
                          {appt.checkIn ? (
                            <>
                              Checked in ({appt.checkIn.method.replaceAll('_', ' ')})
                              <span className="block text-xs font-normal text-muted-foreground tabular-nums">
                                {formatDateTime(appt.checkIn.checkedInAt, clinic.timezone)}
                                {appt.checkIn.isLate ? ' · Late arrival' : appt.checkIn.isEarly ? ' · Early arrival' : ''}
                              </span>
                            </>
                          ) : 'Not arrived'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Queue</dt>
                        <dd className="mt-1 font-medium tabular-nums">
                          {appt.queueEntry ? (
                            <>
                              #{appt.queueEntry.queueLabel} · {appt.queueEntry.status.replaceAll('_', ' ')}
                            </>
                          ) : 'Not queued'}
                        </dd>
                      </div>
                      {appt.checkIn?.checkedOutAt && (
                        <div>
                          <dt className="text-muted-foreground">Checked out</dt>
                          <dd className="mt-1 tabular-nums">{formatDateTime(appt.checkIn.checkedOutAt, clinic.timezone)}</dd>
                        </div>
                      )}
                      {appt.noShowReview && (
                        <div>
                          <dt className="text-muted-foreground">No-show review</dt>
                          <dd className="mt-1 font-medium">{appt.noShowReview.status.replaceAll('_', ' ')}</dd>
                        </div>
                      )}
                      {appt.visitReason && (
                        <div className="sm:col-span-2">
                          <dt className="text-muted-foreground">Visit category</dt>
                          <dd className="mt-1">{appt.visitReason}</dd>
                        </div>
                      )}
                    </dl>
                  </Panel>

                  <Panel
                    title="Patient"
                    action={clinic.can('appointment:manage') ? (
                      <Button size="sm" variant="outline" onClick={() => setDialog('reassign')}>
                        Change patient
                      </Button>
                    ) : undefined}
                  >
                    {(appt.activeDuplicateCount ?? 0) > 0 && (
                      <div role="alert" className="border-b border-destructive/25 bg-alert/50 px-5 py-2.5 text-xs font-medium text-alert-foreground">
                        Possible duplicate booking: this patient has {appt.activeDuplicateCount} other active upcoming appointment(s).
                      </div>
                    )}
                    <dl className="grid gap-4 p-5 sm:grid-cols-2">
                      <div>
                        <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">
                          <UserRound aria-hidden className="size-4" />
                          Name
                        </dt>
                        <dd className="mt-1 flex flex-wrap items-center gap-2 font-medium">
                          {clinic.can('patient:read') ? (
                            <Link to={`${base}/patients/${appt.patient.id}`} className="text-primary underline-offset-4 hover:underline">
                              {appt.patient.fullName}
                            </Link>
                          ) : appt.patient.fullName}
                          {appt.patient.familyRelationship && (
                            <Chip tone="bg-secondary text-secondary-foreground">
                              {appt.patient.familyRelationship.charAt(0) + appt.patient.familyRelationship.slice(1).toLowerCase()}
                            </Chip>
                          )}
                          {!appt.patient.isActive && <Chip tone="bg-muted text-muted-foreground">Inactive</Chip>}
                        </dd>
                      </div>
                      <div>
                        <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">
                          <Phone aria-hidden className="size-4" />
                          Phone
                        </dt>
                        <dd className="mt-1 font-medium tabular-nums">
                          {formatPhone(appt.patient.phone) ?? 'No phone number'}
                          <span className="block text-xs font-normal text-muted-foreground">
                            Full number access is logged.
                          </span>
                        </dd>
                      </div>
                      {appt.patient.email && (
                        <div className="sm:col-span-2">
                          <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">
                            <Mail aria-hidden className="size-4" />
                            Email
                          </dt>
                          <dd className="mt-1 break-all">{appt.patient.email}</dd>
                        </div>
                      )}
                    </dl>
                  </Panel>

                  {appt.cancellation && (
                    <Panel title="Cancellation record">
                      <dl className="grid gap-3 p-5 text-sm sm:grid-cols-2">
                        <div>
                          <dt className="text-muted-foreground">Cancelled by</dt>
                          <dd className="mt-0.5 font-medium">{appt.cancellation.cancelledByRole.replaceAll('_', ' ')}</dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">Cancelled at</dt>
                          <dd className="mt-0.5 font-medium tabular-nums">{formatDateTime(appt.cancellation.createdAt, clinic.timezone)}</dd>
                        </div>
                        <div className="sm:col-span-2">
                          <dt className="text-muted-foreground">Reason</dt>
                          <dd className="mt-1 rounded-lg bg-muted/50 px-3 py-2 whitespace-pre-wrap">{appt.cancellation.reason}</dd>
                        </div>
                      </dl>
                    </Panel>
                  )}

                  {appt.rescheduleRequests.length > 0 && (
                    <Panel title="Reschedule requests">
                      <ul className="divide-y">
                        {appt.rescheduleRequests.map((req) => (
                          <RescheduleDiffRow key={req.id} req={req} timeZone={clinic.timezone} nowMs={nowMs} />
                        ))}
                      </ul>
                    </Panel>
                  )}

                  <Panel title="Notification history">
                    {(appt.notificationDeliveries ?? []).length === 0 ? (
                      <div className="flex items-center gap-2 p-5 text-sm text-muted-foreground">
                        <Bell aria-hidden className="size-4 shrink-0" />
                        <span>No outbound notifications recorded for this appointment yet.</span>
                      </div>
                    ) : (
                      <ul className="divide-y">
                        {(appt.notificationDeliveries ?? []).map((d) => (
                          <li key={d.id} className="grid gap-2 p-4 text-sm">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <Chip tone="bg-muted text-muted-foreground">{CHANNEL_LABELS[d.channel]}</Chip>
                                <span className="font-medium">{formatEventLabel(d.eventType)}</span>
                                {d.language && (
                                  <span className="rounded bg-secondary px-1.5 py-0.5 text-xs uppercase text-secondary-foreground">
                                    {d.language}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                <Chip tone={DELIVERY_STATUS_TONES[d.status]}>{DELIVERY_STATUS_LABELS[d.status]}</Chip>
                                {d.status === 'FAILED' && appt.canRetryNotifications && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={retryDelivery.isPending}
                                    onClick={() => retryDelivery.mutate(d.id)}
                                  >
                                    <RefreshCw aria-hidden className="size-3.5" />
                                    Retry
                                  </Button>
                                )}
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
                              {d.recipientMasked && <span>To: {d.recipientMasked}</span>}
                              <span>Attempts: {d.attemptCount}/{d.maxAttempts}</span>
                              {d.acceptedAt && <span>Accepted: {formatDateTime(d.acceptedAt, clinic.timezone)}</span>}
                              {d.sentAt && <span>Sent: {formatDateTime(d.sentAt, clinic.timezone)}</span>}
                              {d.deliveredAt && <span>Delivered: {formatDateTime(d.deliveredAt, clinic.timezone)}</span>}
                              {d.providerMessageId && <span className="font-mono break-all">ID: {d.providerMessageId}</span>}
                            </div>
                            {d.failureReason && (
                              <p className="rounded-md bg-alert/50 px-2.5 py-1.5 text-xs text-alert-foreground break-words">
                                {d.failureReason}
                                {d.failureCode === 'NO_PRIVACY_NOTICE' && clinic.can('clinic:update') && (
                                  <>
                                    {' '}
                                    <Link to={`/c/${clinic.id}/settings/privacy`} className="font-semibold underline underline-offset-2">
                                      Publish privacy notice
                                    </Link>
                                  </>
                                )}
                              </p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </Panel>
                </div>

                <Panel title="Status history">
                  <Loaded query={history}>
                    {(h) => h.statusLogs.length === 0 ? (
                      <p className="p-5 text-sm text-muted-foreground">No history recorded yet.</p>
                    ) : (
                      <ol className="relative grid gap-4 p-5 before:absolute before:top-7 before:bottom-7 before:left-7 before:w-px before:bg-border">
                        {h.statusLogs.map((log) => (
                          <li key={log.id} className="relative flex gap-3.5 pl-6">
                            <span
                              aria-hidden
                              className="absolute top-1 left-0.5 grid size-4 place-content-center rounded-full border-2 border-card bg-primary"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <StatusBadge tone={APPOINTMENT_STATUS_TONES[log.toStatus]}>
                                  {APPOINTMENT_STATUS_LABELS[log.toStatus]}
                                </StatusBadge>
                                {log.fromStatus && (
                                  <span className="text-xs text-muted-foreground">
                                    from {APPOINTMENT_STATUS_LABELS[log.fromStatus]}
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 text-sm">
                                <span className="font-medium">
                                  {log.actorType === 'SYSTEM' ? 'System' : log.actorName ?? 'Staff'}
                                </span>
                                {' · '}
                                <time dateTime={log.createdAt} className="text-muted-foreground tabular-nums">
                                  {formatDateTime(log.createdAt, clinic.timezone)}
                                </time>
                              </p>
                              {log.reason && (
                                <p className="mt-1 rounded-md bg-muted/60 px-2.5 py-1.5 text-sm text-muted-foreground whitespace-pre-wrap">
                                  {log.reason}
                                </p>
                              )}
                            </div>
                          </li>
                        ))}
                      </ol>
                    )}
                  </Loaded>
                  <div className="flex items-center gap-1.5 border-t px-5 py-3 text-xs text-muted-foreground">
                    <History aria-hidden className="size-3.5" />
                    <span>All transitions are audit-logged immutably.</span>
                  </div>
                </Panel>
              </div>

              <ApproveAppointmentDialog
                open={dialog === 'approve'}
                appointment={appt}
                pendingReschedule={pendingReschedule}
                onClose={() => setDialog(null)}
              />
              <RejectAppointmentDialog
                open={dialog === 'reject'}
                appointment={appt}
                onClose={() => setDialog(null)}
              />
              <RescheduleAppointmentDialog
                open={dialog === 'reschedule'}
                appointment={appt}
                onClose={() => setDialog(null)}
              />
              <SuggestAlternativeDialog
                open={dialog === 'suggest'}
                appointment={appt}
                onClose={() => setDialog(null)}
              />
              <CancelAppointmentDialog
                open={dialog === 'cancel'}
                appointment={appt}
                onClose={() => setDialog(null)}
              />
              {clinic.can('appointment:manage') && (
                <ReassignPatientDialog
                  open={dialog === 'reassign'}
                  clinicId={clinic.id}
                  appointmentId={appt.id}
                  currentPatientId={appt.patient.id}
                  onClose={() => setDialog(null)}
                />
              )}
            </>
          )
        }}
      </Loaded>
    </>
  )
}

function ReassignPatientDialog({
  open,
  clinicId,
  appointmentId,
  currentPatientId,
  onClose,
}: {
  open: boolean
  clinicId: string
  appointmentId: string
  currentPatientId: string
  onClose: () => void
}) {
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [reason, setReason] = useState('')
  const [allowDuplicate, setAllowDuplicate] = useState(false)
  const [results, setResults] = useState<PatientSearchItem[]>([])
  const [busy, setBusy] = useState(false)

  const runSearch = async (term: string) => {
    setSearch(term)
    if (term.trim().length < 2) {
      setResults([])
      return
    }
    try {
      const res = await api<{ items: PatientSearchItem[] }>(`/clinic/patients/search${query({ q: term.trim(), limit: 10 })}`, { clinicId })
      setResults(res.items.filter((p) => p.id !== currentPatientId && p.isActive))
    } catch {
      setResults([])
    }
  }

  const submit = async () => {
    if (!selectedId) return
    setBusy(true)
    try {
      await api(`/appointments/${appointmentId}/reassign-patient`, {
        method: 'POST',
        clinicId,
        body: {
          patientId: selectedId,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
          ...(allowDuplicate ? { allowDuplicateActive: true } : {}),
        },
      })
      toast.success('Appointment reassigned to the selected patient.')
      await invalidateAppointments(clinicId)
      onClose()
    } catch (err) {
      toast.error(appointmentErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen && !busy) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Change linked patient</DialogTitle>
          <DialogDescription>
            Correct a mistaken patient association with full audit history. Family members stay separate patient records.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="reassign-search">Search patient by name or full phone</Label>
            <Input
              id="reassign-search"
              value={search}
              onChange={(e) => void runSearch(e.target.value)}
              placeholder="Enter at least 2 characters…"
            />
          </div>
          {results.length > 0 && (
            <ul className="max-h-44 divide-y overflow-y-auto rounded-lg border">
              {results.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(p.id)}
                    className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm ${selectedId === p.id ? 'bg-ok/50 font-semibold' : 'hover:bg-muted/50'}`}
                  >
                    <span>{p.fullName}</span>
                    <span className="font-mono text-xs text-muted-foreground">{p.phone ?? 'No phone'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="reassign-reason">Reason (optional)</Label>
            <Input
              id="reassign-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Booked under self instead of father"
            />
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
            <Checkbox checked={allowDuplicate} onCheckedChange={(v) => setAllowDuplicate(v === true)} />
            <span>Allow if target patient already has an active upcoming appointment</span>
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={!selectedId || busy} onClick={() => void submit()}>
            {busy ? 'Saving…' : 'Reassign patient'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RescheduleDiffRow({
  req,
  timeZone,
  nowMs,
}: {
  req: AppointmentRescheduleRequest
  timeZone: string
  nowMs: number
}) {
  const isPending = req.status === 'PENDING'
  const countdown = isPending ? formatExpiryCountdown(req.expiresAt, nowMs) : null
  return (
    <li className={isPending ? 'bg-pending/30 p-5' : 'p-5'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Chip tone={isPending ? 'bg-pending text-pending-foreground' : req.status === 'APPROVED' ? 'bg-ok text-ok-foreground' : 'bg-secondary text-secondary-foreground'}>
            {req.status}
          </Chip>
          <span className="text-xs text-muted-foreground">by {req.initiatedByRole.replaceAll('_', ' ')}</span>
        </div>
        {countdown && <ExpiryChip label={countdown.label} expired={countdown.expired} urgent={countdown.urgent} />}
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
        <div className="rounded-lg border bg-card p-3 text-sm">
          <p className="text-xs font-medium text-muted-foreground">Previous</p>
          <p className="mt-0.5 font-medium tabular-nums">{formatDateTime(req.previousStartsAt, timeZone)}</p>
          <p className="text-muted-foreground">{req.previousBranch.name}</p>
          {req.previousDoctor && req.proposedDoctor && req.previousDoctor.id !== req.proposedDoctor.id && (
            <p className="text-xs text-muted-foreground">{req.previousDoctor.displayName}</p>
          )}
        </div>
        <ArrowRight aria-hidden className="mx-auto size-4 text-muted-foreground max-sm:rotate-90" />
        <div className="rounded-lg border border-primary/30 bg-card p-3 text-sm">
          <p className="text-xs font-medium text-primary">Proposed</p>
          <p className="mt-0.5 font-medium tabular-nums">{formatDateTime(req.proposedStartsAt, timeZone)}</p>
          <p className="text-muted-foreground">{req.proposedBranch.name}</p>
          {req.previousDoctor && req.proposedDoctor && req.previousDoctor.id !== req.proposedDoctor.id && (
            <p className="text-xs font-medium text-primary">{req.proposedDoctor.displayName}</p>
          )}
        </div>
      </div>
      {req.reason && (
        <p className="mt-2.5 text-sm text-muted-foreground">
          <strong className="text-foreground">Note:</strong> {req.reason}
        </p>
      )}
      {req.decisionNote && (
        <p className="mt-1 text-sm text-muted-foreground">
          <strong className="text-foreground">Decision note:</strong> {req.decisionNote}
        </p>
      )}
    </li>
  )
}

function ActionButton({
  action,
  busy,
  onClick,
}: {
  action: AppointmentAction
  busy: boolean
  onClick: () => void
}) {
  switch (action) {
    case 'approve':
      return <Button disabled={busy} onClick={onClick}><Check aria-hidden />Approve</Button>
    case 'approveReschedule':
      return <Button disabled={busy} onClick={onClick}><Check aria-hidden />Approve reschedule</Button>
    case 'reject':
      return <Button variant="outline" disabled={busy} onClick={onClick}><XCircle aria-hidden />Reject</Button>
    case 'suggestAlternative':
      return <Button variant="outline" disabled={busy} onClick={onClick}><CalendarClock aria-hidden />Suggest alternative</Button>
    case 'reschedule':
      return <Button variant="outline" disabled={busy} onClick={onClick}><RefreshCw aria-hidden />Reschedule</Button>
    case 'complete':
      return <Button disabled={busy} onClick={onClick}><CheckCircle2 aria-hidden />Mark completed</Button>
    case 'noShow':
      return <Button variant="outline" disabled={busy} onClick={onClick}><UserX aria-hidden />No-show</Button>
    case 'cancel':
      return <Button variant="outline" disabled={busy} onClick={onClick}><XCircle aria-hidden />Cancel</Button>
  }
}

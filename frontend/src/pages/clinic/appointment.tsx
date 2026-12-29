import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft, ArrowRight, CalendarClock, Check, CheckCircle2, History, Mail, MapPin, Phone, RefreshCw, Stethoscope,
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
import { api } from '@/lib/api'
import {
  APPOINTMENT_SOURCE_LABELS, APPOINTMENT_STATUS_LABELS, APPOINTMENT_STATUS_TONES,
  formatExpiryCountdown, getAllowedAppointmentActions, invalidateAppointments, type AppointmentAction,
} from '@/lib/appointments'
import { formatClock, formatDateTime, formatPhone } from '@/lib/format'
import { useClinic } from '@/lib/session'
import type { AppointmentDetail, AppointmentHistory, AppointmentRescheduleRequest, Role } from '@/lib/types'

function actorFor(roles: readonly Role[], canApproveFlag: boolean) {
  const isDoctorOnly = roles.includes('DOCTOR') && !roles.includes('CLINIC_ADMIN') && !roles.includes('RECEPTIONIST')
  return {
    roles,
    approvesAppointments: false,
    canApprove: canApproveFlag,
    ...(isDoctorOnly && canApproveFlag ? { membershipId: 'self', appointmentDoctorMembershipId: 'self' } : {}),
  }
}

type ActiveDialog = 'approve' | 'reject' | 'reschedule' | 'suggest' | 'cancel' | null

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

                  <Panel title="Patient">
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
            </>
          )
        }}
      </Loaded>
    </>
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
        </div>
        <ArrowRight aria-hidden className="mx-auto size-4 text-muted-foreground max-sm:rotate-90" />
        <div className="rounded-lg border border-primary/30 bg-card p-3 text-sm">
          <p className="text-xs font-medium text-primary">Proposed</p>
          <p className="mt-0.5 font-medium tabular-nums">{formatDateTime(req.proposedStartsAt, timeZone)}</p>
          <p className="text-muted-foreground">{req.proposedBranch.name}</p>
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

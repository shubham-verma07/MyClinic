import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { AlertTriangle, CalendarClock, Check, Eye, XCircle } from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import * as m from 'motion/react-m'
import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import {
  appointmentErrorMessage, ExpiryChip, InlineAlert, RejectAppointmentDialog, SuggestAlternativeDialog, useNowTick,
} from '@/components/appointment-dialogs'
import { Chip, EmptyState, Filter, Loaded, PageHeader, Pager, Panel } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { api, ApiError, query } from '@/lib/api'
import {
  APPOINTMENT_SOURCE_LABELS, createIdempotencyKey, formatExpiryCountdown, invalidateAppointments,
} from '@/lib/appointments'
import { formatClock, formatDateTime } from '@/lib/format'
import { listItem } from '@/lib/motion'
import { doctorNamesQuery } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import { branchesQuery } from '@/pages/clinic/branches'
import type { AppointmentListItem, Page } from '@/lib/types'
import { cn } from '@/lib/utils'

const PAGE_SIZE = 20

export function ApprovalsPage() {
  const clinic = useClinic()
  const base = `/c/${clinic.id}`
  const seesAllDoctors = clinic.can('doctor:read-all')

  const [doctorId, setDoctorId] = useState('')
  const [branchId, setBranchId] = useState('')
  const [page, setPage] = useState(1)
  const [approvingIds, setApprovingIds] = useState<Set<string>>(() => new Set())
  const [rowErrors, setRowErrors] = useState<Record<string, { message: string; alternatives?: { startsAt: string; endsAt: string }[] }>>({})
  const [rejectTarget, setRejectTarget] = useState<AppointmentListItem | null>(null)
  const [suggestTarget, setSuggestTarget] = useState<AppointmentListItem | null>(null)
  const idempotencyKeysRef = useRef<Map<string, string>>(new Map())

  const branches = useQuery(branchesQuery(clinic.id))
  const doctors = useQuery({ ...doctorNamesQuery(clinic.id), enabled: seesAllDoctors })
  const privacyNotices = useQuery({
    queryKey: ['clinic', clinic.id, 'privacy', 'notices'],
    queryFn: () => api<{ id: string }[]>('/clinic/privacy/notices', { clinicId: clinic.id }),
  })
  const missingPrivacyNotice = privacyNotices.isSuccess && privacyNotices.data.length === 0

  const queue = useQuery({
    queryKey: ['clinic', clinic.id, 'appointments', 'pending-approval', doctorId, branchId, page],
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
    queryFn: () => api<Page<AppointmentListItem>>(
      `/appointments/pending-approval${query({
        doctorId: seesAllDoctors ? doctorId || undefined : undefined,
        branchId: branchId || undefined,
        page,
        pageSize: PAGE_SIZE,
      })}`,
      { clinicId: clinic.id },
    ),
  })

  const items = queue.data?.items ?? []
  const nowMs = useNowTick(items.some((item) => Boolean(item.approvalExpiresAt)))

  const doctorOptions = Object.fromEntries((doctors.data?.items ?? []).map((d) => [d.id, d.displayName]))
  const branchOptions = Object.fromEntries((branches.data ?? []).map((b) => [b.id, b.name]))

  async function quickApprove(item: AppointmentListItem) {
    if (approvingIds.has(item.id)) return
    let key = idempotencyKeysRef.current.get(item.id)
    if (!key) {
      key = createIdempotencyKey()
      idempotencyKeysRef.current.set(item.id, key)
    }
    setApprovingIds((prev) => {
      const next = new Set(prev)
      next.add(item.id)
      return next
    })
    setRowErrors((prev) => {
      const next = { ...prev }
      delete next[item.id]
      return next
    })
    try {
      await api(`/appointments/${item.id}/approve`, {
        method: 'POST',
        clinicId: clinic.id,
        headers: { 'Idempotency-Key': key },
      })
      idempotencyKeysRef.current.delete(item.id)
      await invalidateAppointments(clinic.id)
      if (missingPrivacyNotice) {
        toast.warning(`Approved ${item.appointmentNumber}, but patient confirmation is skipped until a privacy notice is published.`)
      } else {
        toast.success(`Approved ${item.appointmentNumber}`)
      }
    } catch (err) {
      const msg = appointmentErrorMessage(err)
      const details = err instanceof ApiError && err.details && typeof err.details === 'object'
        ? (err.details as { alternativeSlots?: { startsAt: string; endsAt: string }[] })
        : undefined
      setRowErrors((prev) => ({
        ...prev,
        [item.id]: {
          message: msg,
          ...(Array.isArray(details?.alternativeSlots) && details.alternativeSlots.length > 0
            ? { alternatives: details.alternativeSlots.slice(0, 3) }
            : {}),
        },
      }))
      toast.error(msg)
      if (err instanceof ApiError && ['APPOINTMENT_EXPIRED', 'INVALID_TRANSITION'].includes(err.code)) {
        idempotencyKeysRef.current.delete(item.id)
        await invalidateAppointments(clinic.id)
      }
    } finally {
      setApprovingIds((prev) => {
        if (!prev.has(item.id)) return prev
        const next = new Set(prev)
        next.delete(item.id)
        return next
      })
    }
  }

  return (
    <>
      <PageHeader
        title="Approvals"
        note="Ordered soonest approval deadline first."
        art="calendar"
      >
        <Button asChild variant="outline">
          <Link to={`${base}/appointments`}>All appointments</Link>
        </Button>
      </PageHeader>

      {missingPrivacyNotice && (
        <div role="alert" className="mb-4 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-300/70 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-100">
          <div className="flex min-w-0 items-start gap-2.5">
            <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" />
            <p className="min-w-0">
              No privacy notice is published for this clinic. Patients will <strong>not</strong> receive automated WhatsApp, email, or SMS confirmations after approval until an admin publishes one.
            </p>
          </div>
          {clinic.can('clinic:update') && (
            <Button asChild size="sm" variant="outline" className="shrink-0">
              <Link to={`${base}/settings/privacy`}>Publish privacy notice</Link>
            </Button>
          )}
        </div>
      )}

      {(seesAllDoctors || Object.keys(branchOptions).length > 1) && (
        <div className="mb-4 flex flex-wrap gap-3">
          {seesAllDoctors && (
            <Filter
              label="Doctor"
              all="All doctors"
              options={doctorOptions}
              value={doctorId}
              onChange={(v) => { setDoctorId(v); setPage(1) }}
            />
          )}
          {Object.keys(branchOptions).length > 1 && (
            <Filter
              label="Branch"
              all="All branches"
              options={branchOptions}
              value={branchId}
              onChange={(v) => { setBranchId(v); setPage(1) }}
            />
          )}
        </div>
      )}

      <Panel>
        <Loaded
          query={queue}
          skeleton={(
            <div className="grid gap-3 p-5" aria-busy="true" aria-label="Loading pending approvals">
              {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-lg" />)}
            </div>
          )}
        >
          {(data) => data.items.length === 0 ? (
            <EmptyState art="calendar" title="All caught up">
              No appointments are waiting for approval right now.
            </EmptyState>
          ) : (
            <>
              <ul className="divide-y" aria-label="Pending approval queue">
                <AnimatePresence initial={false}>
                {data.items.map((item) => {
                  const countdown = formatExpiryCountdown(item.approvalExpiresAt, nowMs)
                  const expired = countdown?.expired ?? false
                  const urgent = countdown?.urgent ?? false
                  const isBusy = approvingIds.has(item.id)
                  const rowError = rowErrors[item.id]

                  return (
                    <m.li
                      key={item.id}
                      {...listItem}
                      className={cn(
                        'grid gap-3 border-l-4 border-l-transparent p-5 transition-colors hover:bg-accent/25',
                        expired ? 'border-l-destructive bg-alert/25' : urgent ? 'border-l-waiting bg-pending/25' : 'border-l-primary/30',
                      )}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Link
                              to={`${base}/appointments/${item.id}`}
                              className="font-mono text-sm font-semibold text-primary underline-offset-4 hover:underline"
                            >
                              {item.appointmentNumber}
                            </Link>
                            <Chip tone="bg-secondary text-secondary-foreground">{APPOINTMENT_SOURCE_LABELS[item.source]}</Chip>
                            {item.appointmentType && <Chip tone="bg-muted text-muted-foreground">{item.appointmentType}</Chip>}
                            {countdown && (
                              <ExpiryChip
                                label={countdown.label}
                                expired={expired}
                                urgent={urgent}
                              />
                            )}
                          </div>
                          <h2 className="mt-1.5 text-lg font-semibold">
                            {item.patient.fullName}
                            <span className="ml-2 text-sm font-normal text-muted-foreground tabular-nums">
                              {item.patient.phone ?? 'No phone'}
                            </span>
                          </h2>
                          <p className="mt-0.5 text-sm text-muted-foreground tabular-nums">
                            {formatDateTime(item.startsAt, clinic.timezone)} – {formatClock(item.endsAt, clinic.timezone)}
                            {' · '}
                            {item.doctor.displayName}
                            {' · '}
                            {item.branch.name}
                          </p>
                          {item.notes && (
                            <p className="mt-2 rounded-md bg-muted/60 px-3 py-1.5 text-sm text-muted-foreground">
                              {item.notes}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <Button asChild size="sm" variant="ghost">
                            <Link to={`${base}/appointments/${item.id}`}>
                              <Eye aria-hidden />
                              View
                            </Link>
                          </Button>
                          {item.canApprove ? (
                            <>
                              <Button
                                size="sm"
                                disabled={isBusy || expired}
                                onClick={() => void quickApprove(item)}
                              >
                                <Check aria-hidden />
                                {isBusy ? 'Approving…' : 'Approve'}
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isBusy}
                                onClick={() => setSuggestTarget(item)}
                              >
                                <CalendarClock aria-hidden />
                                Suggest alternative
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isBusy}
                                onClick={() => setRejectTarget(item)}
                              >
                                <XCircle aria-hidden />
                                Reject
                              </Button>
                            </>
                          ) : (
                            <span className="text-sm text-muted-foreground">Read-only</span>
                          )}
                        </div>
                      </div>
                      {rowError && (
                        <div className="grid gap-1.5">
                          <InlineAlert>{rowError.message}</InlineAlert>
                          {rowError.alternatives && rowError.alternatives.length > 0 && (
                            <p className="text-xs text-muted-foreground tabular-nums">
                              Next open times:{' '}
                              {rowError.alternatives.map((s) => formatDateTime(s.startsAt, clinic.timezone)).join(' · ')}
                            </p>
                          )}
                        </div>
                      )}
                    </m.li>
                  )
                })}
                </AnimatePresence>
              </ul>
              <Pager data={data} onPage={setPage} />
            </>
          )}
        </Loaded>
      </Panel>

      <RejectAppointmentDialog
        open={rejectTarget !== null}
        appointment={rejectTarget}
        onClose={() => setRejectTarget(null)}
      />
      <SuggestAlternativeDialog
        open={suggestTarget !== null}
        appointment={suggestTarget}
        onClose={() => setSuggestTarget(null)}
      />
    </>
  )
}

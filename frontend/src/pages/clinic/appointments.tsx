import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  CalendarClock, CalendarPlus, Check, CheckCircle2, Eye, MoreHorizontal, RefreshCw, UserX, X, XCircle,
} from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import {
  appointmentErrorMessage, ApproveAppointmentDialog, CancelAppointmentDialog, RejectAppointmentDialog,
  RescheduleAppointmentDialog, SuggestAlternativeDialog, useNowTick,
} from '@/components/appointment-dialogs'
import { BookAppointmentDialog } from '@/components/book-appointment-dialog'
import {
  Chip, Empty, EmptyState, Filter, Loaded, PageHeader, Pager, Panel, SearchBox, StatusBadge,
} from '@/components/common'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api, query } from '@/lib/api'
import {
  APPOINTMENT_SOURCE_LABELS, APPOINTMENT_STATUS_LABELS, APPOINTMENT_STATUS_TONES,
  appointmentSummaryQuery, getAllowedAppointmentActions, invalidateAppointments, type AppointmentAction,
} from '@/lib/appointments'
import { formatDateTime } from '@/lib/format'
import { doctorNamesQuery } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import { branchesQuery } from '@/pages/clinic/branches'
import type { AppointmentListItem, Page, Role } from '@/lib/types'
import { cn } from '@/lib/utils'

function actorFor(roles: readonly Role[], canApproveFlag: boolean) {
  const isDoctorOnly = roles.includes('DOCTOR') && !roles.includes('CLINIC_ADMIN') && !roles.includes('RECEPTIONIST')
  return {
    roles,
    // Always rely on backend-computed `canApprove` so dual-role DOCTOR+RECEPTIONIST without approvesAppointments stays accurate.
    approvesAppointments: false,
    canApprove: canApproveFlag,
    ...(isDoctorOnly && canApproveFlag ? { membershipId: 'self', appointmentDoctorMembershipId: 'self' } : {}),
  }
}

type ActiveDialog = {
  kind: 'approve' | 'reject' | 'reschedule' | 'suggest' | 'cancel'
  appointment: AppointmentListItem
} | null

const PAGE_SIZE = 20

export function AppointmentsPage() {
  const clinic = useClinic()
  const base = `/c/${clinic.id}`
  const [params, setParams] = useSearchParams()

  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  const doctorId = params.get('doctorId') ?? ''
  const branchId = params.get('branchId') ?? ''
  const status = params.get('status') ?? ''
  const source = params.get('source') ?? ''
  const search = params.get('search') ?? ''
  const page = Math.max(1, Number(params.get('page') ?? 1) || 1)

  const [bookingOpen, setBookingOpen] = useState(false)
  const [activeDialog, setActiveDialog] = useState<ActiveDialog>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const seesAllDoctors = clinic.can('doctor:read-all')
  const isDoctorScoped = clinic.roles.includes('DOCTOR') && !clinic.roles.includes('CLINIC_ADMIN') && !clinic.roles.includes('RECEPTIONIST')
  const canCreate = clinic.can('appointment:create')

  const nowMs = useNowTick(false)
  const summary = useQuery(appointmentSummaryQuery(clinic.id))
  const branches = useQuery(branchesQuery(clinic.id))
  const doctors = useQuery({ ...doctorNamesQuery(clinic.id), enabled: seesAllDoctors })

  const list = useQuery({
    queryKey: ['clinic', clinic.id, 'appointments', 'list', { from, to, doctorId, branchId, status, source, search, page }],
    placeholderData: keepPreviousData,
    queryFn: () => api<Page<AppointmentListItem>>(
      `/appointments${query({
        from: from || undefined,
        to: to || undefined,
        doctorId: seesAllDoctors ? doctorId || undefined : undefined,
        branchId: branchId || undefined,
        status: status || undefined,
        source: source || undefined,
        search: search || undefined,
        page,
        pageSize: PAGE_SIZE,
      })}`,
      { clinicId: clinic.id },
    ),
  })

  function updateParam(updates: Record<string, string>) {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      for (const [k, v] of Object.entries(updates)) {
        if (v) next.set(k, v)
        else next.delete(k)
      }
      if (!('page' in updates)) next.delete('page')
      return next
    }, { replace: true })
  }

  function clearFilters() {
    setParams({}, { replace: true })
  }

  const hasFilters = Boolean(from || to || (seesAllDoctors && doctorId) || branchId || status || source || search)

  const doctorOptions = Object.fromEntries((doctors.data?.items ?? []).map((d) => [d.id, d.displayName]))
  const branchOptions = Object.fromEntries((branches.data ?? []).map((b) => [b.id, b.name]))

  async function markOutcome(item: AppointmentListItem, outcome: 'complete' | 'no-show') {
    setBusyId(item.id)
    try {
      await api(`/appointments/${item.id}/${outcome}`, { method: 'POST', clinicId: clinic.id })
      await invalidateAppointments(clinic.id)
      toast.success(outcome === 'complete' ? 'Marked completed' : 'Marked no-show')
    } catch (err) {
      toast.error(appointmentErrorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  function handleAction(item: AppointmentListItem, action: AppointmentAction) {
    switch (action) {
      case 'approve':
      case 'approveReschedule':
        setActiveDialog({ kind: 'approve', appointment: item })
        return
      case 'reject':
        setActiveDialog({ kind: 'reject', appointment: item })
        return
      case 'reschedule':
        setActiveDialog({ kind: 'reschedule', appointment: item })
        return
      case 'suggestAlternative':
        setActiveDialog({ kind: 'suggest', appointment: item })
        return
      case 'cancel':
        setActiveDialog({ kind: 'cancel', appointment: item })
        return
      case 'complete':
        void markOutcome(item, 'complete')
        return
      case 'noShow':
        void markOutcome(item, 'no-show')
        return
    }
  }

  const kpis = summary.data ? [
    { label: 'Today', value: summary.data.today, onClick: undefined },
    { label: 'Pending', value: summary.data.pendingApproval, active: status === 'PENDING_APPROVAL', onClick: () => updateParam({ status: status === 'PENDING_APPROVAL' ? '' : 'PENDING_APPROVAL' }) },
    { label: 'Confirmed', value: summary.data.confirmed, active: status === 'CONFIRMED', onClick: () => updateParam({ status: status === 'CONFIRMED' ? '' : 'CONFIRMED' }) },
    { label: 'Upcoming', value: summary.data.upcoming, onClick: undefined },
    { label: 'Completed', value: summary.data.completed, active: status === 'COMPLETED', onClick: () => updateParam({ status: status === 'COMPLETED' ? '' : 'COMPLETED' }) },
    { label: 'Cancelled', value: summary.data.cancelled, active: status === 'CANCELLED', onClick: () => updateParam({ status: status === 'CANCELLED' ? '' : 'CANCELLED' }) },
    { label: 'No-show', value: summary.data.noShow, active: status === 'NO_SHOW', onClick: () => updateParam({ status: status === 'NO_SHOW' ? '' : 'NO_SHOW' }) },
  ] : []

  return (
    <>
      <PageHeader
        title="Appointments"
        note={isDoctorScoped ? 'Showing your appointments only.' : undefined}
        art="calendar"
      >
        {clinic.can('appointment:approve') && (summary.data?.approvablePendingApproval ?? 0) > 0 && (
          <Button asChild variant="outline">
            <Link to={`${base}/approvals`}>
              Approvals ({summary.data?.approvablePendingApproval})
            </Link>
          </Button>
        )}
        {canCreate && (
          <Button onClick={() => setBookingOpen(true)}>
            <CalendarPlus aria-hidden />
            Book appointment
          </Button>
        )}
      </PageHeader>

      {summary.data && (
        <Panel className="mb-5 overflow-hidden">
          <dl className="grid grid-cols-2 gap-px bg-border sm:grid-cols-4 lg:grid-cols-7">
            {kpis.map((kpi) => (
              <div
                key={kpi.label}
                className={cn(
                  'relative flex flex-col-reverse justify-end bg-card px-4 py-3',
                  kpi.active && 'bg-ok/50',
                  kpi.onClick && 'transition-colors hover:bg-accent',
                )}
              >
                <dt className="text-sm text-muted-foreground">
                  {kpi.onClick ? (
                    <button
                      type="button"
                      onClick={kpi.onClick}
                      className="outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
                    >
                      {kpi.label}
                    </button>
                  ) : kpi.label}
                </dt>
                <dd className="font-heading text-2xl font-bold tabular-nums">{kpi.value.toLocaleString('en-IN')}</dd>
              </div>
            ))}
          </dl>
        </Panel>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-2.5">
        <SearchBox
          label="Search name, #, or full phone"
          value={search}
          onSearch={(text) => {
            if (text !== search) updateParam({ search: text })
          }}
        />
        <Input
          type="date"
          aria-label="From date"
          value={from}
          onChange={(e) => updateParam({ from: e.target.value })}
          className="w-40"
        />
        <Input
          type="date"
          aria-label="To date"
          value={to}
          min={from || undefined}
          onChange={(e) => updateParam({ to: e.target.value })}
          className="w-40"
        />
        {seesAllDoctors && (
          <Filter
            label="Doctor"
            all="All doctors"
            options={doctorOptions}
            value={doctorId}
            onChange={(v) => updateParam({ doctorId: v })}
          />
        )}
        {Object.keys(branchOptions).length > 1 && (
          <Filter
            label="Branch"
            all="All branches"
            options={branchOptions}
            value={branchId}
            onChange={(v) => updateParam({ branchId: v })}
          />
        )}
        <Filter
          label="Status"
          all="All statuses"
          options={APPOINTMENT_STATUS_LABELS}
          value={status}
          onChange={(v) => updateParam({ status: v })}
        />
        <Filter
          label="Source"
          all="All sources"
          options={APPOINTMENT_SOURCE_LABELS}
          value={source}
          onChange={(v) => updateParam({ source: v })}
        />
        {hasFilters && (
          <Button variant="ghost" size="sm" onClick={clearFilters}>
            <X aria-hidden />
            Clear filters
          </Button>
        )}
      </div>

      <Panel>
        <Loaded
          query={list}
          skeleton={(
            <div className="grid gap-3 p-5" aria-busy="true" aria-label="Loading appointments">
              {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 rounded-lg" />)}
            </div>
          )}
        >
          {(data) => data.items.length === 0 ? (
            hasFilters ? (
              <Empty>No appointments match these filters.</Empty>
            ) : (
              <EmptyState
                art="calendar"
                title="No appointments yet"
                action={canCreate && <Button onClick={() => setBookingOpen(true)}>Book the first appointment</Button>}
              >
                New bookings and incoming requests will appear here.
              </EmptyState>
            )
          ) : (
            <>
              <div className="hidden md:block">
                <Table aria-label="Appointments" className="text-base">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="pl-5">Number</TableHead>
                      <TableHead>Patient</TableHead>
                      <TableHead>Date &amp; time</TableHead>
                      <TableHead>Doctor</TableHead>
                      <TableHead>Branch</TableHead>
                      <TableHead>Source</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="pr-5 text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((item) => {
                      const actions = getAllowedAppointmentActions(item, actorFor(clinic.roles, item.canApprove), nowMs)
                      return (
                        <TableRow key={item.id}>
                          <TableCell className="pl-5 font-mono text-sm whitespace-nowrap">
                            <Link
                              to={`${base}/appointments/${item.id}`}
                              className="font-medium text-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                            >
                              {item.appointmentNumber}
                            </Link>
                          </TableCell>
                          <TableCell className="whitespace-normal">
                            <span className="block font-medium">{item.patient.fullName}</span>
                            <span className="block text-sm text-muted-foreground tabular-nums">{item.patient.phone ?? 'No phone'}</span>
                          </TableCell>
                          <TableCell className="whitespace-nowrap tabular-nums">
                            {formatDateTime(item.startsAt, clinic.timezone)}
                          </TableCell>
                          <TableCell>{item.doctor.displayName}</TableCell>
                          <TableCell>{item.branch.name}</TableCell>
                          <TableCell>
                            <Chip tone="bg-secondary text-secondary-foreground">{APPOINTMENT_SOURCE_LABELS[item.source]}</Chip>
                          </TableCell>
                          <TableCell>
                            <StatusBadge tone={APPOINTMENT_STATUS_TONES[item.status]}>
                              {APPOINTMENT_STATUS_LABELS[item.status]}
                            </StatusBadge>
                          </TableCell>
                          <TableCell className="pr-5 text-right">
                            <AppointmentActionsMenu
                              base={base}
                              item={item}
                              actions={actions}
                              busy={busyId === item.id}
                              onAction={(action) => handleAction(item, action)}
                            />
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>

              <ul className="divide-y md:hidden" aria-label="Appointments">
                {data.items.map((item) => {
                  const actions = getAllowedAppointmentActions(item, actorFor(clinic.roles, item.canApprove), nowMs)
                  return (
                    <li key={item.id} className="grid gap-2.5 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <Link
                            to={`${base}/appointments/${item.id}`}
                            className="font-mono text-sm font-medium text-primary underline-offset-4 hover:underline"
                          >
                            {item.appointmentNumber}
                          </Link>
                          <p className="truncate text-base font-semibold">{item.patient.fullName}</p>
                          <p className="text-sm text-muted-foreground tabular-nums">{item.patient.phone ?? 'No phone'}</p>
                        </div>
                        <AppointmentActionsMenu
                          base={base}
                          item={item}
                          actions={actions}
                          busy={busyId === item.id}
                          onAction={(action) => handleAction(item, action)}
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={APPOINTMENT_STATUS_TONES[item.status]}>
                          {APPOINTMENT_STATUS_LABELS[item.status]}
                        </StatusBadge>
                        <Chip tone="bg-secondary text-secondary-foreground">{APPOINTMENT_SOURCE_LABELS[item.source]}</Chip>
                      </div>
                      <p className="text-sm text-muted-foreground tabular-nums">
                        {formatDateTime(item.startsAt, clinic.timezone)} · {item.doctor.displayName} · {item.branch.name}
                      </p>
                    </li>
                  )
                })}
              </ul>

              <Pager data={data} onPage={(p) => updateParam({ page: String(p) })} />
            </>
          )}
        </Loaded>
      </Panel>

      <BookAppointmentDialog open={bookingOpen} onClose={() => setBookingOpen(false)} />
      <ApproveAppointmentDialog
        open={activeDialog?.kind === 'approve'}
        appointment={activeDialog?.appointment ?? null}
        onClose={() => setActiveDialog(null)}
      />
      <RejectAppointmentDialog
        open={activeDialog?.kind === 'reject'}
        appointment={activeDialog?.appointment ?? null}
        onClose={() => setActiveDialog(null)}
      />
      <RescheduleAppointmentDialog
        open={activeDialog?.kind === 'reschedule'}
        appointment={activeDialog?.appointment ?? null}
        onClose={() => setActiveDialog(null)}
      />
      <SuggestAlternativeDialog
        open={activeDialog?.kind === 'suggest'}
        appointment={activeDialog?.appointment ?? null}
        onClose={() => setActiveDialog(null)}
      />
      <CancelAppointmentDialog
        open={activeDialog?.kind === 'cancel'}
        appointment={activeDialog?.appointment ?? null}
        onClose={() => setActiveDialog(null)}
      />
    </>
  )
}

const ACTION_META: Record<AppointmentAction, { label: string; icon: typeof Check; destructive?: boolean }> = {
  approve: { label: 'Approve', icon: Check },
  approveReschedule: { label: 'Approve reschedule', icon: Check },
  reject: { label: 'Reject', icon: XCircle, destructive: true },
  suggestAlternative: { label: 'Suggest alternative', icon: CalendarClock },
  reschedule: { label: 'Reschedule', icon: RefreshCw },
  complete: { label: 'Mark completed', icon: CheckCircle2 },
  noShow: { label: 'Mark no-show', icon: UserX },
  cancel: { label: 'Cancel', icon: XCircle, destructive: true },
}

function AppointmentActionsMenu({
  base,
  item,
  actions,
  busy,
  onAction,
}: {
  base: string
  item: AppointmentListItem
  actions: AppointmentAction[]
  busy: boolean
  onAction: (action: AppointmentAction) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          disabled={busy}
          aria-label={`Actions for ${item.appointmentNumber}`}
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuItem asChild>
          <Link to={`${base}/appointments/${item.id}`}>
            <Eye aria-hidden />
            View details
          </Link>
        </DropdownMenuItem>
        {actions.length > 0 && <DropdownMenuSeparator />}
        {actions.map((action) => {
          const meta = ACTION_META[action]
          const Icon = meta.icon
          return (
            <DropdownMenuItem
              key={action}
              variant={meta.destructive ? 'destructive' : 'default'}
              onSelect={() => onAction(action)}
            >
              <Icon aria-hidden />
              {meta.label}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

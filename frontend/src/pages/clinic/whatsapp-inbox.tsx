import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import {
  AlertCircle, ArrowLeft, Bot, Check, CheckCheck, Clock, ExternalLink, Hand, MessageSquareText, Send, UserCheck,
} from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import * as m from 'motion/react-m'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Chip, Empty, Filter, Loaded, PageHeader, Pager, Panel, SearchBox, StatusBadge } from '@/components/common'
import { ViewCrossfade } from '@/components/motion-primitives'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { StatusIndicator } from '@/components/ui/status-indicator'
import { Textarea } from '@/components/ui/textarea'
import { api, query } from '@/lib/api'
import { APPOINTMENT_STATUS_LABELS, APPOINTMENT_STATUS_TONES } from '@/lib/appointments'
import { formatDateTime } from '@/lib/format'
import { DELIVERY_STATUS_LABELS, DELIVERY_STATUS_TONES, formatEventLabel, type NotificationDeliveryStatus } from '@/lib/notifications'
import { messageBubble, TIMING } from '@/lib/motion'
import { queryClient, useClinic } from '@/lib/session'
import type {
  Page, WhatsappConversationItem, WhatsappConversationStatus, WhatsappConversationThreadResponse,
  WhatsappMessageStatus, WhatsappStatusResponse,
} from '@/lib/types'
import { cn } from '@/lib/utils'

const STATUS_OPTIONS: Record<WhatsappConversationStatus, string> = {
  OPEN: 'Open',
  PENDING: 'Pending',
  HANDED_OVER: 'Handed over',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
  EXPIRED: 'Expired',
}

const STATUS_TONES: Record<WhatsappConversationStatus, 'good' | 'waiting' | 'off'> = {
  OPEN: 'good',
  PENDING: 'waiting',
  HANDED_OVER: 'waiting',
  RESOLVED: 'off',
  CLOSED: 'off',
  EXPIRED: 'off',
}

const MSG_STATUS_META: Record<WhatsappMessageStatus, { label: string; icon: typeof Check; cls: string }> = {
  QUEUED: { label: 'Queued', icon: Clock, cls: 'text-muted-foreground' },
  SENT: { label: 'Sent', icon: Check, cls: 'text-muted-foreground' },
  DELIVERED: { label: 'Delivered', icon: CheckCheck, cls: 'text-muted-foreground' },
  READ: { label: 'Read', icon: CheckCheck, cls: 'text-primary' },
  FAILED: { label: 'Failed', icon: AlertCircle, cls: 'text-destructive' },
  SKIPPED_NO_CONSENT: { label: 'Skipped (no consent)', icon: AlertCircle, cls: 'text-pending-foreground' },
}

interface AssignableStaff {
  id: string
  displayName: string
  roles: string[]
}

export function WhatsappInboxPage() {
  const clinic = useClinic()
  const clinicId = clinic.id
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [assignedToMe, setAssignedToMe] = useState(false)
  const [unassignedOnly, setUnassignedOnly] = useState(false)
  const [waitingOnly, setWaitingOnly] = useState(false)
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [mobileShowThread, setMobileShowThread] = useState(false)

  // Connection state is queried separately from message delivery status so the two are never conflated
  const providerStatus = useQuery({
    queryKey: ['clinic', clinicId, 'whatsapp', 'status'],
    queryFn: () => api<WhatsappStatusResponse>('/integrations/whatsapp/status', { clinicId }),
    enabled: clinic.can('doctor:manage'),
    refetchInterval: 30_000,
    retry: false,
  })

  const staffQuery = useQuery({
    queryKey: ['clinic', clinicId, 'whatsapp', 'inbox-staff'],
    queryFn: () => api<AssignableStaff[]>('/integrations/whatsapp/conversations/staff', { clinicId }),
  })

  const conversations = useQuery({
    queryKey: ['clinic', clinicId, 'whatsapp', 'conversations', search, statusFilter, unreadOnly, assignedToMe, unassignedOnly, waitingOnly, page],
    placeholderData: keepPreviousData,
    refetchInterval: 10_000,
    queryFn: () => api<Page<WhatsappConversationItem>>(
      `/integrations/whatsapp/conversations${query({
        search: search || undefined,
        status: statusFilter || undefined,
        unreadOnly: unreadOnly ? 'true' : undefined,
        assignedToMe: assignedToMe ? 'true' : undefined,
        unassignedOnly: unassignedOnly ? 'true' : undefined,
        waitingOnly: waitingOnly ? 'true' : undefined,
        page,
        pageSize: 20,
      })}`,
      { clinicId },
    ),
  })

  const activeId = selectedId ?? conversations.data?.items[0]?.id ?? null
  const sessionState = providerStatus.data?.openwa?.status ?? providerStatus.data?.account?.status

  return (
    <>
      <PageHeader
        title="WhatsApp inbox"
        note="Shared clinic inbox with bot handover, staff assignment, and real message delivery states."
      >
        {providerStatus.data && (
          <StatusIndicator
            state={
              sessionState === 'CONNECTED' ? 'connected'
                : sessionState === 'QR_READY' || sessionState === 'INITIALIZING' || sessionState === 'AUTHENTICATING' || sessionState === 'PENDING' ? 'pending'
                  : sessionState === 'FAILED' || sessionState === 'ACTION_REQUIRED' || sessionState === 'ERROR' ? 'error'
                    : 'offline'
            }
            label={
              sessionState === 'CONNECTED' ? 'Provider connected'
                : sessionState ? `Provider: ${sessionState}` : 'Provider not connected'
            }
            pulse={sessionState === 'CONNECTED'}
          />
        )}
        {clinic.can('doctor:manage') && (
          <Button asChild variant="outline" size="sm">
            <Link to={`/c/${clinicId}/integrations/whatsapp`}>Provider settings</Link>
          </Button>
        )}
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-2.5">
        <SearchBox label="Search patient or last 4 digits" value={search} onSearch={(t) => { setSearch(t); setPage(1) }} />
        <Filter
          label="Status"
          all="All statuses"
          options={STATUS_OPTIONS}
          value={statusFilter}
          onChange={(v) => { setStatusFilter(v); setPage(1) }}
        />
        <Button
          type="button"
          size="sm"
          variant={unreadOnly ? 'default' : 'outline'}
          aria-pressed={unreadOnly}
          onClick={() => { setUnreadOnly((v) => !v); setPage(1) }}
        >
          Unread only
        </Button>
        <Button
          type="button"
          size="sm"
          variant={assignedToMe ? 'default' : 'outline'}
          aria-pressed={assignedToMe}
          onClick={() => { setAssignedToMe((v) => !v); setUnassignedOnly(false); setPage(1) }}
        >
          My conversations
        </Button>
        <Button
          type="button"
          size="sm"
          variant={unassignedOnly ? 'default' : 'outline'}
          aria-pressed={unassignedOnly}
          onClick={() => { setUnassignedOnly((v) => !v); setAssignedToMe(false); setPage(1) }}
        >
          Unassigned
        </Button>
        <Button
          type="button"
          size="sm"
          variant={waitingOnly ? 'default' : 'outline'}
          aria-pressed={waitingOnly}
          onClick={() => { setWaitingOnly((v) => !v); setPage(1) }}
        >
          Waiting response
        </Button>
      </div>

      <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        {/* Conversation list pane (hidden on mobile while viewing an open thread) */}
        <Panel
          className={cn(
            'min-w-0 overflow-hidden',
            conversations.isPlaceholderData && 'opacity-65 transition-opacity',
            mobileShowThread && 'max-lg:hidden',
          )}
        >
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <span className="font-heading text-xs font-bold text-foreground">Conversations</span>
            {conversations.data && (
              <span className="text-xs text-muted-foreground tabular-nums">{conversations.data.total}</span>
            )}
          </div>
          <Loaded query={conversations}>
            {(data) => data.items.length === 0 ? (
              <Empty>No WhatsApp conversations match these filters.</Empty>
            ) : (
              <>
                <ul className="max-h-[65svh] divide-y divide-border overflow-y-auto" aria-label="WhatsApp conversations">
                  {data.items.map((c) => {
                    const selected = c.id === activeId
                    const displayName = c.patientName ?? `Unregistered ••••${c.phoneLast4 ?? '????'}`
                    return (
                      <li key={c.id}>
                        <button
                          type="button"
                          onClick={() => { setSelectedId(c.id); setMobileShowThread(true) }}
                          aria-current={selected ? 'true' : undefined}
                          className={cn(
                            'relative flex w-full items-start gap-3 px-4 py-3.5 text-left transition-colors outline-none hover:bg-accent/45 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset',
                            selected && 'bg-ok/45',
                          )}
                        >
                          {selected && (
                            <m.span
                              layoutId="wa-conv-active"
                              transition={TIMING.ui}
                              aria-hidden
                              className="absolute inset-y-0 left-0 w-1 bg-primary"
                            />
                          )}
                          <Avatar name={displayName} size="md" tone={c.patientVerified ? 'teal' : 'sage'} />
                          <div className="grid min-w-0 flex-1 gap-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-sm font-semibold text-foreground">{displayName}</span>
                              {c.unreadCount > 0 && (
                                <span
                                  aria-label={`${c.unreadCount} unread`}
                                  className="grid h-5 min-w-5 shrink-0 place-content-center rounded-full bg-highlight px-1.5 text-[11px] font-bold text-highlight-foreground tabular-nums"
                                >
                                  {c.unreadCount}
                                </span>
                              )}
                            </div>
                            <p className="truncate text-xs text-muted-foreground">{c.lastMessagePreview ?? 'No messages yet'}</p>
                            <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5 text-[11px] text-muted-foreground">
                              <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                                {c.phoneLast4 ? `••••${c.phoneLast4}` : '—'}
                                <span className="font-sans">· {c.ownerType === 'HUMAN' || c.automationPaused ? 'Human' : 'Bot'}</span>
                                {c.resumable && <span className="font-sans text-primary">· Resume</span>}
                              </span>
                              <StatusBadge tone={STATUS_TONES[c.status]}>{STATUS_OPTIONS[c.status]}</StatusBadge>
                            </div>
                            {c.assignedName && (
                              <span className="text-[11px] text-muted-foreground">Assigned: {c.assignedName}</span>
                            )}
                          </div>
                        </button>
                      </li>
                    )
                  })}
                </ul>
                <Pager data={data} onPage={setPage} />
              </>
            )}
          </Loaded>
        </Panel>

        {/* Thread pane */}
        <Panel className={cn('min-w-0 overflow-hidden', !mobileShowThread && 'max-lg:hidden')}>
          {!activeId ? (
            <Empty>Select a conversation to inspect messages and reply.</Empty>
          ) : (
            <ViewCrossfade viewKey={activeId}>
              <ConversationThread
                key={activeId}
                clinicId={clinicId}
                conversationId={activeId}
                timeZone={clinic.timezone}
                staff={staffQuery.data ?? []}
                onBack={() => setMobileShowThread(false)}
              />
            </ViewCrossfade>
          )}
        </Panel>
      </div>
    </>
  )
}

function ConversationThread({
  clinicId,
  conversationId,
  timeZone,
  staff,
  onBack,
}: {
  clinicId: string
  conversationId: string
  timeZone: string
  staff: AssignableStaff[]
  onBack: () => void
}) {
  const clinic = useClinic()
  const [replyText, setReplyText] = useState('')
  const [noteText, setNoteText] = useState('')
  const thread = useQuery({
    queryKey: ['clinic', clinicId, 'whatsapp', 'conversation', conversationId],
    refetchInterval: 8_000,
    queryFn: () => api<WhatsappConversationThreadResponse>(
      `/integrations/whatsapp/conversations/${conversationId}/messages`,
      { clinicId },
    ),
  })

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'whatsapp', 'conversation', conversationId] })
    await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'whatsapp', 'conversations'] })
  }

  const update = useMutation({
    mutationFn: (body: { status?: WhatsappConversationStatus; automationPaused?: boolean; assignedMembershipId?: string | null }) =>
      api(`/integrations/whatsapp/conversations/${conversationId}`, {
        method: 'PATCH',
        clinicId,
        body,
      }),
    onSuccess: async () => {
      toast.success('Conversation updated.')
      await refresh()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const takeover = useMutation({
    mutationFn: (expectedVersion?: number) =>
      api(`/integrations/whatsapp/conversations/${conversationId}/takeover`, {
        method: 'POST',
        clinicId,
        body: expectedVersion ? { expectedVersion } : {},
      }),
    onSuccess: async () => {
      toast.success('Conversation taken over. Bot replies are paused.')
      await refresh()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const handback = useMutation({
    mutationFn: (expectedVersion?: number) =>
      api<{ resumable?: boolean }>(`/integrations/whatsapp/conversations/${conversationId}/handback`, {
        method: 'POST',
        clinicId,
        body: expectedVersion ? { expectedVersion } : {},
      }),
    onSuccess: async (res) => {
      toast.success(res.resumable ? 'Returned to bot. Saved workflow can resume.' : 'Returned to bot automation.')
      await refresh()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const assignStaff = useMutation({
    mutationFn: ({ membershipId, expectedVersion }: { membershipId: string | null; expectedVersion?: number }) =>
      api(`/integrations/whatsapp/conversations/${conversationId}/assign`, {
        method: 'POST',
        clinicId,
        body: { assignedMembershipId: membershipId, ...(expectedVersion ? { expectedVersion } : {}) },
      }),
    onSuccess: async () => {
      toast.success('Assignment updated.')
      await refresh()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const addNote = useMutation({
    mutationFn: () =>
      api(`/integrations/whatsapp/conversations/${conversationId}/notes`, {
        method: 'POST',
        clinicId,
        body: { note: noteText.trim() },
      }),
    onSuccess: async () => {
      setNoteText('')
      toast.success('Internal note added.')
      await refresh()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const sendReply = useMutation({
    mutationFn: () => api(`/integrations/whatsapp/conversations/${conversationId}/reply`, {
      method: 'POST',
      clinicId,
      body: { text: replyText.trim() },
    }),
    onSuccess: async () => {
      setReplyText('')
      toast.success('Reply queued via WhatsApp.')
      await refresh()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  return (
    <Loaded query={thread}>
      {({ conversation: c, messages, ownershipHistory = [] }) => {
        const displayName = c.patientName ?? `Unregistered ••••${c.phoneLast4 ?? '????'}`
        const isHuman = c.ownerType === 'HUMAN' || c.automationPaused
        return (
          <div className="grid min-h-[30rem] grid-rows-[auto_1fr_auto]">
            {/* Thread header */}
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border bg-card px-4 py-3.5 sm:px-5">
              <div className="flex min-w-0 items-start gap-2.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="mt-0.5 lg:hidden"
                  aria-label="Back to conversations"
                  onClick={onBack}
                >
                  <ArrowLeft className="size-4" />
                </Button>
                <Avatar name={displayName} size="md" tone={c.patientVerified ? 'teal' : 'sage'} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="truncate font-heading text-sm font-bold text-foreground sm:text-base">{displayName}</h2>
                    {c.patientId && (
                      <Link
                        to={`/c/${clinicId}/patients/${c.patientId}`}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-primary underline-offset-4 hover:underline"
                      >
                        Patient 360
                        <ExternalLink aria-hidden className="size-3" />
                      </Link>
                    )}
                    {c.patientId && (
                      <StatusBadge tone={c.patientVerified ? 'good' : 'waiting'}>
                        <span title="Clinic staff identity verification on Patient 360 (separate from WhatsApp phone number)">
                          {c.patientVerified ? 'Verified' : 'ID unverified'}
                        </span>
                      </StatusBadge>
                    )}
                    <Chip tone="bg-secondary text-secondary-foreground">State: {c.state}</Chip>
                    {c.workflowType && c.workflowType !== 'IDLE' && (
                      <Chip tone="bg-muted text-muted-foreground">{c.workflowType.replaceAll('_', ' ')}</Chip>
                    )}
                    {c.resumable && <Chip tone="bg-ok text-ok-foreground">Resumable</Chip>}
                    {c.patientRelationship && (
                      <Chip tone="bg-muted text-muted-foreground">{c.patientRelationship}</Chip>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    <span className="font-mono tabular-nums">{c.phoneLast4 ? `••••${c.phoneLast4}` : '—'}</span>
                    {c.suppressedReason || c.consentState === 'OPTED_OUT' ? (
                      <span className="ml-2 font-semibold text-destructive">Opted out ({c.suppressedReason ?? 'STOP'})</span>
                    ) : c.consentState === 'WITHDRAWN' ? (
                      <span className="ml-2 font-semibold text-destructive">Message consent withdrawn</span>
                    ) : c.consentState === 'PRIVACY_NOTICE_MISSING' ? (
                      <span className="ml-2 font-medium text-pending-foreground">
                        Automated updates &amp; reminders paused — clinic privacy notice not published
                        {clinic.can('clinic:update') && (
                          <>
                            {' · '}
                            <Link to={`/c/${clinicId}/settings/privacy`} className="underline underline-offset-2">
                              Publish privacy notice
                            </Link>
                          </>
                        )}
                      </span>
                    ) : c.patientId && !c.hasMessageConsent ? (
                      <span className="ml-2">Automated updates &amp; reminders paused — awaiting message consent</span>
                    ) : c.patientId && c.hasMessageConsent ? (
                      <span className="ml-2 font-medium text-foreground/80">Message consent active</span>
                    ) : null}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={c.assignedMembershipId ?? 'UNASSIGNED'}
                  onValueChange={(v) => assignStaff.mutate({ membershipId: v === 'UNASSIGNED' ? null : v, expectedVersion: c.version })}
                >
                  <SelectTrigger className="h-9 w-44" aria-label="Assign conversation">
                    <UserCheck aria-hidden className="size-4 text-muted-foreground" />
                    <SelectValue placeholder="Unassigned" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="UNASSIGNED">Unassigned</SelectItem>
                    {staff.map((s) => (
                      <SelectItem key={s.id} value={s.id}>{s.displayName}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  size="sm"
                  variant={isHuman ? 'default' : 'outline'}
                  disabled={takeover.isPending || handback.isPending}
                  onClick={() => (isHuman ? handback.mutate(c.version) : takeover.mutate(c.version))}
                >
                  {isHuman ? <Bot aria-hidden className="size-4" /> : <Hand aria-hidden className="size-4" />}
                  {isHuman ? 'Return to Bot' : 'Take over'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={update.isPending}
                  onClick={() => update.mutate({ status: c.status === 'PENDING' ? 'OPEN' : 'PENDING' })}
                >
                  {c.status === 'PENDING' ? 'Mark open' : 'Pending'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={update.isPending}
                  onClick={() => update.mutate({ status: c.status === 'RESOLVED' || c.status === 'CLOSED' ? 'OPEN' : 'RESOLVED' })}
                >
                  {c.status === 'RESOLVED' || c.status === 'CLOSED' ? 'Reopen' : 'Resolve'}
                </Button>
              </div>
            </div>

            {/* Latest appointment & handover banners */}
            <div className="flex flex-col bg-background/60">
              {c.latestAppointment && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card/90 px-5 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-muted-foreground">Latest appointment:</span>
                    <Link
                      to={`/c/${clinicId}/appointments/${c.latestAppointment.id}`}
                      className="font-mono font-semibold text-primary underline-offset-2 hover:underline"
                    >
                      {c.latestAppointment.appointmentNumber}
                    </Link>
                    <StatusBadge tone={APPOINTMENT_STATUS_TONES[c.latestAppointment.status]}>
                      {APPOINTMENT_STATUS_LABELS[c.latestAppointment.status]}
                    </StatusBadge>
                    <span className="text-muted-foreground tabular-nums">
                      {formatDateTime(c.latestAppointment.startsAt, timeZone)} · {c.latestAppointment.doctorName} · {c.latestAppointment.branchName}
                    </span>
                  </div>
                  {c.latestAppointment.lastNotificationStatus && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-muted-foreground">
                        {formatEventLabel(c.latestAppointment.lastNotificationEvent ?? '')}:
                      </span>
                      <Chip tone={DELIVERY_STATUS_TONES[c.latestAppointment.lastNotificationStatus as NotificationDeliveryStatus] ?? 'bg-muted text-muted-foreground'}>
                        {DELIVERY_STATUS_LABELS[c.latestAppointment.lastNotificationStatus as NotificationDeliveryStatus] ?? c.latestAppointment.lastNotificationStatus}
                      </Chip>
                      {c.latestAppointment.lastNotificationFailureCode === 'NO_PRIVACY_NOTICE' && (
                        <span className="text-pending-foreground">(no privacy notice)</span>
                      )}
                      {c.latestAppointment.lastNotificationFailureCode === 'NO_MESSAGE_CONSENT' && (
                        <span className="text-pending-foreground">(no consent)</span>
                      )}
                    </div>
                  )}
                </div>
              )}
              {isHuman && (
                <div className="flex items-center gap-2 border-b border-waiting/20 bg-pending/60 px-5 py-2 text-xs font-medium text-pending-foreground">
                  <Hand aria-hidden className="size-3.5 shrink-0" />
                  <span>Human takeover active — automated bot replies are suppressed until you click Return to Bot.</span>
                </div>
              )}
              {((c.upcomingAppointments?.length ?? 0) > 0 || (c.previousAppointments?.length ?? 0) > 0 || c.selectedDoctorName || c.selectedBranchName) && (
                <div className="flex flex-wrap items-center gap-3 border-b border-border bg-card/60 px-5 py-2 text-[11px] text-muted-foreground">
                  {c.selectedBranchName && <span>Branch: <strong className="text-foreground">{c.selectedBranchName}</strong></span>}
                  {c.selectedDoctorName && <span>Doctor: <strong className="text-foreground">{c.selectedDoctorName}</strong></span>}
                  <span>Upcoming: <strong className="text-foreground tabular-nums">{c.upcomingAppointments?.length ?? 0}</strong></span>
                  <span>Previous: <strong className="text-foreground tabular-nums">{c.previousAppointments?.length ?? 0}</strong></span>
                </div>
              )}

              {/* Messages timeline */}
              <div className="max-h-[50svh] flex-1 space-y-3 overflow-y-auto p-5" aria-label="Message thread">
                {messages.length === 0 ? (
                  <Empty>No messages in this conversation yet.</Empty>
                ) : messages.map((msg, idx) => {
                  const inbound = msg.direction === 'INBOUND'
                  const meta = MSG_STATUS_META[msg.status]
                  const StatusIcon = meta.icon
                  return (
                    <m.div
                      key={msg.id}
                      {...messageBubble(msg.direction, idx)}
                      className={cn(
                        'grid max-w-[85%] gap-1 rounded-2xl border px-4 py-2.5 text-sm shadow-[0_1px_2px_rgb(11_37_56/0.03)]',
                        inbound
                          ? 'rounded-tl-md border-border bg-card'
                          : 'ml-auto rounded-tr-md border-primary/20 bg-ok/70',
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3 text-[11px]">
                        <span className="font-semibold text-foreground">
                          {inbound ? 'Patient' : msg.senderName ? `${msg.senderName} · Staff` : 'DocDin Bot'}
                        </span>
                        <span className={cn('inline-flex items-center gap-1 tabular-nums', meta.cls)}>
                          <span>{formatDateTime(msg.createdAt, timeZone)}</span>
                          {!inbound && (
                            <AnimatePresence mode="wait" initial={false}>
                              <m.span
                                key={msg.status}
                                initial={{ opacity: 0, scale: 0.85 }}
                                animate={{ opacity: 1, scale: 1 }}
                                exit={{ opacity: 0, scale: 0.85 }}
                                transition={TIMING.quick}
                                className="inline-flex items-center gap-1"
                              >
                                <span>·</span>
                                <StatusIcon aria-hidden className="size-3.5" />
                                <span>{meta.label}</span>
                              </m.span>
                            </AnimatePresence>
                          )}
                        </span>
                      </div>
                      <p className="whitespace-pre-wrap break-words text-foreground leading-relaxed">
                        {msg.body ?? msg.summary ?? msg.templateName ?? '—'}
                      </p>
                      {msg.errorMessage && (
                        <p className="text-xs font-medium text-destructive">{msg.errorMessage}</p>
                      )}
                    </m.div>
                  )
                })}
              </div>
            </div>

            {/* Reply composer */}
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (!replyText.trim() || c.suppressedReason) return
                sendReply.mutate()
              }}
              className="grid gap-2 border-t border-border bg-card p-4"
            >
              {c.suppressedReason && (
                <p role="alert" className="rounded-lg border border-destructive/25 bg-alert px-3 py-2 text-xs font-medium text-alert-foreground">
                  This contact replied {c.suppressedReason}. Manual replies are blocked until they reply START.
                </p>
              )}
              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
                <Textarea
                  aria-label="Reply message"
                  rows={2}
                  maxLength={2000}
                  disabled={Boolean(c.suppressedReason) || sendReply.isPending}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder="Write a reply (sending automatically pauses bot replies until resumed)…"
                  className="min-w-0 flex-1 bg-background"
                />
                <Button type="submit" disabled={!replyText.trim() || Boolean(c.suppressedReason) || sendReply.isPending}>
                  {sendReply.isPending ? <MessageSquareText aria-hidden className="size-4" /> : <Send aria-hidden className="size-4" />}
                  {sendReply.isPending ? 'Sending…' : 'Send reply'}
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Delivery status updates reflect provider webhook receipts only.
              </p>
            </form>

            {/* Internal staff notes & ownership history (never sent to patient) */}
            <div className="grid gap-2 border-t border-border bg-muted/25 px-4 py-3">
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  if (!noteText.trim() || addNote.isPending) return
                  addNote.mutate()
                }}
                className="flex flex-wrap items-center gap-2"
              >
                <Textarea
                  aria-label="Internal staff note"
                  rows={1}
                  maxLength={1000}
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  placeholder="Add an internal note (staff only — never sent on WhatsApp)…"
                  className="min-h-9 min-w-0 flex-1 bg-background text-xs"
                />
                <Button type="submit" size="sm" variant="outline" disabled={!noteText.trim() || addNote.isPending}>
                  Add note
                </Button>
              </form>
              {ownershipHistory.length > 0 && (
                <ul className="max-h-28 space-y-1 overflow-y-auto text-[11px] text-muted-foreground" aria-label="Ownership history">
                  {ownershipHistory.slice(0, 8).map((h) => (
                    <li key={h.id} className="flex flex-wrap items-baseline justify-between gap-2">
                      <span>
                        <strong className="text-foreground">{h.eventType}</strong>
                        {' · '}
                        {h.actorName ?? 'System'}
                        {h.toName ? ` → ${h.toName}` : ''}
                        {h.note ? `: ${h.note}` : h.reason ? ` (${h.reason})` : ''}
                      </span>
                      <span className="tabular-nums">{formatDateTime(h.createdAt, timeZone)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )
      }}
    </Loaded>
  )
}

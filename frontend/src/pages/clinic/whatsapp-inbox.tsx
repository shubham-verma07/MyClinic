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
import { formatDateTime } from '@/lib/format'
import { messageBubble, TIMING } from '@/lib/motion'
import { queryClient, useClinic } from '@/lib/session'
import type {
  Page, WhatsappConversationItem, WhatsappConversationStatus, WhatsappConversationThreadResponse,
  WhatsappMessageStatus, WhatsappStatusResponse,
} from '@/lib/types'
import { cn } from '@/lib/utils'

const STATUS_OPTIONS = {
  OPEN: 'Open',
  HANDED_OVER: 'Handed over',
  CLOSED: 'Closed',
}

const STATUS_TONES: Record<WhatsappConversationStatus, 'good' | 'waiting' | 'off'> = {
  OPEN: 'good',
  HANDED_OVER: 'waiting',
  CLOSED: 'off',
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
    queryKey: ['clinic', clinicId, 'whatsapp', 'conversations', search, statusFilter, unreadOnly, assignedToMe, page],
    placeholderData: keepPreviousData,
    refetchInterval: 10_000,
    queryFn: () => api<Page<WhatsappConversationItem>>(
      `/integrations/whatsapp/conversations${query({
        search: search || undefined,
        status: statusFilter || undefined,
        unreadOnly: unreadOnly ? 'true' : undefined,
        assignedToMe: assignedToMe ? 'true' : undefined,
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
          onClick={() => { setAssignedToMe((v) => !v); setPage(1) }}
        >
          Assigned to me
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
                                <span className="font-sans">· {c.automationPaused ? 'Manual' : 'Bot'}</span>
                              </span>
                              <StatusBadge tone={STATUS_TONES[c.status]}>{STATUS_OPTIONS[c.status]}</StatusBadge>
                            </div>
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
  const [replyText, setReplyText] = useState('')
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
      {({ conversation: c, messages }) => {
        const displayName = c.patientName ?? `Unregistered ••••${c.phoneLast4 ?? '????'}`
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
                        {c.patientVerified ? 'Verified' : 'Unverified'}
                      </StatusBadge>
                    )}
                    <Chip tone="bg-secondary text-secondary-foreground">State: {c.state}</Chip>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    <span className="font-mono tabular-nums">{c.phoneLast4 ? `••••${c.phoneLast4}` : '—'}</span>
                    {c.suppressedReason && (
                      <span className="ml-2 font-semibold text-destructive">Opted out ({c.suppressedReason})</span>
                    )}
                    {c.patientId && !c.hasMessageConsent && !c.suppressedReason && (
                      <span className="ml-2">Automated reminders paused (no active message consent)</span>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={c.assignedMembershipId ?? 'UNASSIGNED'}
                  onValueChange={(v) => update.mutate({ assignedMembershipId: v === 'UNASSIGNED' ? null : v })}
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
                  variant={c.automationPaused ? 'default' : 'outline'}
                  disabled={update.isPending}
                  onClick={() => update.mutate({
                    automationPaused: !c.automationPaused,
                    status: !c.automationPaused ? 'HANDED_OVER' : 'OPEN',
                  })}
                >
                  {c.automationPaused ? <Bot aria-hidden className="size-4" /> : <Hand aria-hidden className="size-4" />}
                  {c.automationPaused ? 'Resume bot' : 'Take over'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={update.isPending}
                  onClick={() => update.mutate({ status: c.status === 'CLOSED' ? 'OPEN' : 'CLOSED' })}
                >
                  {c.status === 'CLOSED' ? 'Reopen' : 'Close'}
                </Button>
              </div>
            </div>

            {/* Handover banner */}
            <div className="flex flex-col bg-background/60">
              {c.automationPaused && (
                <div className="flex items-center gap-2 border-b border-waiting/20 bg-pending/60 px-5 py-2 text-xs font-medium text-pending-foreground">
                  <Hand aria-hidden className="size-3.5 shrink-0" />
                  <span>Manual handover active — automated booking replies are paused until resumed.</span>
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
          </div>
        )
      }}
    </Loaded>
  )
}

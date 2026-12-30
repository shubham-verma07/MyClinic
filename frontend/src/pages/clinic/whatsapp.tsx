import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import { AlertTriangle, Copy, MessageCircle, QrCode, RefreshCw, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { ConfirmButton, Empty, Filter, Loaded, PageHeader, Pager, Panel, StatusBadge } from '@/components/common'
import { ViewCrossfade } from '@/components/motion-primitives'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs } from '@/components/ui/tabs'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api, query } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { queryClient, useClinic } from '@/lib/session'
import type { OpenWaSessionStatus, Page, WhatsappAutomationSummary, WhatsappMessageItem, WhatsappMessageStatus, WhatsappStatusResponse } from '@/lib/types'
import { cn } from '@/lib/utils'

const MESSAGE_TONES: Record<WhatsappMessageStatus, 'good' | 'waiting' | 'alert' | 'off'> = {
  QUEUED: 'waiting',
  SENT: 'good',
  DELIVERED: 'good',
  READ: 'good',
  FAILED: 'alert',
  SKIPPED_NO_CONSENT: 'off',
}
const MESSAGE_LABELS: Record<WhatsappMessageStatus, string> = {
  QUEUED: 'Queued',
  SENT: 'Sent',
  DELIVERED: 'Delivered',
  READ: 'Read',
  FAILED: 'Failed',
  SKIPPED_NO_CONSENT: 'Skipped (no consent)',
}

const SESSION_TONES: Record<OpenWaSessionStatus['status'], 'good' | 'waiting' | 'alert' | 'off'> = {
  CONNECTED: 'good',
  QR_READY: 'waiting',
  INITIALIZING: 'waiting',
  AUTHENTICATING: 'waiting',
  ACTION_REQUIRED: 'alert',
  FAILED: 'alert',
  DISCONNECTED: 'off',
}

export function WhatsappSettingsPage() {
  const clinic = useClinic()
  const clinicId = clinic.id
  const [tab, setTab] = useState<'setup' | 'messages'>('setup')

  const statusQuery = useQuery({
    queryKey: ['clinic', clinicId, 'whatsapp', 'status'],
    queryFn: () => api<WhatsappStatusResponse>('/integrations/whatsapp/status', { clinicId }),
    refetchInterval: (q) => {
      const s = q.state.data?.openwa?.status
      return s === 'QR_READY' || s === 'INITIALIZING' || s === 'AUTHENTICATING' ? 4000 : false
    },
  })

  return (
    <>
      <PageHeader
        title="WhatsApp"
        note="Provider-driven WhatsApp gateway for consent-checked booking and appointment notifications"
      >
        <Button asChild variant="outline">
          <Link to={`/c/${clinicId}/inbox`}>Open WhatsApp inbox</Link>
        </Button>
      </PageHeader>

      <div className="grid min-w-0 max-w-5xl gap-6">
        <Tabs
          value={tab}
          onChange={setTab}
          label="WhatsApp sections"
          layoutGroup="whatsapp-settings"
          items={[
            { value: 'setup', label: 'Provider & connection' },
            { value: 'messages', label: 'Message log' },
          ]}
        />

        <Loaded query={statusQuery}>
          {(status) => {
            const active = status.activeProvider ?? (status.openwa ? 'openwa' : 'meta')
            return (
              <ViewCrossfade viewKey={tab}>
                {tab === 'messages' ? (
                  <MessagesTab clinicId={clinicId} timeZone={clinic.timezone} />
                ) : active === 'openwa' ? (
                  <OpenWaSetupTab clinicId={clinicId} timeZone={clinic.timezone} status={status} />
                ) : active === 'none' ? (
                  <div className="grid gap-6">
                    <Panel title="Active provider">
                      <div className="p-5 text-sm text-muted-foreground">
                        <StatusBadge tone="off">Disabled</StatusBadge>
                        <p className="mt-2">Set <code className="rounded bg-muted px-1 py-0.5 text-xs">WHATSAPP_PROVIDER=openwa</code> in the server environment to enable self-hosted OpenWA pairing.</p>
                      </div>
                    </Panel>
                    <MetaFutureCard />
                  </div>
                ) : (
                  <MetaSetupTab key={`${status.account?.id ?? 'none'}-${status.account?.updatedAt ?? ''}`} clinicId={clinicId} timeZone={clinic.timezone} status={status} />
                )}
              </ViewCrossfade>
            )
          }}
        </Loaded>
      </div>
    </>
  )
}

function copyText(value: string, label: string) {
  void navigator.clipboard.writeText(value).then(() => toast.success(`${label} copied.`), () => toast.error('Could not copy.'))
}

function MetaFutureCard() {
  return (
    <Panel title="Meta WhatsApp Business Cloud API (Future Provider)">
      <div className="grid gap-2 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone="off">Not Configured / Coming Later</StatusBadge>
        </div>
        <p className="text-sm text-muted-foreground">
          Official Meta Cloud API stays inactive until business verification is complete.
          Switching later requires configuration changes (<code className="rounded bg-muted px-1 py-0.5 text-xs">WHATSAPP_PROVIDER=meta</code>),
          Meta credentials, and Meta webhook setup — with no changes to DocDin&apos;s appointment booking engine.
        </p>
      </div>
    </Panel>
  )
}

function AutomationPanel({ clinicId, timeZone, automation, capabilities }: { clinicId: string; timeZone: string; automation?: WhatsappAutomationSummary; capabilities?: OpenWaSessionStatus['capabilities'] }) {
  const [leadMinutes, setLeadMinutes] = useState(String(automation?.reminderLeadMinutes ?? 120))
  useEffect(() => {
    if (automation?.reminderLeadMinutes != null) {
      setLeadMinutes(String(automation.reminderLeadMinutes))
    }
  }, [automation?.reminderLeadMinutes])
  const update = useMutation({
    mutationFn: (body: Partial<Pick<WhatsappAutomationSummary, 'defaultLanguage' | 'interactiveBookingEnabled' | 'approvalConfirmationEnabled' | 'reminder2hEnabled' | 'reminderLeadMinutes'>>) =>
      api<WhatsappAutomationSummary>('/integrations/whatsapp/automation', {
        method: 'PATCH',
        clinicId,
        body,
      }),
    onSuccess: async () => {
      toast.success('WhatsApp automation settings updated.')
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'whatsapp'] })
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'notifications-admin'] })
    },
    onError: (err: Error) => toast.error(err.message),
  })

  if (!automation) return null

  return (
    <div className="grid gap-6">
      {!automation.hasPublishedPrivacyNotice && (
        <div role="alert" className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-300/70 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-100">
          <div className="flex min-w-0 items-start gap-2.5">
            <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" />
            <div className="min-w-0">
              <p className="font-semibold">Privacy notice required for automated messages</p>
              <p className="mt-1 text-amber-900/90 dark:text-amber-200/90">
                No clinic privacy notice is published yet, so DocDin cannot record patient <code className="rounded bg-amber-100 px-1 py-0.5 text-xs dark:bg-amber-900/50">APPOINTMENT_MESSAGES</code> consent.
                Approval confirmations and 2-hour reminders will be skipped until a privacy notice is published.
              </p>
            </div>
          </div>
          <Button asChild size="sm" variant="outline" className="shrink-0">
            <Link to={`/c/${clinicId}/settings/privacy`}>Publish privacy notice</Link>
          </Button>
        </div>
      )}

      <Panel
        title="Automation & bilingual settings"
        action={(
          <Button asChild size="sm" variant="outline">
            <Link to={`/c/${clinicId}/settings/notifications`}>Templates &amp; delivery logs</Link>
          </Button>
        )}
      >
        <div className="grid gap-5 p-5">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="grid gap-1.5">
              <Label htmlFor="wa-default-lang">Default language</Label>
              <Select
                value={automation.defaultLanguage}
                disabled={update.isPending}
                onValueChange={(v) => update.mutate({ defaultLanguage: v as 'en' | 'hi' })}
              >
                <SelectTrigger id="wa-default-lang"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="en">English (en)</SelectItem>
                  <SelectItem value="hi">हिंदी (hi)</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">New patients still pick English or हिंदी on first contact.</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Pending notifications</p>
              <p className="mt-1.5 font-heading text-2xl font-bold tabular-nums">{automation.pendingNotificationCount}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Skipped (no consent)</p>
              <p className={cn('mt-1.5 font-heading text-2xl font-bold tabular-nums', automation.skippedNoConsentCount > 0 && 'text-amber-700 dark:text-amber-300')}>
                {automation.skippedNoConsentCount}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Failed deliveries</p>
              <p className={cn('mt-1.5 font-heading text-2xl font-bold tabular-nums', automation.failedNotificationCount > 0 && 'text-destructive')}>
                {automation.failedNotificationCount}
              </p>
            </div>
          </div>

          <div className="grid gap-3 border-t pt-4 sm:grid-cols-3">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-sm">
              <Checkbox
                checked={automation.approvalConfirmationEnabled}
                disabled={update.isPending}
                onCheckedChange={(v) => update.mutate({ approvalConfirmationEnabled: v === true })}
              />
              <span>
                <span className="block font-medium">Approval confirmation</span>
                <span className="text-xs text-muted-foreground">Send bilingual confirmation when admin approves</span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-sm">
              <Checkbox
                checked={automation.reminder2hEnabled}
                disabled={update.isPending}
                onCheckedChange={(v) => update.mutate({ reminder2hEnabled: v === true })}
              />
              <span>
                <span className="block font-medium">Primary reminder</span>
                <span className="text-xs text-muted-foreground">Send automatic reminder before confirmed appointments</span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-sm">
              <Checkbox
                checked={automation.interactiveBookingEnabled}
                disabled={update.isPending}
                onCheckedChange={(v) => update.mutate({ interactiveBookingEnabled: v === true })}
              />
              <span>
                <span className="block font-medium">Interactive booking menus</span>
                <span className="text-xs text-muted-foreground">
                  {capabilities?.interactiveButtons && capabilities?.interactiveList
                    ? 'Uses native buttons and lists'
                    : 'Uses clean numbered text fallback on OpenWA v0.42.1 (never polls)'}
                </span>
              </span>
            </label>
          </div>

          <div className="flex flex-wrap items-end gap-3 border-t pt-4">
            <div className="grid gap-1.5">
              <Label htmlFor="wa-reminder-lead">Reminder lead time (minutes)</Label>
              <Input
                id="wa-reminder-lead"
                type="number"
                min={15}
                max={1440}
                value={leadMinutes}
                onChange={(e) => setLeadMinutes(e.target.value)}
                className="w-36 tabular-nums"
              />
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={update.isPending}
              onClick={() => {
                const parsed = Number(leadMinutes)
                if (!Number.isInteger(parsed) || parsed < 15 || parsed > 1440) {
                  toast.error('Enter a whole number between 15 and 1440 minutes.')
                  return
                }
                update.mutate({ reminderLeadMinutes: parsed })
              }}
            >
              Save reminder timing
            </Button>
            <p className="text-xs text-muted-foreground">Default is 120 minutes (2 hours before appointment).</p>
          </div>

          <div className="grid gap-3 border-t pt-4 text-sm sm:grid-cols-2">
            <div>
              <p className="text-xs text-muted-foreground">Last successful message</p>
              <p className="mt-1 tabular-nums">{automation.lastSuccessfulMessageAt ? formatDateTime(automation.lastSuccessfulMessageAt, timeZone) : 'None yet'}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Last failed / skipped message</p>
              <p className="mt-1 tabular-nums">{automation.lastFailedMessageAt ? formatDateTime(automation.lastFailedMessageAt, timeZone) : 'None'}</p>
              {automation.lastFailedReason && <p className="mt-0.5 text-xs text-destructive break-words">{automation.lastFailedReason}</p>}
            </div>
          </div>
        </div>
      </Panel>
    </div>
  )
}

function OpenWaSetupTab({ clinicId, timeZone, status }: { clinicId: string; timeZone: string; status: WhatsappStatusResponse }) {
  const openwa = status.openwa
  const [sessionName, setSessionName] = useState(openwa?.sessionName ?? '')
  const [error, setError] = useState<string | null>(null)
  const [qrOverride, setQrOverride] = useState<string | null>(null)

  const qrCode = openwa?.status === 'CONNECTED' ? null : (openwa?.qrCode ?? qrOverride)

  const startSession = useMutation({
    mutationFn: () => api<{ status: string; qrCode?: string | null }>('/integrations/whatsapp/session/start', {
      method: 'POST',
      clinicId,
      body: sessionName.trim() ? { sessionName: sessionName.trim() } : {},
    }),
    onSuccess: async (res) => {
      setError(null)
      setQrOverride(res.qrCode ?? null)
      toast.success(res.status === 'CONNECTED' ? 'OpenWA session is connected.' : 'OpenWA session started.')
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'whatsapp'] })
    },
    onError: (err: Error) => setError(err.message),
  })

  const refreshQr = useMutation({
    mutationFn: () => api<{ status: string; qrCode: string | null }>('/integrations/whatsapp/session/qr', { clinicId }),
    onSuccess: async (res) => {
      setError(null)
      setQrOverride(res.qrCode)
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'whatsapp'] })
    },
    onError: (err: Error) => setError(err.message),
  })

  async function disconnect(logout: boolean) {
    await api('/integrations/whatsapp/session/disconnect', {
      method: 'POST',
      clinicId,
      body: { logout },
    })
    setQrOverride(null)
    await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'whatsapp'] })
  }

  return (
    <div className="grid gap-6">
      <AutomationPanel clinicId={clinicId} timeZone={timeZone} automation={status.automation} capabilities={openwa?.capabilities} />

      <Panel
        title="Active provider: OpenWA (Self-Hosted)"
        action={openwa?.sessionId && openwa.status !== 'DISCONNECTED' && (
          <div className="flex flex-wrap gap-2">
            <ConfirmButton
              label="Stop session"
              confirm="Stop"
              done="Session stopped"
              title="Stop OpenWA session?"
              description="Temporarily disconnects without unlinking your WhatsApp phone. You can restart anytime."
              action={() => disconnect(false)}
            />
            <ConfirmButton
              destructive
              label="Unlink device"
              confirm="Unlink"
              done="Device unlinked"
              title="Unlink WhatsApp device?"
              description="Logs out of WhatsApp on the OpenWA gateway and clears the webhook registration. Message logs stay intact."
              action={() => disconnect(true)}
            />
          </div>
        )}
      >
        <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="text-xs text-muted-foreground">Gateway health</p>
            <div className="mt-1">
              <StatusBadge tone={openwa?.gatewayHealthy ? 'good' : 'alert'}>
                {openwa?.gatewayHealthy ? 'Healthy' : 'Unreachable'}
              </StatusBadge>
            </div>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Session status</p>
            <div className="mt-1">
              <StatusBadge tone={SESSION_TONES[openwa?.status ?? 'DISCONNECTED']}>
                {openwa?.status ?? 'DISCONNECTED'}
              </StatusBadge>
            </div>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Linked number</p>
            <p className="mt-1 font-medium tabular-nums">{openwa?.displayPhone ?? 'Not paired'}</p>
            {openwa?.pushName && <p className="text-xs text-muted-foreground">{openwa.pushName}</p>}
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Last successful connection</p>
            <p className="mt-1 text-sm tabular-nums">{openwa?.connectedAt ? formatDateTime(openwa.connectedAt, timeZone) : 'Never'}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Last webhook received</p>
            <p className="mt-1 text-sm tabular-nums">{openwa?.lastWebhookAt ? formatDateTime(openwa.lastWebhookAt, timeZone) : 'Not yet'}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Last message</p>
            <p className="mt-1 text-sm tabular-nums">{openwa?.lastMessageAt ? formatDateTime(openwa.lastMessageAt, timeZone) : 'Never'}</p>
          </div>
          <div className="sm:col-span-2">
            <p className="text-xs text-muted-foreground">Session ID</p>
            <p className="mt-1 break-all font-mono text-xs">{openwa?.sessionId ?? 'Not initialized'}</p>
          </div>
        </div>

        {(error || openwa?.lastError || openwa?.lastWebhookError) && (
          <div className="mx-5 mb-5 grid gap-2">
            {error && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
            {openwa?.lastError && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{openwa.lastError}</p>}
            {openwa?.lastWebhookError && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">Webhook error: {openwa.lastWebhookError}</p>}
          </div>
        )}

        <div className="flex items-start gap-2.5 border-t bg-muted/30 px-5 py-3 text-sm text-muted-foreground">
          <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
          <p>
            OpenWA API keys and webhook HMAC secrets stay strictly server-side and are never returned to the browser.
            Every outbound message checks active <strong className="text-foreground">APPOINTMENT_MESSAGES</strong> consent and <strong className="text-foreground">STOP</strong> suppressions first.
          </p>
        </div>
      </Panel>

      <Panel title="QR code pairing">
        <div className="grid gap-5 p-5 sm:grid-cols-[1fr_auto] sm:items-start">
          <div className="grid gap-4">
            <div className="grid max-w-sm gap-2">
              <Label htmlFor="openwa-session-name">Session name (optional, alphanumeric & hyphens)</Label>
              <Input
                id="openwa-session-name"
                value={sessionName}
                onChange={(e) => setSessionName(e.target.value)}
                placeholder="docdin-clinic"
                pattern="[a-zA-Z0-9-]{3,50}"
                disabled={Boolean(openwa?.sessionId)}
              />
            </div>
            <p className="text-sm text-muted-foreground">
              Click <strong>Start session / Get QR</strong>, then open WhatsApp on your dedicated clinic test phone →
              <strong> Linked devices → Link a device</strong> and scan the QR code.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" disabled={startSession.isPending || !openwa?.configured} onClick={() => startSession.mutate()}>
                <QrCode aria-hidden className="size-4" />
                {startSession.isPending ? 'Starting…' : openwa?.sessionId ? 'Start / resume session' : 'Start session / Get QR'}
              </Button>
              {openwa?.sessionId && openwa.status !== 'CONNECTED' && (
                <Button type="button" variant="outline" disabled={refreshQr.isPending} onClick={() => refreshQr.mutate()}>
                  <RefreshCw aria-hidden className="size-4" />
                  Refresh QR
                </Button>
              )}
            </div>
          </div>

          <div className="flex size-56 shrink-0 items-center justify-center rounded-2xl border-2 border-dashed border-primary/30 bg-white p-3.5 shadow-[var(--shadow-card)]">
            {openwa?.status === 'CONNECTED' ? (
              <div className="text-center text-sm text-navy">
                <p className="font-heading font-bold">Paired</p>
                <p className="mt-1 text-xs text-slate-600">Ready to receive bookings</p>
              </div>
            ) : qrCode ? (
              <img src={qrCode} alt="OpenWA WhatsApp pairing QR code" className="size-full object-contain" />
            ) : (
              <p className="text-center text-xs text-slate-600">No active QR code yet. Click Start session to generate one.</p>
            )}
          </div>
        </div>
      </Panel>

      <Panel title="Internal webhook endpoint">
        <div className="grid gap-3 p-5">
          <Label htmlFor="openwa-webhook-url">Registered automatically on OpenWA session start</Label>
          <div className="flex flex-wrap gap-2">
            <Input id="openwa-webhook-url" readOnly value={status.webhookUrl} className="min-w-0 flex-1 font-mono text-sm" />
            <Button type="button" variant="outline" onClick={() => copyText(status.webhookUrl, 'Webhook URL')}>
              <Copy aria-hidden className="size-4" />
              Copy
            </Button>
          </div>
        </div>
      </Panel>

      <MetaFutureCard />
    </div>
  )
}

function MetaSetupTab({ clinicId, timeZone, status }: { clinicId: string; timeZone: string; status: WhatsappStatusResponse }) {
  const acct = status.account
  const [wabaId, setWabaId] = useState(acct?.wabaId ?? '')
  const [phoneNumberId, setPhoneNumberId] = useState(acct?.phoneNumberId ?? '')
  const [displayPhone, setDisplayPhone] = useState(acct?.displayPhone ?? '')
  const [apiVersion, setApiVersion] = useState(acct?.apiVersion ?? 'v25.0')
  const [accessToken, setAccessToken] = useState('')
  const [appSecret, setAppSecret] = useState('')
  const [verifyToken, setVerifyToken] = useState('')
  const [oneTimeVerifyToken, setOneTimeVerifyToken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const save = useMutation({
    mutationFn: (rotateVerifyToken: boolean) => api<{ verifyToken?: string }>('/integrations/whatsapp/config', {
      method: 'PUT',
      clinicId,
      body: {
        wabaId: wabaId.trim(),
        phoneNumberId: phoneNumberId.trim(),
        displayPhone: displayPhone.trim(),
        apiVersion: apiVersion.trim() || 'v25.0',
        ...(accessToken.trim() ? { accessToken: accessToken.trim() } : {}),
        ...(appSecret.trim() ? { appSecret: appSecret.trim() } : {}),
        ...(verifyToken.trim() ? { verifyToken: verifyToken.trim() } : {}),
        ...(rotateVerifyToken ? { rotateVerifyToken: true } : {}),
      },
    }),
    onSuccess: async (res) => {
      setAccessToken('')
      setAppSecret('')
      setVerifyToken('')
      setError(null)
      if (res.verifyToken) setOneTimeVerifyToken(res.verifyToken)
      toast.success('WhatsApp settings saved.')
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'whatsapp'] })
    },
    onError: (err: Error) => setError(err.message),
  })

  async function disconnect() {
    await api('/integrations/whatsapp', { method: 'DELETE', clinicId })
    setOneTimeVerifyToken(null)
    await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'whatsapp'] })
  }

  return (
    <div className="grid gap-6">
      <Panel
        title="Active provider: Meta WhatsApp Business Cloud API"
        action={acct && acct.status !== 'DISCONNECTED' && (
          <ConfirmButton
            destructive
            label="Disconnect"
            confirm="Disconnect"
            done="WhatsApp disconnected"
            title="Disconnect WhatsApp Business Cloud API?"
            description="Stored access tokens, app secret and webhook verify token are cleared immediately. Message logs stay intact."
            action={disconnect}
          />
        )}
      >
        <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="text-xs text-muted-foreground">Status</p>
            <div className="mt-1">
              <StatusBadge tone={acct?.status === 'CONNECTED' ? 'good' : acct?.status === 'PENDING' ? 'waiting' : 'off'}>
                {acct?.status ?? 'Not connected'}
              </StatusBadge>
            </div>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Display number</p>
            <p className="mt-1 font-medium tabular-nums">{acct?.displayPhone ?? '—'}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Webhook verified</p>
            <p className="mt-1 text-sm tabular-nums">{acct?.webhookVerifiedAt ? formatDateTime(acct.webhookVerifiedAt, timeZone) : 'Not yet'}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Last message</p>
            <p className="mt-1 text-sm tabular-nums">{acct?.lastMessageAt ? formatDateTime(acct.lastMessageAt, timeZone) : 'Never'}</p>
          </div>
        </div>
        {acct?.lastError && (
          <p role="alert" className="mx-5 mb-5 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{acct.lastError}</p>
        )}
      </Panel>

      <Panel title="Webhook endpoint">
        <div className="grid gap-3 p-5">
          <Label htmlFor="wa-webhook-url">Callback URL (configure in Meta App Dashboard)</Label>
          <div className="flex flex-wrap gap-2">
            <Input id="wa-webhook-url" readOnly value={status.webhookUrl} className="min-w-0 flex-1 font-mono text-sm" />
            <Button type="button" variant="outline" onClick={() => copyText(status.webhookUrl, 'Webhook URL')}>
              <Copy aria-hidden className="size-4" />
              Copy
            </Button>
          </div>
          {oneTimeVerifyToken && (
            <div role="status" className="grid gap-2 rounded-lg border border-pending-foreground/25 bg-pending p-4 text-sm text-pending-foreground">
              <p><strong>New verify token (shown once):</strong> copy it into Meta App Dashboard now.</p>
              <div className="flex flex-wrap gap-2">
                <Input readOnly value={oneTimeVerifyToken} className="min-w-0 flex-1 bg-card font-mono text-sm text-foreground" />
                <Button type="button" variant="outline" onClick={() => copyText(oneTimeVerifyToken, 'Verify token')}>
                  <Copy aria-hidden className="size-4" />
                  Copy
                </Button>
              </div>
            </div>
          )}
        </div>
      </Panel>

      <Panel title="Cloud API credentials">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            setError(null)
            save.mutate(false)
          }}
          className="grid gap-4 p-5"
        >
          {error && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="wa-waba">WhatsApp Business Account ID (WABA)</Label>
              <Input id="wa-waba" value={wabaId} onChange={(e) => setWabaId(e.target.value)} required autoComplete="off" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="wa-phone-id">Phone Number ID</Label>
              <Input id="wa-phone-id" value={phoneNumberId} onChange={(e) => setPhoneNumberId(e.target.value)} required autoComplete="off" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="wa-display-phone">Business phone number</Label>
              <Input id="wa-display-phone" value={displayPhone} onChange={(e) => setDisplayPhone(e.target.value)} placeholder="+91 98765 43210" required autoComplete="off" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="wa-api-version">Graph API version</Label>
              <Input id="wa-api-version" value={apiVersion} onChange={(e) => setApiVersion(e.target.value)} placeholder="v25.0" autoComplete="off" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="wa-token">
                Permanent access token {acct?.hasAccessToken && <span className="font-normal text-muted-foreground">(saved — leave blank to keep)</span>}
              </Label>
              <Input id="wa-token" type="password" value={accessToken} onChange={(e) => setAccessToken(e.target.value)} autoComplete="new-password" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="wa-secret">
                Meta App Secret {acct?.hasAppSecret && <span className="font-normal text-muted-foreground">(saved — leave blank to keep)</span>}
              </Label>
              <Input id="wa-secret" type="password" value={appSecret} onChange={(e) => setAppSecret(e.target.value)} autoComplete="new-password" />
            </div>
          </div>
          <div className="grid gap-2 sm:max-w-md">
            <Label htmlFor="wa-verify">
              Webhook verify token {acct?.hasVerifyToken && <span className="font-normal text-muted-foreground">(saved — leave blank to keep)</span>}
            </Label>
            <Input id="wa-verify" type="password" value={verifyToken} onChange={(e) => setVerifyToken(e.target.value)} autoComplete="new-password" placeholder="Optional custom token (min 12 chars)" />
          </div>
          <div className="flex flex-wrap gap-2 pt-2">
            <Button type="submit" disabled={save.isPending}>
              <MessageCircle aria-hidden className="size-4" />
              {save.isPending ? 'Saving…' : 'Save credentials'}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={save.isPending || !wabaId.trim() || !phoneNumberId.trim() || !displayPhone.trim()}
              onClick={() => save.mutate(true)}
            >
              Generate new verify token
            </Button>
          </div>
        </form>
      </Panel>
    </div>
  )
}

function MessagesTab({ clinicId, timeZone }: { clinicId: string; timeZone: string }) {
  const [direction, setDirection] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)

  const messages = useQuery({
    queryKey: ['clinic', clinicId, 'whatsapp', 'messages', direction, status, page],
    placeholderData: keepPreviousData,
    queryFn: () => api<Page<WhatsappMessageItem>>(
      `/integrations/whatsapp/messages${query({ direction: direction || undefined, status: status || undefined, page, pageSize: 20 })}`,
      { clinicId },
    ),
  })

  return (
    <Panel
      title="Message log"
      className={cn(messages.isPlaceholderData && 'opacity-60')}
      action={(
        <div className="flex flex-wrap gap-2">
          <Filter
            label="Direction"
            all="All directions"
            options={{ OUTBOUND: 'Outbound', INBOUND: 'Inbound' }}
            value={direction}
            onChange={(v) => { setDirection(v); setPage(1) }}
          />
          <Filter
            label="Status"
            all="All statuses"
            options={MESSAGE_LABELS}
            value={status}
            onChange={(v) => { setStatus(v); setPage(1) }}
          />
        </div>
      )}
    >
      <Loaded query={messages}>
        {(data) => data.items.length === 0 ? (
          <Empty>No WhatsApp messages recorded yet.</Empty>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Direction</TableHead>
                    <TableHead>Patient</TableHead>
                    <TableHead>Phone</TableHead>
                    <TableHead>Summary</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.items.map((m) => (
                    <TableRow key={m.id}>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground tabular-nums">{formatDateTime(m.createdAt, timeZone)}</TableCell>
                      <TableCell className="text-sm">{m.direction === 'INBOUND' ? 'Inbound' : 'Outbound'}</TableCell>
                      <TableCell className="text-sm font-medium">{m.patientName ?? '—'}</TableCell>
                      <TableCell className="font-mono text-sm tabular-nums">{m.phoneLast4 ? `••••${m.phoneLast4}` : '—'}</TableCell>
                      <TableCell className="max-w-xs break-words text-sm text-muted-foreground">
                        {m.summary ?? m.templateName ?? '—'}
                        {m.errorMessage && <span className="block text-xs text-destructive">{m.errorMessage}</span>}
                      </TableCell>
                      <TableCell><StatusBadge tone={MESSAGE_TONES[m.status]}>{MESSAGE_LABELS[m.status]}</StatusBadge></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <Pager data={data} onPage={setPage} />
          </>
        )}
      </Loaded>
    </Panel>
  )
}

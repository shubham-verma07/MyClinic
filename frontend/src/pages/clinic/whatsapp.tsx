import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import { Copy, MessageCircle, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { ConfirmButton, Empty, Filter, Loaded, PageHeader, Pager, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api, query } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { queryClient, useClinic } from '@/lib/session'
import type { Page, WhatsappMessageItem, WhatsappMessageStatus, WhatsappStatusResponse } from '@/lib/types'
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

export function WhatsappSettingsPage() {
  const clinic = useClinic()
  const clinicId = clinic.id
  const [tab, setTab] = useState<'setup' | 'messages'>('setup')

  const statusQuery = useQuery({
    queryKey: ['clinic', clinicId, 'whatsapp', 'status'],
    queryFn: () => api<WhatsappStatusResponse>('/integrations/whatsapp/status', { clinicId }),
  })

  return (
    <>
      <PageHeader title="WhatsApp" note="Connect Meta WhatsApp Business Cloud API for consent-checked appointment messages" />

      <div className="grid min-w-0 max-w-5xl gap-6">
        <div role="tablist" aria-label="WhatsApp sections" className="flex w-fit max-w-full flex-wrap gap-1 rounded-lg border bg-card p-1">
          {([
            ['setup', 'Connection & setup'],
            ['messages', 'Message log'],
          ] as const).map(([key, label]) => (
            <Button key={key} role="tab" aria-selected={tab === key} variant={tab === key ? 'default' : 'ghost'} size="sm" onClick={() => setTab(key)}>
              {label}
            </Button>
          ))}
        </div>

        <Loaded query={statusQuery}>
          {(status) => tab === 'setup' ? (
            <SetupTab key={`${status.account?.id ?? 'none'}-${status.account?.updatedAt ?? ''}`} clinicId={clinicId} timeZone={clinic.timezone} status={status} />
          ) : (
            <MessagesTab clinicId={clinicId} timeZone={clinic.timezone} />
          )}
        </Loaded>
      </div>
    </>
  )
}

function SetupTab({ clinicId, timeZone, status }: { clinicId: string; timeZone: string; status: WhatsappStatusResponse }) {
  const acct = status.account
  const [wabaId, setWabaId] = useState(acct?.wabaId ?? '')
  const [phoneNumberId, setPhoneNumberId] = useState(acct?.phoneNumberId ?? '')
  const [displayPhone, setDisplayPhone] = useState(acct?.displayPhone ?? '')
  const [apiVersion, setApiVersion] = useState(acct?.apiVersion ?? 'v22.0')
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
        apiVersion: apiVersion.trim() || 'v22.0',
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

  function copy(value: string, label: string) {
    void navigator.clipboard.writeText(value).then(() => toast.success(`${label} copied.`), () => toast.error('Could not copy.'))
  }

  return (
    <div className="grid gap-6">
      <Panel
        title="Connection status"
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
        <div className="flex items-start gap-2.5 border-t bg-muted/30 px-5 py-3 text-sm text-muted-foreground">
          <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
          <p>
            Access tokens and app secrets are encrypted at rest with your clinic&apos;s envelope key and are never returned to the browser.
            Every outbound template message checks active <strong className="text-foreground">APPOINTMENT_MESSAGES</strong> consent immediately before sending.
          </p>
        </div>
      </Panel>

      <Panel title="Webhook endpoint">
        <div className="grid gap-3 p-5">
          <Label htmlFor="wa-webhook-url">Callback URL (configure in Meta App Dashboard)</Label>
          <div className="flex flex-wrap gap-2">
            <Input id="wa-webhook-url" readOnly value={status.webhookUrl} className="min-w-0 flex-1 font-mono text-sm" />
            <Button type="button" variant="outline" onClick={() => copy(status.webhookUrl, 'Webhook URL')}>
              <Copy aria-hidden className="size-4" />
              Copy
            </Button>
          </div>
          {oneTimeVerifyToken && (
            <div role="status" className="grid gap-2 rounded-lg border border-pending-foreground/25 bg-pending p-4 text-sm text-pending-foreground">
              <p><strong>New verify token (shown once):</strong> copy it into Meta App Dashboard now.</p>
              <div className="flex flex-wrap gap-2">
                <Input readOnly value={oneTimeVerifyToken} className="min-w-0 flex-1 bg-card font-mono text-sm text-foreground" />
                <Button type="button" variant="outline" onClick={() => copy(oneTimeVerifyToken, 'Verify token')}>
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
              <Input id="wa-api-version" value={apiVersion} onChange={(e) => setApiVersion(e.target.value)} placeholder="v22.0" autoComplete="off" />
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

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye, Plus, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Chip, Empty, Filter, Loaded, PageHeader, Pager, Panel, StatusBadge } from '@/components/common'
import { MotionStagger, ViewCrossfade } from '@/components/motion-primitives'
import { KpiCard } from '@/components/ui/kpi-card'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs } from '@/components/ui/tabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { api, query } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import {
  ALLOWED_VARIABLES,
  APPROVAL_STATUS_LABELS,
  APPROVAL_STATUS_TONES,
  CAMEL_TEMPLATE_VARIABLES,
  CHANNEL_LABELS,
  DELIVERY_STATUS_LABELS,
  DELIVERY_STATUS_TONES,
  formatEventLabel,
  formatQuietWindow,
  LANGUAGE_LABELS,
  type FailureCategory,
  type MessageEscalationItem,
  type NotificationChannel,
  type NotificationDeliveryItem,
  type NotificationDeliverySummary,
  type NotificationProvidersResponse,
  type NotificationRuleItem,
  type NotificationTemplateItem,
} from '@/lib/notifications'
import { useClinic } from '@/lib/session'
import type { Page } from '@/lib/types'

type AdminTab = 'rules' | 'templates' | 'deliveries' | 'failures' | 'providers'

const FAILURE_CATEGORY_FILTERS = {
  TEMPORARY: 'Temporary',
  PERMANENT: 'Permanent',
  CONSENT: 'Consent blocked',
}

const CHANNEL_FILTERS = {
  WHATSAPP: 'WhatsApp',
  EMAIL: 'Email',
  SMS: 'SMS',
}

const LANGUAGE_FILTERS = {
  en: 'English',
  hi: 'हिंदी (Hindi)',
}

const DELIVERY_STATUS_FILTERS = {
  QUEUED: 'Queued',
  ACCEPTED: 'Accepted',
  SENT: 'Sent',
  DELIVERED: 'Delivered',
  READ: 'Read',
  FAILED: 'Failed',
  RETRYING: 'Retrying',
  EXHAUSTED: 'Exhausted (DLQ)',
  SKIPPED: 'Skipped',
  SUPPRESSED: 'Suppressed',
  CANCELLED: 'Cancelled',
}

export function NotificationsAdminPage() {
  const clinic = useClinic()
  const clinicId = clinic.id
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<AdminTab>('rules')
  const [deliveryPage, setDeliveryPage] = useState(1)
  const [failurePage, setFailurePage] = useState(1)
  const [failureCategoryFilter, setFailureCategoryFilter] = useState('')
  const [channelFilter, setChannelFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [templateChannel, setTemplateChannel] = useState('')
  const [templateLanguage, setTemplateLanguage] = useState('')

  const [previewData, setPreviewData] = useState<{ name: string; subject: string | null; text: string; channel: NotificationChannel; approvalStatus: string } | null>(null)
  const [editingTemplate, setEditingTemplate] = useState<NotificationTemplateItem | null>(null)
  const [tplDraft, setTplDraft] = useState({ name: '', subject: '', bodyText: '', whatsappTemplateName: '' })
  const [createTplOpen, setCreateTplOpen] = useState(false)
  const [newTpl, setNewTpl] = useState({
    channel: 'WHATSAPP' as NotificationChannel,
    eventType: 'appointment.confirmed',
    language: 'en' as 'en' | 'hi',
    code: '',
    name: '',
    subject: '',
    bodyText: '',
    whatsappTemplateName: '',
  })

  const [providerDialog, setProviderDialog] = useState<'EMAIL' | 'SMS' | null>(null)
  const [emailForm, setEmailForm] = useState({ smtpHost: '', smtpPort: '587', smtpSecurity: 'starttls', smtpUser: '', smtpPassword: '', fromEmail: '', rotateWebhookSecret: false })
  const [smsForm, setSmsForm] = useState({ providerType: 'http_sms', apiUrl: '', apiKey: '', senderAddress: '', dltEntityId: '', rotateWebhookSecret: false })
  const [issuedSecret, setIssuedSecret] = useState<{ channel: string; secret: string } | null>(null)

  const summary = useQuery({
    queryKey: ['clinic', clinicId, 'notifications-admin', 'summary'],
    queryFn: () => api<NotificationDeliverySummary>('/notification-deliveries/summary', { clinicId }),
  })

  const rules = useQuery({
    queryKey: ['clinic', clinicId, 'notifications-admin', 'rules'],
    enabled: tab === 'rules',
    queryFn: () => api<NotificationRuleItem[]>('/automation-rules', { clinicId }),
  })

  const templates = useQuery({
    queryKey: ['clinic', clinicId, 'notifications-admin', 'templates', templateChannel, templateLanguage],
    enabled: tab === 'templates',
    queryFn: () => api<NotificationTemplateItem[]>(
      `/notification-templates${query({ channel: templateChannel || undefined, language: templateLanguage || undefined })}`,
      { clinicId },
    ),
  })

  const deliveries = useQuery({
    queryKey: ['clinic', clinicId, 'notifications-admin', 'deliveries', deliveryPage, channelFilter, statusFilter],
    placeholderData: keepPreviousData,
    enabled: tab === 'deliveries',
    queryFn: () => api<Page<NotificationDeliveryItem>>(
      `/notification-deliveries${query({ page: deliveryPage, pageSize: 20, channel: channelFilter || undefined, status: statusFilter || undefined })}`,
      { clinicId },
    ),
  })

  const failures = useQuery({
    queryKey: ['clinic', clinicId, 'notifications-admin', 'failures', failurePage, channelFilter, failureCategoryFilter],
    placeholderData: keepPreviousData,
    enabled: tab === 'failures',
    queryFn: () => api<Page<NotificationDeliveryItem>>(
      `/notification-deliveries/failures${query({
        page: failurePage,
        pageSize: 20,
        channel: channelFilter || undefined,
        failureCategory: (failureCategoryFilter as FailureCategory) || undefined,
      })}`,
      { clinicId },
    ),
  })

  const escalations = useQuery({
    queryKey: ['clinic', clinicId, 'notifications-admin', 'escalations', failureCategoryFilter],
    enabled: tab === 'failures',
    queryFn: () => api<Page<MessageEscalationItem>>(
      `/notification-deliveries/escalations${query({ page: 1, pageSize: 20, failureCategory: (failureCategoryFilter as FailureCategory) || undefined })}`,
      { clinicId },
    ),
  })

  const resolveEscalation = useMutation({
    mutationFn: ({ id, internalNote }: { id: string; internalNote?: string }) =>
      api(`/notification-deliveries/escalations/${id}/resolve`, {
        method: 'POST',
        clinicId,
        body: { status: 'RESOLVED', ...(internalNote ? { internalNote } : {}) },
      }),
    onSuccess: () => {
      toast.success('Escalation resolved.')
      void refreshAll()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const providers = useQuery({
    queryKey: ['clinic', clinicId, 'notifications-admin', 'providers'],
    enabled: tab === 'providers',
    queryFn: () => api<NotificationProvidersResponse>('/notification-providers', { clinicId }),
  })

  const refreshAll = () => queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'notifications-admin'] })

  const toggleRule = useMutation({
    mutationFn: ({ id, enable }: { id: string; enable: boolean }) =>
      api(`/automation-rules/${id}/${enable ? 'enable' : 'disable'}`, { method: 'POST', clinicId }),
    onSuccess: () => {
      toast.success('Automation rule updated.')
      void refreshAll()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const previewTemplate = useMutation({
    mutationFn: (tpl: NotificationTemplateItem) =>
      api<{ subject: string | null; text: string; channel: NotificationChannel; approvalStatus: string }>(
        `/notification-templates/${tpl.id}/preview`,
        { method: 'POST', clinicId, body: {} },
      ).then((res) => ({ ...res, name: tpl.name })),
    onSuccess: (data) => setPreviewData(data),
    onError: (err: Error) => toast.error(err.message),
  })

  const updateTemplate = useMutation({
    mutationFn: () => api(`/notification-templates/${editingTemplate!.id}`, {
      method: 'PATCH',
      clinicId,
      body: {
        name: tplDraft.name,
        subject: tplDraft.subject.trim() || null,
        bodyText: tplDraft.bodyText,
        ...(editingTemplate!.channel === 'WHATSAPP' ? { whatsappTemplateName: tplDraft.whatsappTemplateName.trim() || null } : {}),
      },
    }),
    onSuccess: () => {
      setEditingTemplate(null)
      toast.success('Template saved.')
      void refreshAll()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const createTemplate = useMutation({
    mutationFn: () => api('/notification-templates', {
      method: 'POST',
      clinicId,
      body: {
        channel: newTpl.channel,
        eventType: newTpl.eventType,
        language: newTpl.language,
        code: newTpl.code.trim(),
        name: newTpl.name.trim(),
        ...(newTpl.subject.trim() ? { subject: newTpl.subject.trim() } : {}),
        bodyText: newTpl.bodyText,
        ...(newTpl.channel === 'WHATSAPP' && newTpl.whatsappTemplateName.trim()
          ? { whatsappTemplateName: newTpl.whatsappTemplateName.trim() }
          : {}),
      },
    }),
    onSuccess: () => {
      setCreateTplOpen(false)
      toast.success('Template created.')
      void refreshAll()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const toggleTemplate = useMutation({
    mutationFn: ({ id, active, markApproved }: { id: string; active: boolean; markApproved?: boolean }) =>
      api(`/notification-templates/${id}/${active ? 'activate' : 'deactivate'}`, {
        method: 'POST',
        clinicId,
        body: active ? { markApproved } : undefined,
      }),
    onSuccess: () => {
      toast.success('Template status updated.')
      void refreshAll()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const retryDelivery = useMutation({
    mutationFn: (id: string) => api(`/notification-deliveries/${id}/retry`, { method: 'POST', clinicId }),
    onSuccess: () => {
      toast.success('Delivery re-queued for retry.')
      void refreshAll()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const saveEmailProvider = useMutation({
    mutationFn: () => api<{ webhookSecret?: string }>('/notification-providers/EMAIL', {
      method: 'PUT',
      clinicId,
      body: {
        providerType: 'smtp',
        isEnabled: true,
        smtpHost: emailForm.smtpHost.trim(),
        smtpPort: Number(emailForm.smtpPort) || 587,
        smtpSecurity: emailForm.smtpSecurity,
        ...(emailForm.smtpUser.trim() ? { smtpUser: emailForm.smtpUser.trim() } : {}),
        ...(emailForm.smtpPassword ? { smtpPassword: emailForm.smtpPassword } : {}),
        fromEmail: emailForm.fromEmail.trim(),
        senderAddress: emailForm.fromEmail.trim(),
        ...(emailForm.rotateWebhookSecret ? { rotateWebhookSecret: true } : {}),
      },
    }),
    onSuccess: (res) => {
      setProviderDialog(null)
      setEmailForm({ smtpHost: '', smtpPort: '587', smtpSecurity: 'starttls', smtpUser: '', smtpPassword: '', fromEmail: '', rotateWebhookSecret: false })
      if (res.webhookSecret) setIssuedSecret({ channel: 'EMAIL', secret: res.webhookSecret })
      toast.success('Email provider saved (encrypted at rest).')
      void refreshAll()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const saveSmsProvider = useMutation({
    mutationFn: () => api<{ webhookSecret?: string }>('/notification-providers/SMS', {
      method: 'PUT',
      clinicId,
      body: {
        providerType: smsForm.providerType,
        isEnabled: true,
        apiUrl: smsForm.apiUrl.trim(),
        ...(smsForm.apiKey ? { apiKey: smsForm.apiKey } : {}),
        ...(smsForm.senderAddress.trim() ? { senderAddress: smsForm.senderAddress.trim() } : {}),
        ...(smsForm.dltEntityId.trim() ? { dltEntityId: smsForm.dltEntityId.trim() } : {}),
        ...(smsForm.rotateWebhookSecret ? { rotateWebhookSecret: true } : {}),
      },
    }),
    onSuccess: (res) => {
      setProviderDialog(null)
      setSmsForm({ providerType: 'http_sms', apiUrl: '', apiKey: '', senderAddress: '', dltEntityId: '', rotateWebhookSecret: false })
      if (res.webhookSecret) setIssuedSecret({ channel: 'SMS', secret: res.webhookSecret })
      toast.success('SMS provider saved (encrypted at rest).')
      void refreshAll()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  return (
    <>
      <PageHeader title="Notifications & automation" note="Rules, message templates, delivery logs, and provider settings">
        <Button asChild variant="outline"><Link to={`/c/${clinicId}/notifications`}>My inbox</Link></Button>
        <Button asChild variant="outline"><Link to={`/c/${clinicId}/integrations/whatsapp`}>WhatsApp setup</Link></Button>
      </PageHeader>

      <div className="grid min-w-0 gap-6">
        <Loaded query={summary}>
          {(s) => (
            <MotionStagger className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <KpiCard item={{ label: 'Total sent', value: s.totalSent }} />
              <KpiCard item={{ label: 'Delivered', value: s.delivered, tone: 'primary' }} />
              <KpiCard item={{ label: 'Retrying', value: s.retrying ?? 0, tone: (s.retrying ?? 0) > 0 ? 'amber' : 'default' }} />
              <KpiCard item={{ label: 'Failed / DLQ', value: s.failed, tone: s.failed > 0 ? 'danger' : 'default' }} />
              <KpiCard item={{ label: 'Open escalations', value: s.openEscalations ?? 0, tone: (s.openEscalations ?? 0) > 0 ? 'danger' : 'default' }} />
              <KpiCard item={{ label: 'Delivery rate', value: `${s.deliveryRate}%`, tone: 'primary' }} />
            </MotionStagger>
          )}
        </Loaded>

        <Tabs
          value={tab}
          onChange={setTab}
          label="Notifications admin sections"
          layoutGroup="notifications-admin"
          items={[
            { value: 'rules', label: 'Automation rules' },
            { value: 'templates', label: 'Templates' },
            { value: 'deliveries', label: 'Delivery logs' },
            { value: 'failures', label: 'Failures & escalations' },
            { value: 'providers', label: 'Providers' },
          ]}
        />

        <ViewCrossfade viewKey={tab}>
        {tab === 'rules' && (
          <Panel title="Event-condition-action rules" className="min-w-0">
            <Loaded query={rules}>
              {(items) => items.length === 0 ? (
                <Empty>No automation rules configured.</Empty>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Rule</TableHead>
                        <TableHead>Event</TableHead>
                        <TableHead>Channels</TableHead>
                        <TableHead>Quiet hours</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((r) => (
                        <TableRow key={r.id}>
                          <TableCell className="max-w-sm whitespace-normal">
                            <div className="font-medium">{r.name}</div>
                            {r.description && <div className="text-xs leading-snug text-muted-foreground break-words">{r.description}</div>}
                          </TableCell>
                          <TableCell className="text-sm">{formatEventLabel(r.eventType)}</TableCell>
                          <TableCell className="min-w-36 whitespace-normal">
                            <div className="flex flex-wrap gap-1">
                              {r.channels.map((ch) => (
                                <Chip key={ch} tone="bg-muted text-muted-foreground">{CHANNEL_LABELS[ch]}</Chip>
                              ))}
                            </div>
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground tabular-nums">{formatQuietWindow(r.quietHoursStart, r.quietHoursEnd)}</TableCell>
                          <TableCell>
                            <Chip tone={r.enabled ? 'bg-ok text-ok-foreground' : 'bg-muted text-muted-foreground'}>
                              {r.enabled ? 'Enabled' : 'Disabled'}
                            </Chip>
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={toggleRule.isPending}
                              onClick={() => toggleRule.mutate({ id: r.id, enable: !r.enabled })}
                            >
                              {r.enabled ? 'Disable' : 'Enable'}
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </Loaded>
          </Panel>
        )}

        {tab === 'templates' && (
          <Panel
            title="Message templates"
            className="min-w-0"
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Filter label="Channel" all="All channels" options={CHANNEL_FILTERS} value={templateChannel} onChange={setTemplateChannel} />
                <Filter label="Language" all="All languages" options={LANGUAGE_FILTERS} value={templateLanguage} onChange={setTemplateLanguage} />
                <Button size="sm" onClick={() => setCreateTplOpen(true)}>
                  <Plus aria-hidden className="size-4" />
                  New template
                </Button>
              </div>
            }
          >
            <Loaded query={templates}>
              {(items) => items.length === 0 ? (
                <Empty>No templates found for this filter.</Empty>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Template</TableHead>
                        <TableHead>Channel</TableHead>
                        <TableHead>Lang</TableHead>
                        <TableHead>Event</TableHead>
                        <TableHead>Approval</TableHead>
                        <TableHead>Active</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((t) => (
                        <TableRow key={t.id}>
                          <TableCell>
                            <div className="font-medium">{t.name}</div>
                            <div className="font-mono text-xs text-muted-foreground">{t.code}</div>
                          </TableCell>
                          <TableCell><Chip tone="bg-muted text-muted-foreground">{CHANNEL_LABELS[t.channel]}</Chip></TableCell>
                          <TableCell><Chip tone="bg-secondary text-secondary-foreground">{LANGUAGE_LABELS[t.language] ?? t.language.toUpperCase()}</Chip></TableCell>
                          <TableCell className="text-sm">{formatEventLabel(t.eventType)}</TableCell>
                          <TableCell><Chip tone={APPROVAL_STATUS_TONES[t.approvalStatus]}>{APPROVAL_STATUS_LABELS[t.approvalStatus]}</Chip></TableCell>
                          <TableCell>{t.isActive ? 'Yes' : 'No'}</TableCell>
                          <TableCell className="text-right">
                            <div className="flex flex-wrap justify-end gap-1.5">
                              <Button size="sm" variant="ghost" onClick={() => previewTemplate.mutate(t)}>
                                <Eye aria-hidden className="size-3.5" />
                                Preview
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setEditingTemplate(t)
                                  setTplDraft({
                                    name: t.name,
                                    subject: t.subject ?? '',
                                    bodyText: t.bodyText,
                                    whatsappTemplateName: t.whatsappTemplateName ?? '',
                                  })
                                }}
                              >
                                Edit
                              </Button>
                              {t.approvalStatus !== 'APPROVED' && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={toggleTemplate.isPending}
                                  onClick={() => toggleTemplate.mutate({ id: t.id, active: true, markApproved: true })}
                                >
                                  Mark approved
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={toggleTemplate.isPending}
                                onClick={() => toggleTemplate.mutate({ id: t.id, active: !t.isActive })}
                              >
                                {t.isActive ? 'Deactivate' : 'Activate'}
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </Loaded>
          </Panel>
        )}

        {tab === 'deliveries' && (
          <Panel
            title="Outbound delivery logs"
            className="min-w-0"
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Filter label="Channel" all="All channels" options={CHANNEL_FILTERS} value={channelFilter} onChange={(v) => { setChannelFilter(v); setDeliveryPage(1) }} />
                <Filter label="Status" all="All statuses" options={DELIVERY_STATUS_FILTERS} value={statusFilter} onChange={(v) => { setStatusFilter(v); setDeliveryPage(1) }} />
              </div>
            }
          >
            <Loaded query={deliveries}>
              {(page) => page.items.length === 0 ? (
                <Empty>No delivery attempts recorded yet.</Empty>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Patient</TableHead>
                          <TableHead>Appointment</TableHead>
                          <TableHead>Type</TableHead>
                          <TableHead>Channel</TableHead>
                          <TableHead>Lang</TableHead>
                          <TableHead>Scheduled</TableHead>
                          <TableHead>Sent</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Attempts</TableHead>
                          <TableHead>Failure reason</TableHead>
                          <TableHead className="text-right">Action</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {page.items.map((d) => (
                          <TableRow key={d.id}>
                            <TableCell className="text-sm">
                              <div className="font-medium">{d.patientName ?? '—'}</div>
                              {d.recipientMasked && <div className="font-mono text-xs text-muted-foreground tabular-nums">{d.recipientMasked}</div>}
                            </TableCell>
                            <TableCell className="font-mono text-xs">{d.appointmentNumber ?? '—'}</TableCell>
                            <TableCell className="text-sm">{formatEventLabel(d.eventType)}</TableCell>
                            <TableCell>{CHANNEL_LABELS[d.channel]}</TableCell>
                            <TableCell className="text-xs font-medium uppercase">{d.language ?? 'en'}</TableCell>
                            <TableCell className="whitespace-nowrap tabular-nums text-xs text-muted-foreground">{formatDateTime(d.scheduledFor, clinic.timezone)}</TableCell>
                            <TableCell className="whitespace-nowrap tabular-nums text-xs text-muted-foreground">{d.sentAt ? formatDateTime(d.sentAt, clinic.timezone) : d.acceptedAt ? formatDateTime(d.acceptedAt, clinic.timezone) : '—'}</TableCell>
                            <TableCell><Chip tone={DELIVERY_STATUS_TONES[d.status]}>{DELIVERY_STATUS_LABELS[d.status]}</Chip></TableCell>
                            <TableCell className="tabular-nums">{d.attemptCount}/{d.maxAttempts}</TableCell>
                            <TableCell className="max-w-xs break-words text-sm text-muted-foreground">{d.failureReason ?? '—'}</TableCell>
                            <TableCell className="text-right">
                              {(d.status === 'FAILED' || d.status === 'RETRYING' || d.status === 'EXHAUSTED') && (
                                <Button size="sm" variant="outline" disabled={retryDelivery.isPending} onClick={() => retryDelivery.mutate(d.id)}>
                                  <RefreshCw aria-hidden className="size-3.5" />
                                  Retry
                                </Button>
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  <Pager data={page} onPage={setDeliveryPage} />
                </>
              )}
            </Loaded>
          </Panel>
        )}

        {tab === 'failures' && (
          <div className="grid min-w-0 gap-5">
            <Panel
              title="Critical delivery escalations"
              className="min-w-0"
              action={
                <div className="flex flex-wrap items-center gap-2">
                  <Filter
                    label="Category"
                    all="All categories"
                    options={FAILURE_CATEGORY_FILTERS}
                    value={failureCategoryFilter}
                    onChange={(v) => { setFailureCategoryFilter(v); setFailurePage(1) }}
                  />
                </div>
              }
            >
              <Loaded query={escalations}>
                {(page) => page.items.length === 0 ? (
                  <Empty>No critical delivery escalations.</Empty>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Appointment</TableHead>
                          <TableHead>Event</TableHead>
                          <TableHead>Category</TableHead>
                          <TableHead>Attempts</TableHead>
                          <TableHead>Failure</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="text-right">Action</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {page.items.map((esc) => (
                          <TableRow key={esc.id}>
                            <TableCell className="font-mono text-xs">{esc.appointmentNumber ?? '—'}</TableCell>
                            <TableCell className="text-sm">{formatEventLabel(esc.eventType)}</TableCell>
                            <TableCell><Chip tone={esc.failureCategory === 'CONSENT' ? 'bg-muted text-muted-foreground' : 'bg-alert text-alert-foreground'}>{esc.failureCategory}</Chip></TableCell>
                            <TableCell className="tabular-nums">{esc.attempts}</TableCell>
                            <TableCell className="max-w-xs break-words text-sm text-muted-foreground">{esc.failureReason ?? esc.failureCode ?? '—'}</TableCell>
                            <TableCell><StatusBadge tone={esc.status === 'RESOLVED' ? 'good' : 'waiting'}>{esc.status}</StatusBadge></TableCell>
                            <TableCell className="text-right">
                              <div className="flex flex-wrap justify-end gap-1.5">
                                {(esc.deliveryStatus === 'FAILED' || esc.deliveryStatus === 'RETRYING' || esc.deliveryStatus === 'EXHAUSTED') && (
                                  <Button size="sm" variant="outline" disabled={retryDelivery.isPending} onClick={() => retryDelivery.mutate(esc.deliveryId)}>
                                    <RefreshCw aria-hidden className="size-3.5" />
                                    Retry
                                  </Button>
                                )}
                                {esc.status !== 'RESOLVED' && (
                                  <Button size="sm" variant="outline" disabled={resolveEscalation.isPending} onClick={() => resolveEscalation.mutate({ id: esc.id })}>
                                    Resolve
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </Loaded>
            </Panel>

            <Panel
              title="Failed, retrying, dead-letter & consent-blocked deliveries"
              className="min-w-0"
              action={
                <Filter label="Channel" all="All channels" options={CHANNEL_FILTERS} value={channelFilter} onChange={(v) => { setChannelFilter(v); setFailurePage(1) }} />
              }
            >
              <Loaded query={failures}>
                {(page) => page.items.length === 0 ? (
                  <Empty>No failed, exhausted, or consent-blocked deliveries found.</Empty>
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Patient</TableHead>
                            <TableHead>Appointment</TableHead>
                            <TableHead>Event</TableHead>
                            <TableHead>Category</TableHead>
                            <TableHead>Status</TableHead>
                            <TableHead>Attempts</TableHead>
                            <TableHead>Reason</TableHead>
                            <TableHead className="text-right">Action</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {page.items.map((d) => (
                            <TableRow key={d.id}>
                              <TableCell className="text-sm">
                                <div className="font-medium">{d.patientName ?? '—'}</div>
                                {d.recipientMasked && <div className="font-mono text-xs text-muted-foreground tabular-nums">{d.recipientMasked}</div>}
                              </TableCell>
                              <TableCell className="font-mono text-xs">{d.appointmentNumber ?? '—'}</TableCell>
                              <TableCell className="text-sm">{formatEventLabel(d.eventType)}</TableCell>
                              <TableCell><Chip tone={d.failureCategory === 'CONSENT' ? 'bg-muted text-muted-foreground' : 'bg-alert text-alert-foreground'}>{d.failureCategory ?? '—'}</Chip></TableCell>
                              <TableCell><Chip tone={DELIVERY_STATUS_TONES[d.status]}>{DELIVERY_STATUS_LABELS[d.status]}</Chip></TableCell>
                              <TableCell className="tabular-nums">{d.attemptCount}/{d.maxAttempts}</TableCell>
                              <TableCell className="max-w-xs break-words text-sm text-muted-foreground">{d.failureReason ?? d.failureCode ?? '—'}</TableCell>
                              <TableCell className="text-right">
                                {(d.status === 'FAILED' || d.status === 'RETRYING' || d.status === 'EXHAUSTED') && (
                                  <Button size="sm" variant="outline" disabled={retryDelivery.isPending} onClick={() => retryDelivery.mutate(d.id)}>
                                    <RefreshCw aria-hidden className="size-3.5" />
                                    Retry
                                  </Button>
                                )}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                    <Pager data={page} onPage={setFailurePage} />
                  </>
                )}
              </Loaded>
            </Panel>
          </div>
        )}

        {tab === 'providers' && (
          <Loaded query={providers}>
            {(data) => {
              const email = data.providers.find((p) => p.channel === 'EMAIL')
              const sms = data.providers.find((p) => p.channel === 'SMS')
              return (
                <div className="grid gap-4 md:grid-cols-3">
                  <Panel title="WhatsApp Provider" className="min-w-0">
                    <div className="p-5">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={data.whatsapp?.status === 'CONNECTED' ? 'good' : data.whatsapp?.status === 'ERROR' ? 'alert' : 'waiting'}>
                          {data.whatsappActiveProvider === 'openwa'
                            ? 'OpenWA (active)'
                            : data.whatsappActiveProvider === 'meta'
                              ? 'Meta Cloud API'
                              : 'Disabled'}
                        </StatusBadge>
                        <span className="text-xs font-medium text-muted-foreground">{data.whatsapp?.status ?? 'DISCONNECTED'}</span>
                      </div>
                      <p className="mt-2 text-sm text-muted-foreground">
                        {data.whatsappActiveProvider === 'openwa'
                          ? 'Self-hosted OpenWA gateway with QR pairing and HMAC-signed webhooks.'
                          : data.whatsappActiveProvider === 'meta'
                            ? 'Official Meta WhatsApp Business Cloud API.'
                            : 'No WhatsApp provider is currently active.'}
                      </p>
                      {data.whatsapp?.lastWebhookAt && (
                        <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                          Last webhook: {formatDateTime(data.whatsapp.lastWebhookAt, clinic.timezone)}
                        </p>
                      )}
                      {data.whatsapp?.lastError && (
                        <p className="mt-1 text-xs text-destructive">{data.whatsapp.lastError}</p>
                      )}
                      <p className="mt-2 text-xs text-muted-foreground">
                        Meta Cloud API: <span className="font-medium">Not configured / Coming later</span>
                      </p>
                      <Button asChild size="sm" variant="outline" className="mt-4">
                        <Link to={`/c/${clinicId}/integrations/whatsapp`}>Manage WhatsApp</Link>
                      </Button>
                    </div>
                  </Panel>

                  <Panel title="Transactional Email (SMTP)" className="min-w-0">
                    <div className="p-5">
                      <p className="text-sm text-muted-foreground">
                        Status: <span className="font-medium text-foreground">{email?.isEnabled ? 'Configured' : 'Using server default / off'}</span>
                      </p>
                      <p className="mt-1 text-sm text-muted-foreground break-all">Sender: {email?.senderAddress ?? '—'}</p>
                      <Button size="sm" variant="outline" className="mt-4" onClick={() => setProviderDialog('EMAIL')}>
                        Configure SMTP
                      </Button>
                    </div>
                  </Panel>

                  <Panel title="SMS Gateway (India DLT)" className="min-w-0">
                    <div className="p-5">
                      <p className="text-sm text-muted-foreground">
                        Status: <span className="font-medium text-foreground">{sms?.isEnabled ? sms.providerType : 'Not configured'}</span>
                      </p>
                      <p className="mt-1 text-sm text-muted-foreground">Sender ID: {sms?.senderAddress ?? '—'}</p>
                      <p className="mt-1 text-xs text-muted-foreground">DLT Entity ID: {sms?.dltEntityId ?? '—'}</p>
                      <Button size="sm" variant="outline" className="mt-4" onClick={() => setProviderDialog('SMS')}>
                        Configure SMS
                      </Button>
                    </div>
                  </Panel>
                </div>
              )
            }}
          </Loaded>
        )}
        </ViewCrossfade>
      </div>

      {/* Preview Dialog */}
      <Dialog open={previewData !== null} onOpenChange={(o) => { if (!o) setPreviewData(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{previewData?.name}</DialogTitle>
            <DialogDescription>
              Safe preview rendered with fictional sample values ({previewData ? CHANNEL_LABELS[previewData.channel] : ''}).
            </DialogDescription>
          </DialogHeader>
          {previewData && (
            <div className="grid gap-3 rounded-lg border bg-muted/40 p-4 text-sm">
              {previewData.subject && (
                <div><span className="font-semibold">Subject:</span> {previewData.subject}</div>
              )}
              <div className="whitespace-pre-wrap break-words">{previewData.text}</div>
            </div>
          )}
          <DialogFooter><Button onClick={() => setPreviewData(null)}>Close</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Template Dialog */}
      <Dialog open={editingTemplate !== null} onOpenChange={(o) => { if (!o) setEditingTemplate(null) }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit template</DialogTitle>
            <DialogDescription>Click a variable to insert. Allowed: {ALLOWED_VARIABLES.map((v) => `{{${v}}}`).join(', ')} (or camelCase).</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap gap-1.5">
            {CAMEL_TEMPLATE_VARIABLES.map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setTplDraft((prev) => ({ ...prev, bodyText: `${prev.bodyText}{{${v}}}` }))}
                className="rounded border bg-muted px-2 py-0.5 font-mono text-xs text-foreground transition-colors hover:bg-accent"
              >
                {`{{${v}}}`}
              </button>
            ))}
          </div>
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="tpl-edit-name">Name</Label>
              <Input id="tpl-edit-name" value={tplDraft.name} onChange={(e) => setTplDraft({ ...tplDraft, name: e.target.value })} />
            </div>
            {editingTemplate?.channel === 'EMAIL' && (
              <div className="grid gap-1.5">
                <Label htmlFor="tpl-edit-subject">Subject</Label>
                <Input id="tpl-edit-subject" value={tplDraft.subject} onChange={(e) => setTplDraft({ ...tplDraft, subject: e.target.value })} />
              </div>
            )}
            {editingTemplate?.channel === 'WHATSAPP' && (
              <div className="grid gap-1.5">
                <Label htmlFor="tpl-edit-wa">Meta template name</Label>
                <Input id="tpl-edit-wa" value={tplDraft.whatsappTemplateName} onChange={(e) => setTplDraft({ ...tplDraft, whatsappTemplateName: e.target.value })} />
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="tpl-edit-body">Body text</Label>
              <Textarea id="tpl-edit-body" rows={5} value={tplDraft.bodyText} onChange={(e) => setTplDraft({ ...tplDraft, bodyText: e.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingTemplate(null)}>Cancel</Button>
            <Button disabled={updateTemplate.isPending} onClick={() => updateTemplate.mutate()}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create Template Dialog */}
      <Dialog open={createTplOpen} onOpenChange={setCreateTplOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>New template</DialogTitle>
            <DialogDescription>Scripts and unknown variables are rejected automatically.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid grid-cols-3 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="tpl-new-channel">Channel</Label>
                <Select value={newTpl.channel} onValueChange={(v) => setNewTpl({ ...newTpl, channel: v as NotificationChannel })}>
                  <SelectTrigger id="tpl-new-channel"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="EMAIL">Email</SelectItem>
                    <SelectItem value="SMS">SMS</SelectItem>
                    <SelectItem value="WHATSAPP">WhatsApp</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="tpl-new-lang">Language</Label>
                <Select value={newTpl.language} onValueChange={(v) => setNewTpl({ ...newTpl, language: v as 'en' | 'hi' })}>
                  <SelectTrigger id="tpl-new-lang"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="en">English (en)</SelectItem>
                    <SelectItem value="hi">हिंदी (hi)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="tpl-new-code">Code</Label>
                <Input id="tpl-new-code" placeholder="custom_reminder" value={newTpl.code} onChange={(e) => setNewTpl({ ...newTpl, code: e.target.value })} />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="tpl-new-name">Name</Label>
              <Input id="tpl-new-name" value={newTpl.name} onChange={(e) => setNewTpl({ ...newTpl, name: e.target.value })} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="tpl-new-event">Event type</Label>
              <Input id="tpl-new-event" value={newTpl.eventType} onChange={(e) => setNewTpl({ ...newTpl, eventType: e.target.value })} />
            </div>
            {newTpl.channel === 'EMAIL' && (
              <div className="grid gap-1.5">
                <Label htmlFor="tpl-new-subject">Subject</Label>
                <Input id="tpl-new-subject" value={newTpl.subject} onChange={(e) => setNewTpl({ ...newTpl, subject: e.target.value })} />
              </div>
            )}
            {newTpl.channel === 'WHATSAPP' && (
              <div className="grid gap-1.5">
                <Label htmlFor="tpl-new-wa-name">Meta template name (optional)</Label>
                <Input id="tpl-new-wa-name" placeholder="appointment_confirmed" value={newTpl.whatsappTemplateName} onChange={(e) => setNewTpl({ ...newTpl, whatsappTemplateName: e.target.value })} />
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="tpl-new-body">Body text</Label>
              <Textarea id="tpl-new-body" rows={4} value={newTpl.bodyText} onChange={(e) => setNewTpl({ ...newTpl, bodyText: e.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateTplOpen(false)}>Cancel</Button>
            <Button disabled={createTemplate.isPending} onClick={() => createTemplate.mutate()}>Create</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Email Provider Dialog */}
      <Dialog open={providerDialog === 'EMAIL'} onOpenChange={(o) => { if (!o) setProviderDialog(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Configure SMTP email</DialogTitle>
            <DialogDescription>Passwords are encrypted at rest and never returned by the API.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="smtp-host">SMTP host</Label>
                <Input id="smtp-host" value={emailForm.smtpHost} onChange={(e) => setEmailForm({ ...emailForm, smtpHost: e.target.value })} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="smtp-port">Port</Label>
                <Input id="smtp-port" value={emailForm.smtpPort} onChange={(e) => setEmailForm({ ...emailForm, smtpPort: e.target.value })} />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="smtp-security">Security</Label>
              <Select value={emailForm.smtpSecurity} onValueChange={(v) => setEmailForm({ ...emailForm, smtpSecurity: v })}>
                <SelectTrigger id="smtp-security"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="starttls">STARTTLS (port 587)</SelectItem>
                  <SelectItem value="tls">TLS (port 465)</SelectItem>
                  <SelectItem value="none">None (test only)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="smtp-from">From email</Label>
              <Input id="smtp-from" type="email" value={emailForm.fromEmail} onChange={(e) => setEmailForm({ ...emailForm, fromEmail: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="smtp-user">Username (optional)</Label>
                <Input id="smtp-user" value={emailForm.smtpUser} onChange={(e) => setEmailForm({ ...emailForm, smtpUser: e.target.value })} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="smtp-pass">Password (write-only)</Label>
                <Input id="smtp-pass" type="password" value={emailForm.smtpPassword} onChange={(e) => setEmailForm({ ...emailForm, smtpPassword: e.target.value })} />
              </div>
            </div>
            <label className="flex cursor-pointer items-center gap-2.5 text-sm text-muted-foreground">
              <Checkbox checked={emailForm.rotateWebhookSecret} onCheckedChange={(v) => setEmailForm({ ...emailForm, rotateWebhookSecret: v === true })} />
              <span>Rotate webhook signing secret</span>
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setProviderDialog(null)}>Cancel</Button>
            <Button disabled={saveEmailProvider.isPending} onClick={() => saveEmailProvider.mutate()}>Save SMTP</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* SMS Provider Dialog */}
      <Dialog open={providerDialog === 'SMS'} onOpenChange={(o) => { if (!o) setProviderDialog(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Configure SMS gateway</DialogTitle>
            <DialogDescription>API keys are encrypted at rest. Indian routes require DLT registration with your provider.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="sms-url">HTTPS gateway endpoint</Label>
              <Input id="sms-url" placeholder="https://api.provider.example/sms" value={smsForm.apiUrl} onChange={(e) => setSmsForm({ ...smsForm, apiUrl: e.target.value })} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="sms-key">API key (write-only)</Label>
              <Input id="sms-key" type="password" value={smsForm.apiKey} onChange={(e) => setSmsForm({ ...smsForm, apiKey: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="sms-sender">Sender ID</Label>
                <Input id="sms-sender" value={smsForm.senderAddress} onChange={(e) => setSmsForm({ ...smsForm, senderAddress: e.target.value })} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="sms-dlt">DLT Entity ID</Label>
                <Input id="sms-dlt" value={smsForm.dltEntityId} onChange={(e) => setSmsForm({ ...smsForm, dltEntityId: e.target.value })} />
              </div>
            </div>
            <label className="flex cursor-pointer items-center gap-2.5 text-sm text-muted-foreground">
              <Checkbox checked={smsForm.rotateWebhookSecret} onCheckedChange={(v) => setSmsForm({ ...smsForm, rotateWebhookSecret: v === true })} />
              <span>Rotate webhook signing secret</span>
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setProviderDialog(null)}>Cancel</Button>
            <Button disabled={saveSmsProvider.isPending} onClick={() => saveSmsProvider.mutate()}>Save SMS</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* One-time Webhook Secret */}
      <Dialog open={issuedSecret !== null} onOpenChange={(o) => { if (!o) setIssuedSecret(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{issuedSecret?.channel} webhook signing secret</DialogTitle>
            <DialogDescription>Copy this secret now. It will not be shown again.</DialogDescription>
          </DialogHeader>
          <code className="block rounded-md border bg-muted p-3 font-mono text-xs break-all">{issuedSecret?.secret}</code>
          <DialogFooter><Button onClick={() => setIssuedSecret(null)}>Done</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

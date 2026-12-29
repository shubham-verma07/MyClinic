import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCheck, Settings2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Chip, Empty, Filter, Loaded, PageHeader, Pager, Panel } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api, query } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import {
  formatEventLabel,
  SEVERITY_TONES,
  type InAppNotification,
  type NotificationPreferenceItem,
} from '@/lib/notifications'
import { useClinic } from '@/lib/session'
import type { Page } from '@/lib/types'
import { cn } from '@/lib/utils'

const SEVERITY_OPTIONS = {
  INFO: 'Info',
  WARNING: 'Warning',
  ALERT: 'Alert',
}

function NotificationCenterContent({ clinicId, timezone }: { clinicId?: string; timezone: string }) {
  const queryClient = useQueryClient()
  const [page, setPage] = useState(1)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [severity, setSeverity] = useState('')
  const [prefsOpen, setPrefsOpen] = useState(false)
  const scopeKey = clinicId ? ['clinic', clinicId, 'notifications'] : ['platform', 'notifications']

  const list = useQuery({
    queryKey: [...scopeKey, 'list', page, unreadOnly, severity],
    placeholderData: keepPreviousData,
    queryFn: () =>
      api<Page<InAppNotification>>(
        `/notifications${query({ page, pageSize: 20, unreadOnly: unreadOnly ? 'true' : undefined, severity: severity || undefined })}`,
        clinicId ? { clinicId } : undefined,
      ),
  })

  const prefs = useQuery({
    queryKey: [...scopeKey, 'preferences'],
    enabled: Boolean(clinicId) && prefsOpen,
    queryFn: () => api<NotificationPreferenceItem>('/notification-preferences', { clinicId }),
  })

  const [draft, setDraft] = useState<{
    inAppEnabled: boolean
    emailEnabled: boolean
    whatsappEnabled: boolean
    smsEnabled: boolean
    quietHoursStart: string
    quietHoursEnd: string
  } | null>(null)

  const openPrefs = () => {
    setDraft(null)
    setPrefsOpen(true)
  }

  const refresh = () => queryClient.invalidateQueries({ queryKey: scopeKey })

  const markRead = useMutation({
    mutationFn: (id: string) => api(`/notifications/${id}/read`, { method: 'POST', clinicId }),
    onSuccess: () => { void refresh() },
    onError: (err: Error) => toast.error(err.message),
  })

  const markAllRead = useMutation({
    mutationFn: () => api('/notifications/read-all', { method: 'POST', clinicId }),
    onSuccess: () => {
      toast.success('All notifications marked as read.')
      void refresh()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const savePrefs = useMutation({
    mutationFn: (body: {
      inAppEnabled: boolean
      emailEnabled: boolean
      whatsappEnabled: boolean
      smsEnabled: boolean
      quietHoursStart: string | null
      quietHoursEnd: string | null
    }) => api('/notification-preferences', { method: 'PUT', clinicId, body }),
    onSuccess: () => {
      setPrefsOpen(false)
      toast.success('Notification preferences saved.')
      void refresh()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const currentPrefs = draft ?? (prefs.data
    ? {
        inAppEnabled: prefs.data.inAppEnabled,
        emailEnabled: prefs.data.emailEnabled,
        whatsappEnabled: prefs.data.whatsappEnabled,
        smsEnabled: prefs.data.smsEnabled,
        quietHoursStart: prefs.data.quietHoursStart ?? '',
        quietHoursEnd: prefs.data.quietHoursEnd ?? '',
      }
    : null)

  return (
    <>
      <PageHeader title="Notifications" note={clinicId ? 'Your clinic alerts, appointment updates, and calendar notices' : 'Platform alerts for Super Admin'}>
        {clinicId && (
          <Button variant="outline" onClick={openPrefs}>
            <Settings2 aria-hidden className="size-4" />
            Preferences
          </Button>
        )}
        <Button variant="outline" disabled={markAllRead.isPending} onClick={() => markAllRead.mutate()}>
          <CheckCheck aria-hidden className="size-4" />
          Mark all read
        </Button>
      </PageHeader>

      <Panel
        title="Inbox"
        className="min-w-0"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={unreadOnly ? 'default' : 'outline'}
              onClick={() => { setUnreadOnly(!unreadOnly); setPage(1) }}
            >
              Unread only
            </Button>
            <Filter
              label="Severity"
              all="All severities"
              options={SEVERITY_OPTIONS}
              value={severity}
              onChange={(v) => { setSeverity(v); setPage(1) }}
            />
          </div>
        }
      >
        <Loaded query={list}>
          {(data) => data.items.length === 0 ? (
            <Empty>{unreadOnly ? 'No unread notifications.' : 'No notifications yet.'}</Empty>
          ) : (
            <>
              <ul className="divide-y divide-border">
                {data.items.map((n) => (
                  <li key={n.id} className={cn('flex flex-col gap-2 px-5 py-4 transition-colors hover:bg-accent/35 sm:flex-row sm:items-start sm:justify-between', !n.isRead && 'bg-ok/25 font-medium')}>
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {!n.isRead && (
                          <>
                            <span aria-hidden className="size-2 shrink-0 rounded-full bg-highlight" />
                            <span className="sr-only">Unread:</span>
                          </>
                        )}
                        <span className="text-base font-semibold text-foreground">{n.title}</span>
                        <Chip tone={SEVERITY_TONES[n.severity]}>{n.severity}</Chip>
                        <span className="text-xs text-muted-foreground">{formatEventLabel(n.eventType)}</span>
                      </div>
                      <p className="text-sm font-normal text-muted-foreground break-words">{n.body}</p>
                      <p className="text-xs font-normal text-muted-foreground tabular-nums">{formatDateTime(n.createdAt, timezone)}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {n.linkPath && (
                        <Button asChild size="sm" variant="outline">
                          <Link to={n.linkPath}>Open</Link>
                        </Button>
                      )}
                      {!n.isRead && (
                        <Button size="sm" variant="ghost" disabled={markRead.isPending} onClick={() => markRead.mutate(n.id)}>
                          Mark read
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              <Pager data={data} onPage={setPage} />
            </>
          )}
        </Loaded>
      </Panel>

      {clinicId && (
        <Dialog open={prefsOpen} onOpenChange={setPrefsOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Notification preferences</DialogTitle>
              <DialogDescription>Control which channels notify you and your optional quiet hours.</DialogDescription>
            </DialogHeader>
            <Loaded query={prefs}>
              {() => currentPrefs && (
                <div className="grid gap-4">
                  {([
                    ['inAppEnabled', 'In-app notifications'],
                    ['emailEnabled', 'Email notifications'],
                    ['whatsappEnabled', 'WhatsApp notifications'],
                    ['smsEnabled', 'SMS notifications'],
                  ] as const).map(([key, label]) => (
                    <label key={key} className="flex cursor-pointer items-center gap-3 text-sm">
                      <Checkbox
                        checked={currentPrefs[key]}
                        onCheckedChange={(v) => setDraft({ ...currentPrefs, [key]: v === true })}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="grid gap-1.5">
                      <Label htmlFor="pref-quiet-start">Quiet hours start (HH:mm)</Label>
                      <Input
                        id="pref-quiet-start"
                        placeholder="21:00"
                        value={currentPrefs.quietHoursStart}
                        onChange={(e) => setDraft({ ...currentPrefs, quietHoursStart: e.target.value })}
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="pref-quiet-end">Quiet hours end (HH:mm)</Label>
                      <Input
                        id="pref-quiet-end"
                        placeholder="08:00"
                        value={currentPrefs.quietHoursEnd}
                        onChange={(e) => setDraft({ ...currentPrefs, quietHoursEnd: e.target.value })}
                      />
                    </div>
                  </div>
                </div>
              )}
            </Loaded>
            <DialogFooter>
              <Button variant="outline" onClick={() => setPrefsOpen(false)}>Cancel</Button>
              <Button
                disabled={!currentPrefs || savePrefs.isPending}
                onClick={() => currentPrefs && savePrefs.mutate({
                  inAppEnabled: currentPrefs.inAppEnabled,
                  emailEnabled: currentPrefs.emailEnabled,
                  whatsappEnabled: currentPrefs.whatsappEnabled,
                  smsEnabled: currentPrefs.smsEnabled,
                  quietHoursStart: currentPrefs.quietHoursStart.trim() || null,
                  quietHoursEnd: currentPrefs.quietHoursEnd.trim() || null,
                })}
              >
                Save preferences
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}

export function ClinicNotificationsPage() {
  const clinic = useClinic()
  return <NotificationCenterContent clinicId={clinic.id} timezone={clinic.timezone} />
}

export function PlatformNotificationsPage() {
  return <NotificationCenterContent timezone="Asia/Kolkata" />
}

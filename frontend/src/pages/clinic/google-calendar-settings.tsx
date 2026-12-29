import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Calendar, CheckCircle2, Clock, Link2, RefreshCw, ShieldCheck, Unlink } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { Chip, ConfirmButton, Empty, Loaded, PageHeader, Panel } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { api, query } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import {
  CANCEL_POLICY_LABELS,
  CONFLICT_STATUS_LABELS,
  CONFLICT_STATUS_TONES,
  GOOGLE_STATUS_LABELS,
  GOOGLE_STATUS_TONES,
  isConnectedState,
  needsReconnectState,
  OAUTH_ERROR_MESSAGES,
  PRIVACY_MODE_LABELS,
  UNAVAILABLE_POLICY_LABELS,
} from '@/lib/google-calendar'
import { useClinic } from '@/lib/session'
import type {
  CalendarCancelPolicy,
  CalendarConflictItem,
  CalendarEventPrivacy,
  CalendarUnavailablePolicy,
  Doctor,
  GoogleCalendarOption,
  GoogleIntegrationStatus,
  GoogleSyncStatus,
  Page,
} from '@/lib/types'
import { cn } from '@/lib/utils'

function StatusIcon({ status }: { status: GoogleIntegrationStatus['status'] }) {
  if (status === 'CONNECTED') return <CheckCircle2 aria-hidden className="size-4 shrink-0" />
  if (status === 'SYNCING' || status === 'CONNECTING' || status === 'PENDING') {
    return <RefreshCw aria-hidden className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
  }
  if (status === 'ERROR' || status === 'AUTH_EXPIRED' || status === 'PERMISSION_REVOKED') {
    return <AlertTriangle aria-hidden className="size-4 shrink-0" />
  }
  return <Unlink aria-hidden className="size-4 shrink-0" />
}

export function GoogleCalendarSettingsPage() {
  const clinic = useClinic()
  const clinicId = clinic.id
  const [params, setParams] = useSearchParams()
  const queryClient = useQueryClient()
  const [calendarPickerOpen, setCalendarPickerOpen] = useState(false)
  const [selectedCalId, setSelectedCalId] = useState('')
  const [resolveTarget, setResolveTarget] = useState<{ conflict: CalendarConflictItem; mode: 'resolve' | 'dismiss' } | null>(null)
  const [resolutionNote, setResolutionNote] = useState('')

  // Handle OAuth callback query parameter once and strip it from the URL.
  useEffect(() => {
    const result = params.get('google')
    if (!result) return
    if (result === 'connected') {
      toast.success('Google Calendar connected. Initial sync has been queued.')
    } else if (result === 'error') {
      const reason = params.get('reason') ?? ''
      toast.error(OAUTH_ERROR_MESSAGES[reason] ?? 'Could not connect Google Calendar. Please try again.')
    }
    const next = new URLSearchParams(params)
    next.delete('google')
    next.delete('reason')
    setParams(next, { replace: true })
    void queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'google-calendar'] })
  }, [params, setParams, queryClient, clinicId])

  const meDoctor = useQuery({
    queryKey: ['clinic', clinicId, 'doctors', 'me'],
    queryFn: () => api<Doctor>('/doctors/me', { clinicId }),
    retry: false,
  })
  const doctorId = meDoctor.data?.id ?? ''

  const statusQuery = useQuery({
    queryKey: ['clinic', clinicId, 'google-calendar', 'status', doctorId],
    enabled: Boolean(doctorId),
    queryFn: () => api<GoogleIntegrationStatus>(`/doctors/${doctorId}/google/status`, { clinicId }),
  })

  const syncStatusQuery = useQuery({
    queryKey: ['clinic', clinicId, 'google-calendar', 'sync-status', doctorId],
    enabled: Boolean(doctorId),
    queryFn: () => api<GoogleSyncStatus>(`/doctors/${doctorId}/google/sync-status`, { clinicId }),
  })

  const conflictsQuery = useQuery({
    queryKey: ['clinic', clinicId, 'google-calendar', 'conflicts', doctorId],
    enabled: Boolean(doctorId),
    queryFn: () => api<Page<CalendarConflictItem>>(`/calendar/conflicts${query({ doctorId, status: 'OPEN', pageSize: 20 })}`, { clinicId }),
  })

  const calendarsQuery = useQuery({
    queryKey: ['clinic', clinicId, 'google-calendar', 'calendars', doctorId],
    enabled: Boolean(doctorId) && calendarPickerOpen,
    queryFn: () => api<{ selectedCalendarId: string; items: GoogleCalendarOption[] }>(`/doctors/${doctorId}/google/calendars`, { clinicId }),
  })

  const refreshAll = async () => {
    await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'google-calendar'] })
    await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'calendar'] })
  }

  const connectMutation = useMutation({
    mutationFn: () => api<{ authorizationUrl: string }>(`/doctors/${doctorId}/google/connect`, { clinicId }),
    onSuccess: ({ authorizationUrl }) => {
      window.location.assign(authorizationUrl)
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const syncMutation = useMutation({
    mutationFn: (full: boolean) => api<{ jobId: string }>(`/doctors/${doctorId}/google/sync${query({ full: full ? 'true' : undefined })}`, { method: 'POST', clinicId }),
    onSuccess: () => {
      toast.success('Calendar synchronization queued.')
      void refreshAll()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const selectCalMutation = useMutation({
    mutationFn: (calendarId: string) => api(`/doctors/${doctorId}/google/calendar`, {
      method: 'PUT',
      clinicId,
      body: { calendarId },
    }),
    onSuccess: () => {
      setCalendarPickerOpen(false)
      toast.success('Selected calendar updated. Full synchronization queued.')
      void refreshAll()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const settingsMutation = useMutation({
    mutationFn: (patch: Partial<Pick<GoogleIntegrationStatus, 'autoSyncEnabled' | 'eventPrivacyMode' | 'cancelPolicy' | 'unavailablePolicy'>>) =>
      api(`/doctors/${doctorId}/google/settings`, { method: 'PATCH', clinicId, body: patch }),
    onSuccess: () => {
      toast.success('Calendar sync settings saved.')
      void refreshAll()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const disconnectAction = async () => {
    await api(`/doctors/${doctorId}/google`, { method: 'DELETE', clinicId })
    await refreshAll()
  }

  const conflictAction = useMutation({
    mutationFn: ({ id, mode, note }: { id: string; mode: 'resolve' | 'dismiss'; note: string }) =>
      api(`/calendar/conflicts/${id}/${mode}`, { method: 'POST', clinicId, body: { note: note.trim() || null } }),
    onSuccess: (_, vars) => {
      setResolveTarget(null)
      setResolutionNote('')
      toast.success(vars.mode === 'resolve' ? 'Conflict marked resolved.' : 'Conflict dismissed.')
      void refreshAll()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  if (meDoctor.isError) {
    return (
      <>
        <PageHeader title="Calendar Integration" note="Google Calendar sync settings">
          {clinic.can('doctor:manage') && (
            <Button asChild><Link to={`/c/${clinicId}/integrations/google-calendar`}>Clinic Google Calendar dashboard</Link></Button>
          )}
        </PageHeader>
        <Panel title="Doctor profile required">
          <Empty>
            Connect your personal Google Calendar from a doctor account.
            {clinic.can('doctor:manage') && ' As a Clinic Admin, use the Clinic Google Calendar dashboard to monitor doctor connections without accessing private calendar contents.'}
          </Empty>
        </Panel>
      </>
    )
  }

  return (
    <>
      <PageHeader title="Calendar Integration" note="Connect your personal Google Calendar for two-way availability sync">
        <Button asChild variant="outline"><Link to={`/c/${clinicId}/calendar`}>Open calendar</Link></Button>
        {clinic.can('doctor:manage') && (
          <Button asChild variant="outline"><Link to={`/c/${clinicId}/integrations/google-calendar`}>Clinic dashboard</Link></Button>
        )}
      </PageHeader>

      <Loaded query={meDoctor}>
        {() => (
          <Loaded query={statusQuery}>
            {(status) => {
              const displayStatus = connectMutation.isPending ? 'CONNECTING' : status.status
              const connected = isConnectedState(status.status)
              const reconnectNeeded = needsReconnectState(status.status)
              return (
                <div className="grid min-w-0 max-w-4xl gap-6">
                  {!status.configured && (
                    <div role="status" className="flex items-start gap-3 rounded-xl border border-pending-foreground/25 bg-pending px-4 py-3 text-sm text-pending-foreground">
                      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
                      <p>
                        <strong>Google OAuth is not configured on this server.</strong> Ask your administrator to enable Google Calendar credentials before connecting accounts.
                      </p>
                    </div>
                  )}

                  <Panel
                    title="Google account connection"
                    action={(
                      <div className="flex flex-wrap gap-2">
                        {connected && (
                          <>
                            <Button
                              variant="outline"
                              disabled={syncMutation.isPending}
                              onClick={() => syncMutation.mutate(false)}
                            >
                              <RefreshCw aria-hidden className={cn('size-4', syncMutation.isPending && 'animate-spin motion-reduce:animate-none')} />
                              Sync Now
                            </Button>
                            <Button
                              variant="outline"
                              onClick={() => {
                                setSelectedCalId(status.calendarId ?? '')
                                setCalendarPickerOpen(true)
                              }}
                            >
                              <Calendar aria-hidden className="size-4" />
                              Change Calendar
                            </Button>
                            <ConfirmButton
                              destructive
                              label="Disconnect Account"
                              confirm="Disconnect"
                              done="Google account disconnected"
                              title="Disconnect your Google Calendar?"
                              description="DocDin will revoke stored access tokens, stop watch notifications, and remove synced external busy blocks. Existing appointments and sync logs stay intact."
                              action={disconnectAction}
                            />
                          </>
                        )}
                        {(!connected || reconnectNeeded) && (
                          <Button
                            disabled={!status.configured || connectMutation.isPending}
                            onClick={() => connectMutation.mutate()}
                          >
                            <Link2 aria-hidden className="size-4" />
                            {reconnectNeeded ? 'Reconnect Google Account' : 'Connect Google Account'}
                          </Button>
                        )}
                      </div>
                    )}
                  >
                    <div className="grid gap-5 p-5">
                      <div className="flex flex-wrap items-center gap-3">
                        <Chip tone={GOOGLE_STATUS_TONES[displayStatus]}>
                          <span className="inline-flex items-center gap-1.5">
                            <StatusIcon status={displayStatus} />
                            <span>{GOOGLE_STATUS_LABELS[displayStatus]}</span>
                          </span>
                        </Chip>
                        {status.isStale && connected && (
                          <Chip tone="bg-pending text-pending-foreground">Sync stale</Chip>
                        )}
                        {!status.webhookEnabled && connected && (
                          <span className="text-sm text-muted-foreground">Scheduled reconciliation active</span>
                        )}
                      </div>

                      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        <div>
                          <dt className="text-sm text-muted-foreground">Connected Google email</dt>
                          <dd className="font-medium break-all">{status.googleEmail ?? '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-sm text-muted-foreground">Selected calendar</dt>
                          <dd className="font-medium break-words">{status.calendarName ?? (connected ? status.calendarId : '—')}</dd>
                        </div>
                        <div>
                          <dt className="text-sm text-muted-foreground">Automatic sync</dt>
                          <dd className="font-medium">{connected ? (status.autoSyncEnabled ? 'Enabled' : 'Paused') : 'Off'}</dd>
                        </div>
                        <div>
                          <dt className="text-sm text-muted-foreground">Last successful sync</dt>
                          <dd className="font-medium tabular-nums">
                            {status.lastSyncAt ? formatDateTime(status.lastSyncAt, clinic.timezone) : 'Never'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-sm text-muted-foreground">Last synchronization error</dt>
                          <dd className={cn('text-sm break-words', status.lastSyncError ? 'font-medium text-destructive' : 'text-muted-foreground')}>
                            {status.lastSyncError ?? 'None'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-sm text-muted-foreground">Open conflicts</dt>
                          <dd className={cn('font-semibold tabular-nums', status.openConflicts > 0 && 'text-destructive')}>
                            {status.openConflicts}
                          </dd>
                        </div>
                      </dl>

                      {connected && (
                        <div className="grid gap-4 border-t pt-4 sm:grid-cols-2">
                          <div className="flex items-start gap-2.5 sm:col-span-2">
                            <Checkbox
                              id="gcal-autosync"
                              checked={status.autoSyncEnabled}
                              disabled={settingsMutation.isPending}
                              onCheckedChange={(checked) => settingsMutation.mutate({ autoSyncEnabled: checked === true })}
                            />
                            <Label htmlFor="gcal-autosync" className="grid cursor-pointer gap-0.5 font-normal">
                              <span className="font-medium">Automatic two-way synchronization</span>
                              <span className="text-sm text-muted-foreground">
                                Confirmed appointments push to Google Calendar and external busy events block future booking slots.
                              </span>
                            </Label>
                          </div>

                          <div className="grid gap-1.5">
                            <Label htmlFor="gcal-privacy">Event detail privacy</Label>
                            <Select
                              value={status.eventPrivacyMode}
                              onValueChange={(value) => settingsMutation.mutate({ eventPrivacyMode: value as CalendarEventPrivacy })}
                            >
                              <SelectTrigger id="gcal-privacy"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                {Object.entries(PRIVACY_MODE_LABELS).map(([k, label]) => (
                                  <SelectItem key={k} value={k}>{label}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>

                          <div className="grid gap-1.5">
                            <Label htmlFor="gcal-cancel">When appointment is cancelled</Label>
                            <Select
                              value={status.cancelPolicy}
                              onValueChange={(value) => settingsMutation.mutate({ cancelPolicy: value as CalendarCancelPolicy })}
                            >
                              <SelectTrigger id="gcal-cancel"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                {Object.entries(CANCEL_POLICY_LABELS).map(([k, label]) => (
                                  <SelectItem key={k} value={k}>{label}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>

                          <div className="grid gap-1.5 sm:col-span-2">
                            <Label htmlFor="gcal-unavailable">If Google Calendar sync is stale or unavailable</Label>
                            <Select
                              value={status.unavailablePolicy}
                              onValueChange={(value) => settingsMutation.mutate({ unavailablePolicy: value as CalendarUnavailablePolicy })}
                            >
                              <SelectTrigger id="gcal-unavailable"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                {Object.entries(UNAVAILABLE_POLICY_LABELS).map(([k, label]) => (
                                  <SelectItem key={k} value={k}>{label}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                      )}

                      <p className="flex items-start gap-2 text-xs text-muted-foreground">
                        <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
                        OAuth refresh tokens are encrypted at rest with your clinic&apos;s envelope key and are never exposed to the browser or clinic administrators.
                      </p>
                    </div>
                  </Panel>

                  <Panel title="Open calendar conflicts">
                    <p className="border-b bg-muted px-5 py-2.5 text-sm text-muted-foreground">
                      External events overlapping confirmed appointments never cancel bookings automatically.
                    </p>
                    <Loaded query={conflictsQuery}>
                      {(data) => data.items.length === 0 ? (
                        <Empty>No open Google Calendar conflicts.</Empty>
                      ) : (
                        <ul className="divide-y">
                          {data.items.map((c) => (
                            <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                              <div className="min-w-0 grow">
                                <div className="flex flex-wrap items-center gap-2">
                                  <Chip tone={CONFLICT_STATUS_TONES[c.status]}>{CONFLICT_STATUS_LABELS[c.status]}</Chip>
                                  <Link to={`/c/${clinicId}/appointments/${c.appointment.id}`} className="font-mono text-sm font-semibold text-primary underline-offset-4 hover:underline">
                                    {c.appointment.appointmentNumber}
                                  </Link>
                                  <span className="text-sm text-muted-foreground">{c.appointment.branch.name}</span>
                                </div>
                                <p className="mt-1 flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
                                  <span className="inline-flex items-center gap-1 tabular-nums">
                                    <Clock aria-hidden className="size-3.5" />
                                    Appointment: {formatDateTime(c.appointmentStartsAt, clinic.timezone)}
                                  </span>
                                  {c.externalStartsAt && c.externalEndsAt && (
                                    <span className="tabular-nums">
                                      External busy: {formatDateTime(c.externalStartsAt, clinic.timezone)} – {formatDateTime(c.externalEndsAt, clinic.timezone)}
                                    </span>
                                  )}
                                </p>
                              </div>
                              {c.canResolve && (
                                <div className="flex gap-2">
                                  <Button size="sm" variant="outline" onClick={() => { setResolveTarget({ conflict: c, mode: 'dismiss' }); setResolutionNote('') }}>Dismiss</Button>
                                  <Button size="sm" onClick={() => { setResolveTarget({ conflict: c, mode: 'resolve' }); setResolutionNote('') }}>Resolve</Button>
                                </div>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </Loaded>
                  </Panel>

                  <Panel
                    title="Recent sync activity"
                    action={connected && (
                      <Button variant="ghost" size="sm" disabled={syncMutation.isPending} onClick={() => syncMutation.mutate(true)}>
                        Full resync
                      </Button>
                    )}
                  >
                    <Loaded query={syncStatusQuery}>
                      {(sync) => sync.recentLogs.length === 0 ? (
                        <Empty>No synchronization activity yet.</Empty>
                      ) : (
                        <ul className="divide-y">
                          {sync.recentLogs.map((log) => (
                            <li key={log.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                              <div className="min-w-0">
                                <span className="font-medium">{log.action}</span>
                                <span className="ml-2 text-muted-foreground">({log.direction})</span>
                                {log.itemsProcessed > 0 && <span className="ml-2 text-muted-foreground tabular-nums">{log.itemsProcessed} items</span>}
                                {log.errorMessage && <p className="text-destructive break-words">{log.errorMessage}</p>}
                              </div>
                              <div className="flex items-center gap-2">
                                <Chip tone={log.status === 'SUCCESS' ? 'bg-ok text-ok-foreground' : log.status === 'CONFLICT' ? 'bg-pending text-pending-foreground' : 'bg-alert text-alert-foreground'}>
                                  {log.status}
                                </Chip>
                                <time dateTime={log.createdAt} className="text-xs text-muted-foreground tabular-nums">
                                  {formatDateTime(log.createdAt, clinic.timezone)}
                                </time>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </Loaded>
                  </Panel>
                </div>
              )
            }}
          </Loaded>
        )}
      </Loaded>

      <Dialog open={calendarPickerOpen} onOpenChange={setCalendarPickerOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Select Google Calendar</DialogTitle>
            <DialogDescription>Choose which authorized calendar DocDin should synchronize with your schedule.</DialogDescription>
          </DialogHeader>
          <Loaded query={calendarsQuery}>
            {(data) => (
              <div className="grid gap-3">
                {data.items.map((cal) => (
                  <label key={cal.id} className={cn('flex cursor-pointer items-center justify-between gap-3 rounded-lg border p-3 hover:bg-muted', selectedCalId === cal.id && 'border-primary bg-accent')}>
                    <span className="flex items-center gap-3 min-w-0">
                      <input
                        type="radio"
                        name="gcal-choice"
                        checked={selectedCalId === cal.id}
                        onChange={() => setSelectedCalId(cal.id)}
                        className="accent-primary"
                      />
                      <span className="min-w-0">
                        <span className="block font-medium break-words">{cal.summary}</span>
                        <span className="block text-xs text-muted-foreground">{cal.timeZone ?? 'Default timezone'} · {cal.accessRole}</span>
                      </span>
                    </span>
                    {cal.primary && <Chip tone="bg-ok text-ok-foreground">Primary</Chip>}
                  </label>
                ))}
              </div>
            )}
          </Loaded>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCalendarPickerOpen(false)}>Cancel</Button>
            <Button disabled={!selectedCalId || selectCalMutation.isPending} onClick={() => selectCalMutation.mutate(selectedCalId)}>
              Save calendar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={resolveTarget !== null} onOpenChange={(open) => { if (!open) setResolveTarget(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{resolveTarget?.mode === 'dismiss' ? 'Dismiss conflict' : 'Resolve conflict'}</DialogTitle>
            <DialogDescription>
              {resolveTarget?.conflict.appointment.appointmentNumber} — add an optional note for your audit log. This does not cancel the appointment.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="conflict-note">Resolution note</Label>
            <Textarea id="conflict-note" value={resolutionNote} onChange={(e) => setResolutionNote(e.target.value)} maxLength={500} placeholder="e.g., Rescheduled personal event or confirmed coverage" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResolveTarget(null)}>Cancel</Button>
            <Button
              disabled={conflictAction.isPending}
              onClick={() => resolveTarget && conflictAction.mutate({ id: resolveTarget.conflict.id, mode: resolveTarget.mode, note: resolutionNote })}
            >
              {resolveTarget?.mode === 'dismiss' ? 'Dismiss conflict' : 'Mark resolved'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

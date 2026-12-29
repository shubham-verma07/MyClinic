import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Chip, Empty, Filter, Loaded, PageHeader, Pager, Panel } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { api, query } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import {
  CONFLICT_STATUS_LABELS,
  CONFLICT_STATUS_TONES,
  GOOGLE_STATUS_LABELS,
  GOOGLE_STATUS_TONES,
  isConnectedState,
  JOB_STATUS_LABELS,
  JOB_STATUS_TONES,
  matchesSyncFilter,
} from '@/lib/google-calendar'
import { useClinic } from '@/lib/session'
import type {
  CalendarConflictItem,
  GoogleAdminOverview,
  GoogleSyncJobItem,
  GoogleSyncLogItem,
  Page,
} from '@/lib/types'
import { cn } from '@/lib/utils'

const SYNC_FILTER_OPTIONS = {
  CONNECTED: 'Connected',
  ISSUE: 'Stale / Error / Auth issue',
  DISCONNECTED: 'Not connected',
}

type AdminTab = 'doctors' | 'conflicts' | 'jobs' | 'logs'

export function GoogleCalendarAdminPage() {
  const clinic = useClinic()
  const clinicId = clinic.id
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<AdminTab>('doctors')
  const [syncFilter, setSyncFilter] = useState('')
  const [logsPage, setLogsPage] = useState(1)
  const [jobsPage, setJobsPage] = useState(1)
  const [conflictsPage, setConflictsPage] = useState(1)
  const [resolveTarget, setResolveTarget] = useState<{ conflict: CalendarConflictItem; mode: 'resolve' | 'dismiss' } | null>(null)
  const [note, setNote] = useState('')

  const overview = useQuery({
    queryKey: ['clinic', clinicId, 'google-calendar', 'admin', 'overview'],
    queryFn: () => api<GoogleAdminOverview>('/integrations/google/overview', { clinicId }),
  })

  const conflicts = useQuery({
    queryKey: ['clinic', clinicId, 'google-calendar', 'admin', 'conflicts', conflictsPage],
    placeholderData: keepPreviousData,
    enabled: tab === 'conflicts',
    queryFn: () => api<Page<CalendarConflictItem>>(`/calendar/conflicts${query({ page: conflictsPage, pageSize: 20 })}`, { clinicId }),
  })

  const jobs = useQuery({
    queryKey: ['clinic', clinicId, 'google-calendar', 'admin', 'jobs', jobsPage],
    placeholderData: keepPreviousData,
    enabled: tab === 'jobs',
    queryFn: () => api<Page<GoogleSyncJobItem>>(`/integrations/google/jobs${query({ page: jobsPage, pageSize: 20 })}`, { clinicId }),
  })

  const logs = useQuery({
    queryKey: ['clinic', clinicId, 'google-calendar', 'admin', 'logs', logsPage],
    placeholderData: keepPreviousData,
    enabled: tab === 'logs',
    queryFn: () => api<Page<GoogleSyncLogItem>>(`/integrations/google/sync-logs${query({ page: logsPage, pageSize: 20 })}`, { clinicId }),
  })

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'google-calendar'] })

  const syncDoctor = useMutation({
    mutationFn: (doctorId: string) => api(`/doctors/${doctorId}/google/sync`, { method: 'POST', clinicId }),
    onSuccess: () => {
      toast.success('Doctor calendar sync queued.')
      void refresh()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const decideConflict = useMutation({
    mutationFn: ({ id, mode, resolutionNote }: { id: string; mode: 'resolve' | 'dismiss'; resolutionNote: string }) =>
      api(`/calendar/conflicts/${id}/${mode}`, { method: 'POST', clinicId, body: { note: resolutionNote.trim() || null } }),
    onSuccess: (_, vars) => {
      setResolveTarget(null)
      setNote('')
      toast.success(vars.mode === 'resolve' ? 'Conflict resolved.' : 'Conflict dismissed.')
      void refresh()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  return (
    <>
      <PageHeader title="Google Calendar" note="Doctor connections, sync health, and schedule conflicts">
        <Button asChild variant="outline"><Link to={`/c/${clinicId}/calendar`}>Calendar</Link></Button>
        <Button asChild variant="outline"><Link to={`/c/${clinicId}/settings/calendar`}>My integration</Link></Button>
      </PageHeader>

      <Loaded query={overview}>
        {(data) => {
          const s = data.summary
          const kpis = [
            { label: 'Total doctors', value: s.totalDoctors, tone: '' },
            { label: 'Connected', value: s.connectedDoctors, tone: 'text-ok-foreground' },
            { label: 'Disconnected', value: s.disconnectedDoctors, tone: 'text-muted-foreground' },
            { label: 'Auth failures', value: s.authFailures, tone: s.authFailures > 0 ? 'text-destructive' : '' },
            { label: 'Pending sync jobs', value: s.pendingSyncJobs, tone: '' },
            { label: 'Failed / dead jobs', value: s.failedJobs + s.deadJobs, tone: s.failedJobs + s.deadJobs > 0 ? 'text-destructive' : '' },
            { label: 'Open conflicts', value: s.openConflicts, tone: s.openConflicts > 0 ? 'text-destructive' : '' },
          ]
          const visibleDoctors = data.doctors.filter((d) => matchesSyncFilter(d.status, syncFilter, d.isStale))

          return (
            <div className="grid min-w-0 gap-6">
              {!data.configured && (
                <div role="status" className="flex items-start gap-3 rounded-xl border border-pending-foreground/25 bg-pending px-4 py-3 text-sm text-pending-foreground">
                  <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <p>Google OAuth credentials are not configured on this server yet. Individual doctors can connect once Google Cloud credentials are enabled.</p>
                </div>
              )}

              <section aria-label="Google Calendar summary" className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
                {kpis.map((k) => (
                  <div key={k.label} className="flex flex-col justify-between rounded-xl border bg-card p-4">
                    <p className="text-xs text-muted-foreground">{k.label}</p>
                    <p className={cn('mt-2 font-heading text-2xl font-bold tabular-nums', k.tone)}>{k.value}</p>
                  </div>
                ))}
              </section>

              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <CheckCircle2 aria-hidden className="size-4 text-primary" />
                Last successful clinic sync:{' '}
                <span className="font-medium text-foreground tabular-nums">
                  {s.lastSuccessfulSync ? formatDateTime(s.lastSuccessfulSync, clinic.timezone) : 'Never'}
                </span>
              </p>

              <div role="tablist" aria-label="Google Calendar views" className="flex max-w-full flex-wrap gap-1 rounded-lg border bg-card p-1 w-fit">
                {([
                  ['doctors', 'Doctors'],
                  ['conflicts', `Conflicts (${s.openConflicts})`],
                  ['jobs', 'Sync jobs'],
                  ['logs', 'Sync history'],
                ] as const).map(([key, label]) => (
                  <Button key={key} role="tab" aria-selected={tab === key} variant={tab === key ? 'default' : 'ghost'} size="sm" onClick={() => setTab(key)}>
                    {label}
                  </Button>
                ))}
              </div>

              {tab === 'doctors' && (
                <Panel title="Doctor connections" className="min-w-0" action={<Filter label="Sync status" all="All statuses" options={SYNC_FILTER_OPTIONS} value={syncFilter} onChange={setSyncFilter} />}>
                  {visibleDoctors.length === 0 ? (
                    <Empty>No doctors match this sync status.</Empty>
                  ) : (
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Doctor</TableHead>
                            <TableHead>Status</TableHead>
                            <TableHead>Google account</TableHead>
                            <TableHead>Last successful sync</TableHead>
                            <TableHead>Last error</TableHead>
                            <TableHead className="text-right">Action</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {visibleDoctors.map((d) => (
                            <TableRow key={d.doctorId}>
                              <TableCell className="font-medium">
                                <Link to={`/c/${clinicId}/doctors/${d.doctorId}`} className="text-primary underline-offset-4 hover:underline">
                                  {d.displayName}
                                </Link>
                              </TableCell>
                              <TableCell>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Chip tone={GOOGLE_STATUS_TONES[d.status]}>{GOOGLE_STATUS_LABELS[d.status]}</Chip>
                                  {d.isStale && <Chip tone="bg-pending text-pending-foreground">Stale</Chip>}
                                </div>
                              </TableCell>
                              <TableCell className="text-muted-foreground break-all">{d.googleEmail ?? '—'}</TableCell>
                              <TableCell className="tabular-nums text-muted-foreground">
                                {d.lastSyncAt ? formatDateTime(d.lastSyncAt, clinic.timezone) : 'Never'}
                              </TableCell>
                              <TableCell className={cn('max-w-xs truncate text-sm', d.lastSyncError ? 'text-destructive' : 'text-muted-foreground')}>{d.lastSyncError ?? '—'}</TableCell>
                              <TableCell className="text-right">
                                {isConnectedState(d.status) && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={syncDoctor.isPending}
                                    onClick={() => syncDoctor.mutate(d.doctorId)}
                                  >
                                    <RefreshCw aria-hidden className="size-3.5" />
                                    Sync Now
                                  </Button>
                                )}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </Panel>
              )}

              {tab === 'conflicts' && (
                <Panel title="Calendar conflicts" className="min-w-0">
                  <Loaded query={conflicts}>
                    {(page) => page.items.length === 0 ? (
                      <Empty>No calendar conflicts recorded.</Empty>
                    ) : (
                      <>
                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Appointment</TableHead>
                                <TableHead>Doctor</TableHead>
                                <TableHead>Status</TableHead>
                                <TableHead>Appointment time</TableHead>
                                <TableHead>External busy window</TableHead>
                                <TableHead className="text-right">Actions</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {page.items.map((c) => (
                                <TableRow key={c.id}>
                                  <TableCell className="font-mono text-xs">
                                    <Link to={`/c/${clinicId}/appointments/${c.appointment.id}`} className="text-primary underline-offset-4 hover:underline">
                                      {c.appointment.appointmentNumber}
                                    </Link>
                                  </TableCell>
                                  <TableCell>{c.doctor.displayName}</TableCell>
                                  <TableCell><Chip tone={CONFLICT_STATUS_TONES[c.status]}>{CONFLICT_STATUS_LABELS[c.status]}</Chip></TableCell>
                                  <TableCell className="tabular-nums text-sm">{formatDateTime(c.appointmentStartsAt, clinic.timezone)}</TableCell>
                                  <TableCell className="tabular-nums text-sm text-muted-foreground">
                                    {c.externalStartsAt && c.externalEndsAt
                                      ? `${formatDateTime(c.externalStartsAt, clinic.timezone)} – ${formatDateTime(c.externalEndsAt, clinic.timezone)}`
                                      : 'Unavailable'}
                                  </TableCell>
                                  <TableCell className="text-right">
                                    {c.status === 'OPEN' && c.canResolve && (
                                      <div className="flex justify-end gap-2">
                                        <Button size="sm" variant="outline" onClick={() => { setResolveTarget({ conflict: c, mode: 'dismiss' }); setNote('') }}>Dismiss</Button>
                                        <Button size="sm" onClick={() => { setResolveTarget({ conflict: c, mode: 'resolve' }); setNote('') }}>Resolve</Button>
                                      </div>
                                    )}
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                        <Pager data={page} onPage={setConflictsPage} />
                      </>
                    )}
                  </Loaded>
                </Panel>
              )}

              {tab === 'jobs' && (
                <Panel title="Background sync jobs" className="min-w-0">
                  <Loaded query={jobs}>
                    {(page) => page.items.length === 0 ? (
                      <Empty>No sync jobs queued yet.</Empty>
                    ) : (
                      <>
                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Job</TableHead>
                                <TableHead>Doctor</TableHead>
                                <TableHead>Status</TableHead>
                                <TableHead>Attempts</TableHead>
                                <TableHead>Created</TableHead>
                                <TableHead>Error</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {page.items.map((j) => (
                                <TableRow key={j.id}>
                                  <TableCell className="font-mono text-xs">{j.jobType}</TableCell>
                                  <TableCell>{j.doctor.displayName}</TableCell>
                                  <TableCell><Chip tone={JOB_STATUS_TONES[j.status]}>{JOB_STATUS_LABELS[j.status]}</Chip></TableCell>
                                  <TableCell className="tabular-nums">{j.attempts}/{j.maxAttempts}</TableCell>
                                  <TableCell className="tabular-nums text-sm text-muted-foreground">{formatDateTime(j.createdAt, clinic.timezone)}</TableCell>
                                  <TableCell className="max-w-xs truncate text-sm text-destructive">{j.lastError ?? '—'}</TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                        <Pager data={page} onPage={setJobsPage} />
                      </>
                    )}
                  </Loaded>
                </Panel>
              )}

              {tab === 'logs' && (
                <Panel title="Sanitized sync history" className="min-w-0">
                  <Loaded query={logs}>
                    {(page) => page.items.length === 0 ? (
                      <Empty>No sync history recorded yet.</Empty>
                    ) : (
                      <>
                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Time</TableHead>
                                <TableHead>Doctor</TableHead>
                                <TableHead>Direction</TableHead>
                                <TableHead>Action</TableHead>
                                <TableHead>Status</TableHead>
                                <TableHead>Items</TableHead>
                                <TableHead>Error</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {page.items.map((l) => (
                                <TableRow key={l.id}>
                                  <TableCell className="tabular-nums text-xs text-muted-foreground">{formatDateTime(l.createdAt, clinic.timezone)}</TableCell>
                                  <TableCell>{l.doctor?.displayName ?? '—'}</TableCell>
                                  <TableCell className="text-xs">{l.direction}</TableCell>
                                  <TableCell className="font-medium">{l.action}</TableCell>
                                  <TableCell>
                                    <Chip tone={l.status === 'SUCCESS' ? 'bg-ok text-ok-foreground' : l.status === 'CONFLICT' ? 'bg-pending text-pending-foreground' : 'bg-alert text-alert-foreground'}>
                                      {l.status}
                                    </Chip>
                                  </TableCell>
                                  <TableCell className="tabular-nums">{l.itemsProcessed}</TableCell>
                                  <TableCell className="max-w-xs truncate text-sm text-destructive">{l.errorMessage ?? '—'}</TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                        <Pager data={page} onPage={setLogsPage} />
                      </>
                    )}
                  </Loaded>
                </Panel>
              )}
            </div>
          )
        }}
      </Loaded>

      <Dialog open={resolveTarget !== null} onOpenChange={(open) => { if (!open) setResolveTarget(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{resolveTarget?.mode === 'dismiss' ? 'Dismiss conflict' : 'Resolve conflict'}</DialogTitle>
            <DialogDescription>{resolveTarget?.conflict.appointment.appointmentNumber}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="admin-conflict-note">Resolution note</Label>
            <Textarea id="admin-conflict-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResolveTarget(null)}>Cancel</Button>
            <Button disabled={decideConflict.isPending} onClick={() => resolveTarget && decideConflict.mutate({ id: resolveTarget.conflict.id, mode: resolveTarget.mode, resolutionNote: note })}>
              Confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

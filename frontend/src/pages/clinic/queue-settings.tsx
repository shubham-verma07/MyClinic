import { useMutation, useQuery } from '@tanstack/react-query'
import { Copy, ExternalLink, Plus, Save, Trash2, Tv } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { appointmentErrorMessage } from '@/components/appointment-dialogs'
import { Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { api } from '@/lib/api'
import type { QueueSettingsResponse, TvDisplayTheme } from '@/lib/queue'
import { doctorNamesQuery } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import { branchesQuery } from '@/pages/clinic/branches'

export function QueueSettingsPage() {
  const clinic = useClinic()
  const base = `/c/${clinic.id}`
  const canEdit = clinic.can('clinic:update')

  const settingsQuery = useQuery({
    queryKey: ['clinic', clinic.id, 'queue-settings'],
    queryFn: () => api<QueueSettingsResponse>('/queue/settings', { clinicId: clinic.id }),
  })
  const branches = useQuery(branchesQuery(clinic.id))
  const doctors = useQuery({ ...doctorNamesQuery(clinic.id), enabled: clinic.can('doctor:read-all') })

  const [tokenPrefix, setTokenPrefix] = useState('T')
  const [numberPadding, setNumberPadding] = useState(3)
  const [resetPolicy, setResetPolicy] = useState<'DAILY' | 'NEVER'>('DAILY')
  const [defaultConsultationMinutes, setDefaultConsultationMinutes] = useState(15)
  const [useObservedDuration, setUseObservedDuration] = useState(true)
  const [minObservedSamples, setMinObservedSamples] = useState(5)
  const [operatingHoursStart, setOperatingHoursStart] = useState('09:00')
  const [operatingHoursEnd, setOperatingHoursEnd] = useState('20:00')
  const [syncAppointmentOnComplete, setSyncAppointmentOnComplete] = useState(true)
  const [patientAccessEnabled, setPatientAccessEnabled] = useState(true)
  const [tvShowNextCount, setTvShowNextCount] = useState(5)
  const [tvShowDoctorNames, setTvShowDoctorNames] = useState(true)
  const [tvAudioEnabled, setTvAudioEnabled] = useState(false)
  const [tvTheme, setTvTheme] = useState<TvDisplayTheme>('CLINICAL_DARK')
  const [tvAnnouncementText, setTvAnnouncementText] = useState('')

  const [roomBranch, setRoomBranch] = useState('')
  const [roomDoctor, setRoomDoctor] = useState('')
  const [roomLabel, setRoomLabel] = useState('')
  const [roomPrefix, setRoomPrefix] = useState('')

  const [tvLabel, setTvLabel] = useState('')
  const [tvBranch, setTvBranch] = useState('ALL')
  const [createdTvUrl, setCreatedTvUrl] = useState<string | null>(null)

  useEffect(() => {
    const eff = settingsQuery.data?.effective
    if (!eff) return
    setTokenPrefix(eff.tokenPrefix)
    setNumberPadding(eff.numberPadding)
    setResetPolicy(eff.resetPolicy)
    setDefaultConsultationMinutes(eff.defaultConsultationMinutes)
    setUseObservedDuration(eff.useObservedDuration)
    setMinObservedSamples(eff.minObservedSamples)
    setOperatingHoursStart(eff.operatingHoursStart)
    setOperatingHoursEnd(eff.operatingHoursEnd)
    setSyncAppointmentOnComplete(eff.syncAppointmentOnComplete)
    setPatientAccessEnabled(eff.patientAccessEnabled)
    setTvShowNextCount(eff.tvShowNextCount)
    setTvShowDoctorNames(eff.tvShowDoctorNames)
    setTvAudioEnabled(eff.tvAudioEnabled)
    setTvTheme(eff.tvTheme)
    setTvAnnouncementText(eff.tvAnnouncementText ?? '')
  }, [settingsQuery.data])

  const save = useMutation({
    mutationFn: () =>
      api('/queue/settings', {
        method: 'PUT',
        clinicId: clinic.id,
        body: {
          tokenPrefix,
          numberPadding,
          resetPolicy,
          defaultConsultationMinutes,
          useObservedDuration,
          minObservedSamples,
          operatingHoursStart,
          operatingHoursEnd,
          syncAppointmentOnComplete,
          patientAccessEnabled,
          tvShowNextCount,
          tvShowDoctorNames,
          tvAudioEnabled,
          tvTheme,
          tvAnnouncementText: tvAnnouncementText.trim() || null,
        },
      }),
    onSuccess: async () => {
      toast.success('Queue settings saved')
      await settingsQuery.refetch()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const saveRoom = useMutation({
    mutationFn: () =>
      api('/queue/settings', {
        method: 'PUT',
        clinicId: clinic.id,
        body: {
          doctorRooms: [{
            branchId: roomBranch || branches.data?.[0]?.id,
            doctorProfileId: roomDoctor || doctors.data?.items?.[0]?.id,
            consultationRoom: roomLabel.trim(),
            tokenPrefix: roomPrefix.trim() || null,
          }],
        },
      }),
    onSuccess: async () => {
      setRoomLabel('')
      setRoomPrefix('')
      toast.success('Doctor room saved')
      await settingsQuery.refetch()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const createDisplay = useMutation({
    mutationFn: () =>
      api<{ path: string; label: string }>('/queue/display-tokens', {
        method: 'POST',
        clinicId: clinic.id,
        body: {
          label: tvLabel.trim(),
          branchId: tvBranch !== 'ALL' ? tvBranch : null,
        },
      }),
    onSuccess: async (res) => {
      setTvLabel('')
      setCreatedTvUrl(`${window.location.origin}${res.path}`)
      toast.success(`TV display link created for "${res.label}"`)
      await settingsQuery.refetch()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  const revokeDisplay = useMutation({
    mutationFn: (id: string) =>
      api(`/queue/display-tokens/${id}`, { method: 'DELETE', clinicId: clinic.id }),
    onSuccess: async () => {
      toast.success('Display token revoked')
      await settingsQuery.refetch()
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  return (
    <div className="space-y-6">
      <PageHeader
        title="Queue settings"
        eyebrow="Tokens, rooms & TV displays"
        note={settingsQuery.data ? `Clinic timezone: ${settingsQuery.data.timezone}. Access uses DocDin RBAC and revocable opaque tokens.` : 'Configure numbering, wait estimates, TV boards, and access controls.'}
      >
        <Button asChild variant="outline">
          <Link to={`${base}/queue`}>Live queue</Link>
        </Button>
      </PageHeader>

      <Loaded query={settingsQuery}>
        {(data) => (
          <div className="space-y-6">
            <Panel title="Token numbering & operational rules">
              <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="qs-prefix">Token prefix</Label>
                  <Input id="qs-prefix" disabled={!canEdit} value={tokenPrefix} onChange={(e) => setTokenPrefix(e.target.value)} maxLength={12} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="qs-pad">Number padding (digits)</Label>
                  <Input id="qs-pad" disabled={!canEdit} type="number" min={2} max={5} value={numberPadding} onChange={(e) => setNumberPadding(Number(e.target.value))} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="qs-reset">Reset policy</Label>
                  <Select disabled={!canEdit} value={resetPolicy} onValueChange={(v) => setResetPolicy(v as 'DAILY' | 'NEVER')}>
                    <SelectTrigger id="qs-reset"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="DAILY">Reset daily ({data.timezone})</SelectItem>
                      <SelectItem value="NEVER">Continuous numbering</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="qs-dur">Default consultation duration (min)</Label>
                  <Input id="qs-dur" disabled={!canEdit} type="number" min={5} max={240} value={defaultConsultationMinutes} onChange={(e) => setDefaultConsultationMinutes(Number(e.target.value))} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="qs-open">Operating hours start</Label>
                  <Input id="qs-open" disabled={!canEdit} type="time" value={operatingHoursStart} onChange={(e) => setOperatingHoursStart(e.target.value)} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="qs-close">Operating hours end</Label>
                  <Input id="qs-close" disabled={!canEdit} type="time" value={operatingHoursEnd} onChange={(e) => setOperatingHoursEnd(e.target.value)} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="qs-samples">Min observed samples for wait avg</Label>
                  <Input id="qs-samples" disabled={!canEdit} type="number" min={1} max={50} value={minObservedSamples} onChange={(e) => setMinObservedSamples(Number(e.target.value))} />
                </div>
                <label className="flex items-center gap-2 pt-5 text-sm">
                  <input disabled={!canEdit} type="checkbox" checked={useObservedDuration} onChange={(e) => setUseObservedDuration(e.target.checked)} />
                  Use observed consultation durations
                </label>
                <label className="flex items-center gap-2 pt-5 text-sm">
                  <input disabled={!canEdit} type="checkbox" checked={syncAppointmentOnComplete} onChange={(e) => setSyncAppointmentOnComplete(e.target.checked)} />
                  Mark appointment completed with token
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input disabled={!canEdit} type="checkbox" checked={patientAccessEnabled} onChange={(e) => setPatientAccessEnabled(e.target.checked)} />
                  Enable public Mera Number tracking links
                </label>
              </div>
            </Panel>

            <Panel title="TV display preferences">
              <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="qs-tv-theme">Display theme</Label>
                  <Select disabled={!canEdit} value={tvTheme} onValueChange={(v) => setTvTheme(v as TvDisplayTheme)}>
                    <SelectTrigger id="qs-tv-theme"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="CLINICAL_DARK">Clinical Navy (Dark TV)</SelectItem>
                      <SelectItem value="CLINICAL_LIGHT">Clinical Light</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="qs-next">Upcoming tokens shown</Label>
                  <Input id="qs-next" disabled={!canEdit} type="number" min={1} max={12} value={tvShowNextCount} onChange={(e) => setTvShowNextCount(Number(e.target.value))} />
                </div>
                <div className="grid gap-1.5 sm:col-span-2 lg:col-span-1">
                  <Label htmlFor="qs-banner">Waiting-room announcement</Label>
                  <Input id="qs-banner" disabled={!canEdit} maxLength={240} value={tvAnnouncementText} onChange={(e) => setTvAnnouncementText(e.target.value)} placeholder="Optional banner message" />
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input disabled={!canEdit} type="checkbox" checked={tvShowDoctorNames} onChange={(e) => setTvShowDoctorNames(e.target.checked)} />
                  Show doctor names on TV board
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input disabled={!canEdit} type="checkbox" checked={tvAudioEnabled} onChange={(e) => setTvAudioEnabled(e.target.checked)} />
                  Allow optional token audio announcements (no PII)
                </label>
              </div>
              {canEdit && (
                <div className="flex justify-end border-t border-border px-5 py-3">
                  <Button disabled={save.isPending} onClick={() => save.mutate()}>
                    <Save aria-hidden />
                    Save settings
                  </Button>
                </div>
              )}
            </Panel>

            <Panel title="Doctor consultation rooms & token prefixes">
              <div className="divide-y divide-border">
                {data.doctorRooms.length === 0 ? (
                  <p className="p-5 text-sm text-muted-foreground">No room numbers configured yet.</p>
                ) : (
                  data.doctorRooms.map((r) => (
                    <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                      <div>
                        <p className="font-medium text-foreground">{r.doctorName} · {r.branchName}</p>
                        <p className="text-xs text-muted-foreground">
                          Room: {r.consultationRoom}
                          {r.tokenPrefix ? ` · Prefix: ${r.tokenPrefix}` : ''}
                        </p>
                      </div>
                      <StatusBadge tone={r.isActive ? 'good' : 'off'}>{r.isActive ? 'Active' : 'Inactive'}</StatusBadge>
                    </div>
                  ))
                )}
                {canEdit && (
                  <div className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-5">
                    <Select value={roomBranch} onValueChange={setRoomBranch}>
                      <SelectTrigger aria-label="Room branch"><SelectValue placeholder="Branch" /></SelectTrigger>
                      <SelectContent>
                        {(branches.data ?? []).map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Select value={roomDoctor} onValueChange={setRoomDoctor}>
                      <SelectTrigger aria-label="Room doctor"><SelectValue placeholder="Doctor" /></SelectTrigger>
                      <SelectContent>
                        {(doctors.data?.items ?? []).map((d) => <SelectItem key={d.id} value={d.id}>{d.displayName}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Input aria-label="Consultation room" placeholder="e.g. Room 101" value={roomLabel} onChange={(e) => setRoomLabel(e.target.value)} />
                    <Input aria-label="Doctor token prefix" placeholder="Prefix (optional)" value={roomPrefix} onChange={(e) => setRoomPrefix(e.target.value)} maxLength={12} />
                    <Button disabled={saveRoom.isPending || !roomLabel.trim()} onClick={() => saveRoom.mutate()}>
                      <Plus aria-hidden />
                      Save room
                    </Button>
                  </div>
                )}
              </div>
            </Panel>

            <Panel title="Waiting-room TV display links">
              <div className="divide-y divide-border">
                {createdTvUrl && (
                  <div className="bg-ok/30 p-4">
                    <p className="text-xs font-semibold text-ok-foreground">Copy this link now — for security, it is only shown once.</p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Input readOnly value={createdTvUrl} className="min-w-0 flex-1 bg-card text-xs" aria-label="New TV display URL" />
                      <Button variant="outline" size="sm" onClick={() => { void navigator.clipboard.writeText(createdTvUrl); toast.success('TV URL copied') }}>
                        <Copy className="size-3.5" aria-hidden />
                        Copy
                      </Button>
                      <Button asChild size="sm">
                        <a href={createdTvUrl} target="_blank" rel="noreferrer">
                          <ExternalLink className="size-3.5" aria-hidden />
                          Open TV
                        </a>
                      </Button>
                    </div>
                  </div>
                )}

                {canEdit && (
                  <div className="flex flex-wrap items-end gap-3 p-5">
                    <div className="grid min-w-52 flex-1 gap-1.5">
                      <Label htmlFor="tv-label">Display label</Label>
                      <Input id="tv-label" placeholder="e.g. Ground Floor Lobby TV" value={tvLabel} onChange={(e) => setTvLabel(e.target.value)} />
                    </div>
                    <div className="grid w-48 gap-1.5">
                      <Label htmlFor="tv-branch">Scope</Label>
                      <Select value={tvBranch} onValueChange={setTvBranch}>
                        <SelectTrigger id="tv-branch"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="ALL">All branches</SelectItem>
                          {(branches.data ?? []).map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <Button disabled={createDisplay.isPending || tvLabel.trim().length < 2} onClick={() => createDisplay.mutate()}>
                      <Tv aria-hidden />
                      Create TV link
                    </Button>
                  </div>
                )}

                {data.displayTokens.length === 0 ? (
                  <p className="p-5 text-sm text-muted-foreground">No TV display links created yet.</p>
                ) : (
                  data.displayTokens.map((dt) => (
                    <div key={dt.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                      <div>
                        <p className="font-medium text-foreground">{dt.label}</p>
                        <p className="text-xs text-muted-foreground">
                          {dt.branch ? dt.branch.name : 'All branches'}
                          {dt.doctorProfile ? ` · ${dt.doctorProfile.membership.displayName}` : ''}
                          {dt.lastUsedAt ? ` · Last active ${new Date(dt.lastUsedAt).toLocaleString('en-IN')}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusBadge tone={dt.isActive && !dt.revokedAt ? 'good' : 'off'}>
                          {dt.isActive && !dt.revokedAt ? 'Active' : 'Revoked'}
                        </StatusBadge>
                        {canEdit && dt.isActive && !dt.revokedAt && (
                          <Button size="sm" variant="outline" onClick={() => revokeDisplay.mutate(dt.id)}>
                            <Trash2 className="size-3.5" aria-hidden />
                            Revoke
                          </Button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </Panel>
          </div>
        )}
      </Loaded>
    </div>
  )
}

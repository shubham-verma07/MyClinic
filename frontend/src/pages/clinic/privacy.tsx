import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import { ExternalLink, FileText, Plus, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Empty, Filter, Loaded, PageHeader, Pager, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { api, ApiError, query } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { queryClient, useClinic } from '@/lib/session'
import type { ErasureRequestItem, ErasureStatus, Page, PrivacyNotice, RetentionPolicy } from '@/lib/types'
import { cn } from '@/lib/utils'

type Tab = 'erasure' | 'notices' | 'retention'

const ERASURE_LABELS: Record<ErasureStatus, string> = {
  REQUESTED: 'Pending',
  COMPLETED: 'Erased',
  REJECTED: 'Rejected',
}
const ERASURE_TONES: Record<ErasureStatus, 'waiting' | 'good' | 'off'> = {
  REQUESTED: 'waiting',
  COMPLETED: 'good',
  REJECTED: 'off',
}

export function PrivacyPage() {
  const clinic = useClinic()
  const [tab, setTab] = useState<Tab>('erasure')

  return (
    <>
      <PageHeader title="Privacy & data" note="Consent notices, retention rules and patient erasure requests">
        <Button asChild variant="outline"><Link to={`/c/${clinic.id}/patients`}>Patients</Link></Button>
      </PageHeader>

      <div className="grid min-w-0 max-w-5xl gap-6">
        <div role="status" className="flex items-start gap-3 rounded-xl border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
          <p>
            These controls help your clinic administer patient privacy workflows with India&apos;s DPDP Act 2023 in mind.
            DocDin does not provide legal certification; confirm retention periods and notice wording with your legal advisor.
          </p>
        </div>

        <div role="tablist" aria-label="Privacy sections" className="flex w-fit max-w-full flex-wrap gap-1 rounded-lg border bg-card p-1">
          {([
            ['erasure', 'Erasure requests'],
            ['notices', 'Privacy notices'],
            ['retention', 'Retention policy'],
          ] as const).map(([key, label]) => (
            <Button
              key={key}
              role="tab"
              aria-selected={tab === key}
              variant={tab === key ? 'default' : 'ghost'}
              size="sm"
              onClick={() => setTab(key)}
            >
              {label}
            </Button>
          ))}
        </div>

        {tab === 'erasure' && <ErasureRequestsTab clinicId={clinic.id} timeZone={clinic.timezone} />}
        {tab === 'notices' && <PrivacyNoticesTab clinicId={clinic.id} clinicSlug={clinic.slug} timeZone={clinic.timezone} />}
        {tab === 'retention' && <RetentionTab clinicId={clinic.id} />}
      </div>
    </>
  )
}

function ErasureRequestsTab({ clinicId, timeZone }: { clinicId: string; timeZone: string }) {
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [decision, setDecision] = useState<{ item: ErasureRequestItem; mode: 'complete' | 'reject' } | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  const requests = useQuery({
    queryKey: ['clinic', clinicId, 'privacy', 'erasure', status, page],
    placeholderData: keepPreviousData,
    queryFn: () => api<Page<ErasureRequestItem>>(
      `/clinic/privacy/erasure-requests${query({ status: status || undefined, page, pageSize: 20 })}`,
      { clinicId },
    ),
  })

  const decide = useMutation({
    mutationFn: ({ id, mode, text }: { id: string; mode: 'complete' | 'reject'; text: string }) =>
      api(`/clinic/privacy/erasure-requests/${id}/${mode}`, {
        method: 'POST',
        clinicId,
        body: mode === 'complete' ? (text.trim() ? { reason: text.trim() } : {}) : { reason: text.trim() },
      }),
    onSuccess: async (_, vars) => {
      toast.success(vars.mode === 'complete' ? 'Patient identity erased.' : 'Erasure request rejected.')
      setDecision(null)
      setReason('')
      setError(null)
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'privacy', 'erasure'] })
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'patients'] })
    },
    onError: (err: Error) => {
      setError(err instanceof ApiError ? err.message : err.message)
    },
  })

  return (
    <Panel
      title="Erasure requests"
      action={(
        <Filter
          label="Status"
          all="All statuses"
          options={{ REQUESTED: 'Pending', COMPLETED: 'Erased', REJECTED: 'Rejected' }}
          value={status}
          onChange={(v) => { setStatus(v); setPage(1) }}
        />
      )}
      className={cn(requests.isPlaceholderData && 'opacity-60')}
    >
      <Loaded query={requests}>
        {(data) => data.items.length === 0 ? (
          <Empty>No erasure requests match this filter.</Empty>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Patient</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Requested</TableHead>
                    <TableHead>Decided</TableHead>
                    <TableHead>Reason</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell>
                        <Link to={`/c/${clinicId}/patients/${item.patientId}`} className="font-medium text-primary underline underline-offset-4">
                          {item.patientName}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <StatusBadge tone={ERASURE_TONES[item.status]}>{ERASURE_LABELS[item.status]}</StatusBadge>
                      </TableCell>
                      <TableCell className="tabular-nums text-sm text-muted-foreground">{formatDateTime(item.createdAt, timeZone)}</TableCell>
                      <TableCell className="tabular-nums text-sm text-muted-foreground">{item.decidedAt ? formatDateTime(item.decidedAt, timeZone) : '—'}</TableCell>
                      <TableCell className="max-w-xs break-words text-sm text-muted-foreground">{item.reason ?? '—'}</TableCell>
                      <TableCell className="text-right">
                        {item.status === 'REQUESTED' && (
                          <div className="flex justify-end gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => { setDecision({ item, mode: 'reject' }); setReason(''); setError(null) }}
                            >
                              Reject
                            </Button>
                            <Button
                              variant="destructive"
                              size="sm"
                              onClick={() => { setDecision({ item, mode: 'complete' }); setReason(''); setError(null) }}
                            >
                              Erase data
                            </Button>
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <Pager data={data} onPage={setPage} />
          </>
        )}
      </Loaded>

      <Dialog open={decision !== null} onOpenChange={(open) => { if (!open) { setDecision(null); setError(null) } }}>
        <DialogContent className="sm:max-w-lg">
          {decision && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                setError(null)
                if (decision.mode === 'reject' && reason.trim().length < 10) {
                  setError('Enter a reason of at least 10 characters.')
                  return
                }
                decide.mutate({ id: decision.item.id, mode: decision.mode, text: reason })
              }}
              className="grid gap-4"
            >
              <DialogHeader>
                <DialogTitle>
                  {decision.mode === 'complete' ? `Erase ${decision.item.patientName}?` : `Reject request for ${decision.item.patientName}?`}
                </DialogTitle>
                <DialogDescription>
                  {decision.mode === 'complete'
                    ? 'This permanently removes the patient name, phone number and contact details. Upcoming appointments must be cancelled first. Appointment history stays anonymous.'
                    : 'Explain why the request cannot be fulfilled (for example, an active statutory retention requirement).'}
                </DialogDescription>
              </DialogHeader>
              {error && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
              <div className="grid gap-2">
                <Label htmlFor="erasure-reason">
                  {decision.mode === 'complete' ? 'Reason (required if still inside retention period)' : 'Reason'}
                </Label>
                <Textarea
                  id="erasure-reason"
                  rows={3}
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={decision.mode === 'complete' ? 'Optional unless retention is still active (min 10 characters if provided)' : 'At least 10 characters'}
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setDecision(null)}>Cancel</Button>
                <Button
                  type="submit"
                  variant={decision.mode === 'complete' ? 'destructive' : 'default'}
                  disabled={decide.isPending}
                >
                  {decide.isPending ? 'Saving…' : decision.mode === 'complete' ? 'Erase permanently' : 'Reject request'}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </Panel>
  )
}

function PrivacyNoticesTab({ clinicId, clinicSlug, timeZone }: { clinicId: string; clinicSlug: string; timeZone: string }) {
  const [open, setOpen] = useState(false)
  const [language, setLanguage] = useState('en')
  const [body, setBody] = useState('')
  const [error, setError] = useState<string | null>(null)

  const notices = useQuery({
    queryKey: ['clinic', clinicId, 'privacy', 'notices'],
    queryFn: () => api<PrivacyNotice[]>('/clinic/privacy/notices', { clinicId }),
  })

  const publish = useMutation({
    mutationFn: () => api<PrivacyNotice>('/clinic/privacy/notices', {
      method: 'POST',
      clinicId,
      body: { language: language.trim(), body: body.trim() },
    }),
    onSuccess: async (created) => {
      toast.success(`Published ${created.language} notice v${created.version}.`)
      setOpen(false)
      setBody('')
      setError(null)
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'privacy', 'notices'] })
    },
    onError: (err: Error) => setError(err.message),
  })

  return (
    <Panel
      title="Published privacy notices"
      action={(
        <Button size="sm" onClick={() => { setOpen(true); setError(null) }}>
          <Plus aria-hidden className="size-4" />
          Publish new version
        </Button>
      )}
    >
      <Loaded query={notices}>
        {(items) => items.length === 0 ? (
          <Empty>No privacy notices published yet. Publish one before recording granted consent.</Empty>
        ) : (
          <div className="divide-y">
            {items.map((n) => (
              <article key={n.id} className="grid gap-2 px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FileText aria-hidden className="size-4 text-primary" />
                    <h3 className="font-semibold">Language: {n.language}</h3>
                    <StatusBadge tone="good">v{n.version}</StatusBadge>
                  </div>
                  <div className="flex items-center gap-3 text-sm text-muted-foreground">
                    <time dateTime={n.createdAt}>{formatDateTime(n.createdAt, timeZone)}</time>
                    <a
                      href={`/api/v1/public/clinics/${encodeURIComponent(clinicSlug)}/privacy-notice?language=${encodeURIComponent(n.language)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-4"
                    >
                      Public link
                      <ExternalLink aria-hidden className="size-3.5" />
                    </a>
                  </div>
                </div>
                <p className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border bg-muted/30 p-3 text-sm text-foreground">
                  {n.body}
                </p>
              </article>
            ))}
          </div>
        )}
      </Loaded>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              setError(null)
              if (!/^[a-z]{2,3}(-[A-Z]{2})?$/.test(language.trim())) {
                setError('Use a language code such as en, hi, mr or en-IN.')
                return
              }
              if (body.trim().length < 50) {
                setError('Notice text must be at least 50 characters.')
                return
              }
              publish.mutate()
            }}
            className="grid gap-4"
          >
            <DialogHeader>
              <DialogTitle>Publish privacy notice</DialogTitle>
              <DialogDescription>
                Notices are immutable once published. Publishing again for the same language creates the next version so older consents remain linked to the exact text shown.
              </DialogDescription>
            </DialogHeader>
            {error && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
            <div className="grid gap-2 sm:max-w-xs">
              <Label htmlFor="notice-language">Language code</Label>
              <Select value={language} onValueChange={setLanguage}>
                <SelectTrigger id="notice-language">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="en">en (English)</SelectItem>
                  <SelectItem value="hi">hi (Hindi)</SelectItem>
                  <SelectItem value="mr">mr (Marathi)</SelectItem>
                  <SelectItem value="ta">ta (Tamil)</SelectItem>
                  <SelectItem value="te">te (Telugu)</SelectItem>
                  <SelectItem value="kn">kn (Kannada)</SelectItem>
                  <SelectItem value="en-IN">en-IN (English - India)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="notice-body">Notice text</Label>
              <Textarea
                id="notice-body"
                rows={10}
                maxLength={20_000}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Explain what patient data your clinic collects, why, how long it is kept, and how to withdraw consent or request erasure."
              />
              <p className="text-xs text-muted-foreground tabular-nums">{body.trim().length} / 20,000 characters (minimum 50)</p>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={publish.isPending}>{publish.isPending ? 'Publishing…' : 'Publish notice'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Panel>
  )
}

function RetentionTab({ clinicId }: { clinicId: string }) {
  const policyQuery = useQuery({
    queryKey: ['clinic', clinicId, 'privacy', 'retention'],
    queryFn: () => api<RetentionPolicy>('/clinic/privacy/retention', { clinicId }),
  })

  return (
    <Panel title="Retention policy">
      <Loaded query={policyQuery}>
        {(policy) => <RetentionForm key={`${policy.patientDays}-${policy.autoErase}`} clinicId={clinicId} initial={policy} />}
      </Loaded>
    </Panel>
  )
}

function RetentionForm({ clinicId, initial }: { clinicId: string; initial: RetentionPolicy }) {
  const [days, setDays] = useState(String(initial.patientDays))
  const [autoErase, setAutoErase] = useState(initial.autoErase)
  const [error, setError] = useState<string | null>(null)

  const save = useMutation({
    mutationFn: (payload: RetentionPolicy) =>
      api<RetentionPolicy>('/clinic/privacy/retention', { method: 'PUT', clinicId, body: payload }),
    onSuccess: async () => {
      toast.success('Retention policy saved.')
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'privacy', 'retention'] })
    },
    onError: (err: Error) => setError(err.message),
  })

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        setError(null)
        const parsed = Number(days)
        if (!Number.isInteger(parsed) || parsed < 365 || parsed > 36_500) {
          setError('Enter a whole number of days between 365 and 36,500.')
          return
        }
        save.mutate({ patientDays: parsed, autoErase })
      }}
      className="grid max-w-xl gap-5 p-5"
    >
      {error && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      <div className="grid gap-2">
        <Label htmlFor="retention-days">Keep inactive patient identity for (days)</Label>
        <Input
          id="retention-days"
          type="number"
          min={365}
          max={36_500}
          step={1}
          value={days}
          onChange={(e) => setDays(e.target.value)}
          className="max-w-xs tabular-nums"
        />
        <p className="text-sm text-muted-foreground">
          Default is 1,095 days (3 years) from the patient&apos;s last activity. Erasure inside this window requires a written reason.
        </p>
      </div>
      <label className="flex items-start gap-3">
        <Checkbox checked={autoErase} onCheckedChange={(v) => setAutoErase(v === true)} className="mt-0.5" />
        <span className="grid gap-0.5">
          <span className="font-medium">Automatically erase inactive patient identity after retention ends</span>
          <span className="text-sm text-muted-foreground">
            Runs via the daily retention job only for patients with no upcoming appointments.
          </span>
        </span>
      </label>
      <div>
        <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save retention policy'}</Button>
      </div>
    </form>
  )
}

import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useParams } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'
import { ClinicProfileForm } from '@/components/clinic-profile-form'
import { AuditList, ConfirmButton, LinkDialog, Loaded, PageHeader, Panel, Status, StatusBadge, type IssuedLink } from '@/components/common'
import { FormError, SubmitButton, TextField } from '@/components/form'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { api } from '@/lib/api'
import { formatDate, formatDateTime } from '@/lib/format'
import { email, requiredText, showApiError } from '@/lib/forms'
import { queryClient } from '@/lib/session'
import type { AuditEntry, ClinicAdmin, ClinicDetail, ClinicSubscription, OneTimeLink, Page, SubscriptionPlan, SubscriptionStatus } from '@/lib/types'
import { formatMoney } from './billing'

export function ClinicDetailPage() {
  const { id } = useParams()
  const path = `/platform/clinics/${id}`
  const clinic = useQuery({ queryKey: ['platform-clinic', id], queryFn: () => api<ClinicDetail>(path) })
  const activity = useQuery({
    queryKey: ['audit', 'platform', 'clinic', id], queryFn: () => api<Page<AuditEntry>>(`/platform/audit-logs?pageSize=8&clinicId=${id}`),
  })
  const [issued, setIssued] = useState<IssuedLink | null>(null)
  const [inviting, setInviting] = useState(false)

  function changed(next?: ClinicDetail) {
    if (next) queryClient.setQueryData(['platform-clinic', id], next)
    else void queryClient.invalidateQueries({ queryKey: ['platform-clinic', id] })
    for (const key of ['platform-clinics', 'platform-dashboard', 'audit']) void queryClient.invalidateQueries({ queryKey: [key] })
  }
  const setStatus = async (action: 'suspend' | 'reactivate') => changed(await api<ClinicDetail>(`${path}/${action}`, { method: 'POST' }))
  async function issue(kind: IssuedLink['kind'], admin: ClinicAdmin) {
    try {
      const link = await api<OneTimeLink>(`${path}/admins/${admin.id}/${kind === 'invitation' ? 'invitation' : 'password-reset'}`, { method: 'POST' })
      setIssued({ kind, person: admin.displayName, link })
      changed()
    } catch (error) { toast.error((error as Error).message) }
  }

  return (
    <>
      <Link to="/platform/clinics" className="mb-3 inline-block font-medium text-primary underline underline-offset-4 md:hidden">Back to clinics</Link>
      <Loaded query={clinic}>
        {(c) => (
          <div className="grid gap-6">
            <div>
              <PageHeader title={c.name} art="clinic">
                {c.status === 'ACTIVE' ? (
                  <ConfirmButton
                    key="suspend" destructive label="Pause clinic" confirm="Pause clinic" done="Clinic paused" title={`Pause ${c.name}?`}
                    description="Its staff lose access immediately. Nothing is deleted, and you can reactivate it at any time."
                    action={() => setStatus('suspend')}
                  />
                ) : (
                  <ConfirmButton
                    key="reactivate" label="Reactivate clinic" confirm="Reactivate clinic" done="Clinic reactivated" title={`Reactivate ${c.name}?`}
                    description="Its staff can sign in to the clinic again immediately." action={() => setStatus('reactivate')}
                  />
                )}
              </PageHeader>
              <p className="-mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
                <Status value={c.status} />
                <span>{c.slug}</span>
                <span>{c.branchCount} {c.branchCount === 1 ? 'branch' : 'branches'}, {c.staffCount} active staff, added {formatDate(c.createdAt)}</span>
              </p>
            </div>
            <Panel title="Admins" action={<Button variant="outline" onClick={() => setInviting(true)}>Invite admin</Button>}>
              <ul className="divide-y">
                {c.admins.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 font-medium">{a.displayName} <Status value={a.status} /></p>
                      <p className="break-all text-muted-foreground">{a.email}</p>
                      {a.lastLoginAt && <p className="text-sm text-muted-foreground">Last signed in {formatDateTime(a.lastLoginAt)}</p>}
                    </div>
                    {a.status === 'INVITED' && <Button variant="outline" onClick={() => issue('invitation', a)}>New invitation link</Button>}
                    {a.status === 'ACTIVE' && <Button variant="outline" onClick={() => issue('reset', a)}>Reset password</Button>}
                  </li>
                ))}
              </ul>
            </Panel>
            <SubscriptionPanel clinicId={c.id} />
            <Panel title="Clinic profile">
              <ClinicProfileForm key={c.id} clinic={c} onSave={async (body) => {
                const next = await api<ClinicDetail>(path, { method: 'PATCH', body })
                changed(next)
                return next
              }} />
            </Panel>
            <Panel title="Recent activity"><Loaded query={activity}>{(data) => <AuditList entries={data.items} />}</Loaded></Panel>
          </div>
        )}
      </Loaded>
      <Dialog open={inviting} onOpenChange={setInviting}>
        <DialogContent>
          <InviteAdminForm path={path} onDone={(link) => { setInviting(false); setIssued(link); changed() }} />
        </DialogContent>
      </Dialog>
      <LinkDialog issued={issued} onClose={() => setIssued(null)} />
    </>
  )
}

const inviteSchema = z.object({ displayName: requiredText('a name', 160), email })

function InviteAdminForm({ path, onDone }: { path: string; onDone: (link: IssuedLink) => void }) {
  const form = useForm({ resolver: zodResolver(inviteSchema), defaultValues: { displayName: '', email: '' } })
  const submit = form.handleSubmit(async (body) => {
    try {
      const link = await api<OneTimeLink>(`${path}/admins`, { method: 'POST', body })
      onDone({ kind: 'invitation', person: body.displayName, link })
    } catch (error) { showApiError(form, error) }
  })
  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Invite admin</DialogTitle>
        <DialogDescription>Admins manage the clinic's profile, branches and staff.</DialogDescription>
      </DialogHeader>
      <FormError form={form} />
      <TextField form={form} name="displayName" label="Name" autoComplete="off" />
      <TextField form={form} name="email" label="Email" type="email" autoComplete="off" />
      <DialogFooter><SubmitButton form={form} busy="Creating link…">Create invitation link</SubmitButton></DialogFooter>
    </form>
  )
}

function SubscriptionPanel({ clinicId }: { clinicId: string }) {
  const [editing, setEditing] = useState(false)
  const sub = useQuery({
    queryKey: ['platform', 'billing', 'clinic', clinicId],
    queryFn: () => api<ClinicSubscription | null>(`/platform/billing/clinics/${clinicId}/subscription`),
  })
  const plans = useQuery({
    queryKey: ['platform', 'billing', 'plans'],
    queryFn: () => api<SubscriptionPlan[]>('/platform/billing/plans'),
  })
  const [planId, setPlanId] = useState('')
  const [status, setStatus] = useState<SubscriptionStatus>('ACTIVE')

  const assign = useMutation({
    mutationFn: () => api<ClinicSubscription>(`/platform/billing/clinics/${clinicId}/subscription`, {
      method: 'PUT',
      body: { planId: planId || sub.data?.plan.id || plans.data?.[0]?.id, status },
    }),
    onSuccess: async () => {
      toast.success('Subscription updated.')
      setEditing(false)
      await queryClient.invalidateQueries({ queryKey: ['platform', 'billing'] })
    },
    onError: (err: Error) => toast.error(err.message),
  })

  return (
    <Panel
      title="Subscription plan"
      action={(plans.data?.length ?? 0) > 0 && (
        <Button
          variant="outline"
          onClick={() => {
            setPlanId(sub.data?.plan.id ?? plans.data?.[0]?.id ?? '')
            setStatus(sub.data?.status ?? 'ACTIVE')
            setEditing(true)
          }}
        >
          {sub.data ? 'Change plan' : 'Assign plan'}
        </Button>
      )}
    >
      <Loaded query={sub}>
        {(current) => current ? (
          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
            <div>
              <p className="font-semibold">{current.plan.name}</p>
              <p className="text-sm text-muted-foreground tabular-nums">
                {formatMoney(current.plan.monthlyPrice, current.plan.currency)} / month · {current.plan.maxBranches ?? '∞'} branches · {current.plan.maxStaff ?? '∞'} staff · {current.plan.maxDoctors ?? '∞'} doctors
              </p>
            </div>
            <StatusBadge tone={current.status === 'ACTIVE' ? 'good' : current.status === 'TRIALING' ? 'waiting' : current.status === 'PAST_DUE' ? 'alert' : 'off'}>
              {current.status}
            </StatusBadge>
          </div>
        ) : (
          <p className="px-5 py-4 text-sm text-muted-foreground">No plan assigned. Create plans in Billing to enforce capacity limits.</p>
        )}
      </Loaded>
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="sm:max-w-md">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              assign.mutate()
            }}
            className="grid gap-4"
          >
            <DialogHeader>
              <DialogTitle>Assign subscription plan</DialogTitle>
              <DialogDescription>Limits on branches and staff apply immediately once assigned.</DialogDescription>
            </DialogHeader>
            <div className="grid gap-2">
              <Label htmlFor="sub-plan">Plan</Label>
              <Select value={planId} onValueChange={setPlanId}>
                <SelectTrigger id="sub-plan"><SelectValue placeholder="Choose a plan" /></SelectTrigger>
                <SelectContent>
                  {(plans.data ?? []).map((p) => (
                    <SelectItem key={p.id} value={p.id}>{p.name} ({formatMoney(p.monthlyPrice, p.currency)})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="sub-status">Status</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as SubscriptionStatus)}>
                <SelectTrigger id="sub-status"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="TRIALING">Trialing</SelectItem>
                  <SelectItem value="ACTIVE">Active</SelectItem>
                  <SelectItem value="PAST_DUE">Past due</SelectItem>
                  <SelectItem value="CANCELLED">Cancelled</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
              <Button type="submit" disabled={assign.isPending || !planId}>{assign.isPending ? 'Saving…' : 'Save subscription'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Panel>
  )
}

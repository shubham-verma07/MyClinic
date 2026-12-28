import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useParams } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'
import { ClinicProfileForm } from '@/components/clinic-profile-form'
import { AuditList, ConfirmButton, LinkDialog, Loaded, PageHeader, Panel, Status, type IssuedLink } from '@/components/common'
import { FormError, SubmitButton, TextField } from '@/components/form'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api } from '@/lib/api'
import { formatDate, formatDateTime } from '@/lib/format'
import { email, requiredText, showApiError } from '@/lib/forms'
import { queryClient } from '@/lib/session'
import type { AuditEntry, ClinicAdmin, ClinicDetail, OneTimeLink, Page } from '@/lib/types'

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

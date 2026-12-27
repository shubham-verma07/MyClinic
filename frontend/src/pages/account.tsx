import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'
import { Empty, PageHeader, Panel, Status } from '@/components/common'
import { FormError, SubmitButton, TextField } from '@/components/form'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { listRoles } from '@/lib/format'
import { newPassword, requiredText, showApiError } from '@/lib/forms'
import { homePath, refreshSession, useSession } from '@/lib/session'
import { DevicesPanel, EmailNotice, TwoStepPanel } from './account-security'

export function ClinicChooser() {
  const { clinics } = useSession()
  return (
    <main className="mx-auto max-w-2xl px-4 py-12">
      <PageHeader title="Your clinics"><Button asChild variant="outline"><Link to="/account">My account</Link></Button></PageHeader>
      <Panel>
        {clinics.length === 0 ? <Empty>You are not on any clinic's staff list. Ask your clinic admin for an invitation.</Empty> : (
          <ul className="divide-y">
            {clinics.map((c) => (
              <li key={c.id}>
                <Link to={`/c/${c.id}`} className="flex min-h-16 items-center justify-between gap-4 px-5 py-3 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50">
                  <span><span className="block text-lg font-semibold">{c.name}</span><span className="text-muted-foreground">{listRoles(c.roles)}</span></span>
                  {c.status === 'SUSPENDED' && <Status value="SUSPENDED" />}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </main>
  )
}

const nameSchema = z.object({ fullName: requiredText('your name', 160) })
const passwordSchema = z.object({ currentPassword: z.string().min(1, 'Enter your current password.'), newPassword })

export function AccountPage() {
  const session = useSession()
  const nameForm = useForm({ resolver: zodResolver(nameSchema), defaultValues: { fullName: session.user.fullName } })
  const passwordForm = useForm({ resolver: zodResolver(passwordSchema), defaultValues: { currentPassword: '', newPassword: '' } })

  const saveName = nameForm.handleSubmit(async (body) => {
    try {
      await api('/auth/me', { method: 'PATCH', body })
      await refreshSession()
      toast.success('Name saved')
    } catch (error) { showApiError(nameForm, error) }
  })
  const savePassword = passwordForm.handleSubmit(async (body) => {
    try {
      await api('/auth/password/change', { method: 'POST', body })
      passwordForm.reset()
      toast.success('Password changed. Other devices are signed out.')
    } catch (error) { showApiError(passwordForm, error) }
  })

  return (
    <main className="mx-auto grid max-w-2xl gap-6 px-4 py-12">
      <PageHeader title="My account"><Button asChild variant="outline"><Link to={homePath(session)}>Back</Link></Button></PageHeader>
      {session.mfa.setupRequired && <TwoStepPanel />}
      <EmailNotice />
      <Panel title="Name">
        <form onSubmit={saveName} noValidate className="grid gap-4 p-5">
          <FormError form={nameForm} />
          <TextField form={nameForm} name="fullName" label="Your name" autoComplete="name" hint="Each clinic keeps its own spelling of your name on its staff list." />
          <SubmitButton form={nameForm} busy="Saving…" className="justify-self-start">Save name</SubmitButton>
        </form>
      </Panel>
      <Panel title="Password">
        <form onSubmit={savePassword} noValidate className="grid gap-4 p-5">
          <FormError form={passwordForm} />
          <input type="email" name="username" autoComplete="username" value={session.user.email} readOnly hidden />
          <TextField form={passwordForm} name="currentPassword" label="Current password" type="password" autoComplete="current-password" />
          <TextField form={passwordForm} name="newPassword" label="New password" type="password" autoComplete="new-password" hint="At least 12 characters." />
          <SubmitButton form={passwordForm} busy="Changing…" className="justify-self-start">Change password</SubmitButton>
        </form>
      </Panel>
      {!session.mfa.setupRequired && <TwoStepPanel />}
      <DevicesPanel />
    </main>
  )
}

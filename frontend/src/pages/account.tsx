import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'
import { ArrowRight } from 'lucide-react'
import { Empty, PageHeader, Panel, Status } from '@/components/common'
import { FormError, SubmitButton, TextField } from '@/components/form'
import { Wordmark } from '@/components/logo'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { listRoles } from '@/lib/format'
import { newPassword, requiredText, showApiError } from '@/lib/forms'
import { homePath, refreshSession, useSession } from '@/lib/session'
import { DevicesPanel, EmailNotice, TwoStepPanel } from './account-security'

export function ClinicChooser() {
  const { clinics } = useSession()
  return (
    <div className="min-h-svh bg-background">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between gap-4 px-5">
          <Wordmark />
          <Button asChild variant="outline" size="sm"><Link to="/account">My account</Link></Button>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-5 py-12">
        <PageHeader title="Your clinics" note="Choose a clinic workspace to continue." art="clinic" />
        <Panel className="overflow-hidden">
          {clinics.length === 0 ? <Empty>You are not on any clinic&apos;s staff list. Ask your clinic admin for an invitation.</Empty> : (
            <ul className="divide-y divide-border">
              {clinics.map((c) => (
                <li key={c.id}>
                  <Link
                    to={`/c/${c.id}`}
                    className="flex min-h-18 items-center justify-between gap-4 px-6 py-4 transition-colors outline-none hover:bg-accent/55 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
                  >
                    <div className="min-w-0">
                      <span className="block font-heading text-base font-bold text-foreground">{c.name}</span>
                      <span className="mt-0.5 block text-sm text-muted-foreground">{listRoles(c.roles)}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      {c.status === 'SUSPENDED' && <Status value="SUSPENDED" />}
                      <ArrowRight aria-hidden className="size-4 text-muted-foreground" />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </main>
    </div>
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
    <div className="min-h-svh bg-background">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between gap-4 px-5">
          <Wordmark />
          <Button asChild variant="outline" size="sm"><Link to={homePath(session)}>Back to workspace</Link></Button>
        </div>
      </header>
      <main className="mx-auto grid max-w-3xl gap-6 px-5 py-10">
        <PageHeader title="My account" note="Manage your profile, password, two-step verification, and signed-in devices." art="staff" />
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
    </div>
  )
}

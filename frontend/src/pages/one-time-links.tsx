import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { Link, useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'
import { FormError, SubmitButton, TextField } from '@/components/form'
import { DoorPage } from '@/components/shell'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { listRoles } from '@/lib/format'
import { newPassword, showApiError } from '@/lib/forms'
import { endSession, startSession } from '@/lib/session'
import type { Role } from '@/lib/types'

interface Invitation { clinicName: string; email: string; name: string; roles: Role[]; needsNewPassword: boolean }

/** The token sits in the URL fragment, which browsers do not send to any server. */
const useLinkToken = () => new URLSearchParams(useLocation().hash.slice(1)).get('token') ?? ''

const chooseSchema = z.object({ password: newPassword, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'The passwords do not match.' })
const existingSchema = z.object({ password: z.string().min(1, 'Enter your password.'), confirm: z.string() })

export function InvitationPage() {
  const token = useLinkToken()
  const invitation = useQuery({
    queryKey: ['invitation', token],
    queryFn: () => api<Invitation>('/auth/invitations/preview', { method: 'POST', body: { token } }),
    enabled: token !== '',
    staleTime: Infinity,
  })
  if (invitation.data) return <AcceptForm token={token} invitation={invitation.data} />
  if (token && invitation.isPending) return <DoorPage title="Opening your invitation"><p role="status">One moment…</p></DoorPage>
  return (
    <DoorPage title="This invitation cannot be opened">
      <p role="alert">
        {invitation.error && invitation.error.message !== 'Some fields are invalid.'
          ? invitation.error.message : 'The link is incomplete. Open it again from the message you received.'}
      </p>
      <Button asChild variant="outline"><Link to="/login">Go to sign in</Link></Button>
    </DoorPage>
  )
}

function AcceptForm({ token, invitation }: { token: string; invitation: Invitation }) {
  const { needsNewPassword } = invitation
  const navigate = useNavigate()
  const form = useForm({
    resolver: zodResolver(needsNewPassword ? chooseSchema : existingSchema), defaultValues: { password: '', confirm: '' },
  })
  const submit = form.handleSubmit(async ({ password }) => {
    try {
      const { accessToken } = await api<{ accessToken: string }>('/auth/invitations/accept', { method: 'POST', body: { token, password } })
      await startSession(accessToken)
      navigate('/', { replace: true })
    } catch (error) {
      showApiError(form, error)
    }
  })
  return (
    <DoorPage title={`Welcome, ${invitation.name}`} plate={invitation.clinicName}>
      <p>
        You are joining as {listRoles(invitation.roles).toLowerCase()}.{' '}
        {needsNewPassword ? 'Choose a password for your account.' : 'You already have an account, so confirm with its password.'}
      </p>
      <form onSubmit={submit} noValidate className="grid gap-4">
        <FormError form={form} />
        <div className="grid gap-1.5 text-sm"><span className="font-medium">Email</span><span className="text-base break-all">{invitation.email}</span></div>
        <input type="email" name="username" autoComplete="username" value={invitation.email} readOnly hidden />
        {needsNewPassword ? <NewPasswordFields form={form} /> : (
          <TextField form={form} name="password" label="Password" type="password" autoComplete="current-password" />
        )}
        <SubmitButton form={form} busy="Joining…">Join clinic</SubmitButton>
      </form>
    </DoorPage>
  )
}

function NewPasswordFields({ form }: { form: ReturnType<typeof useForm<{ password: string; confirm: string }>> }) {
  return (
    <>
      <TextField form={form} name="password" label="New password" hint="At least 12 characters. A short sentence works well." type="password" autoComplete="new-password" />
      <TextField form={form} name="confirm" label="Repeat password" type="password" autoComplete="new-password" />
    </>
  )
}

export function ResetPasswordPage() {
  const token = useLinkToken()
  const navigate = useNavigate()
  const form = useForm({ resolver: zodResolver(chooseSchema), defaultValues: { password: '', confirm: '' } })
  const submit = form.handleSubmit(async ({ password }) => {
    try {
      await api('/auth/password/reset', { method: 'POST', body: { token, password } })
      endSession()
      toast.success('Password saved. Sign in with it now.')
      navigate('/login', { replace: true })
    } catch (error) {
      showApiError(form, error)
    }
  })
  if (!token) {
    return <DoorPage title="This reset link cannot be opened"><p role="alert">The link is incomplete. Open it again from the message you received.</p></DoorPage>
  }
  return (
    <DoorPage title="Choose a new password">
      <form onSubmit={submit} noValidate className="grid gap-4">
        <FormError form={form} />
        <NewPasswordFields form={form} />
        <SubmitButton form={form} busy="Saving…">Save password</SubmitButton>
      </form>
    </DoorPage>
  )
}

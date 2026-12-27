import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'
import { CodeStep } from '@/components/code-step'
import { FormError, SubmitButton, TextField } from '@/components/form'
import { DoorPage } from '@/components/shell'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { listRoles } from '@/lib/format'
import { email, newPassword, showApiError } from '@/lib/forms'
import { endSession, refreshSession, startSession } from '@/lib/session'
import type { Role, SignIn } from '@/lib/types'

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
  const [mfaToken, setMfaToken] = useState<string | null>(null)
  const navigate = useNavigate()
  const form = useForm({
    resolver: zodResolver(needsNewPassword ? chooseSchema : existingSchema), defaultValues: { password: '', confirm: '' },
  })
  const submit = form.handleSubmit(async ({ password }) => {
    try {
      const result = await api<SignIn>('/auth/invitations/accept', { method: 'POST', body: { token, password } })
      if ('mfaToken' in result) return setMfaToken(result.mfaToken)
      await startSession(result.accessToken)
      navigate('/', { replace: true })
    } catch (error) {
      showApiError(form, error)
    }
  })
  // The invitation is accepted by now, so going back leads to the sign-in page.
  if (mfaToken) {
    return <CodeStep mfaToken={mfaToken} onDone={() => navigate('/', { replace: true })} onCancel={() => navigate('/login', { replace: true })} />
  }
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

const forgotSchema = z.object({ email })

export function ForgotPasswordPage() {
  const [sent, setSent] = useState(false)
  const form = useForm({ resolver: zodResolver(forgotSchema), defaultValues: { email: '' } })
  const submit = form.handleSubmit(async (body) => {
    try {
      await api('/auth/password/forgot', { method: 'POST', body })
      setSent(true)
    } catch (error) {
      showApiError(form, error)
    }
  })
  return (
    <DoorPage title={sent ? 'Check your email' : 'Reset your password'}>
      {sent ? <p role="status">If an account uses this address, a reset link is on its way. It works for one hour.</p> : (
        <form onSubmit={submit} noValidate className="grid gap-4">
          <FormError form={form} />
          <TextField form={form} name="email" label="Email" type="email" autoComplete="username" autoFocus />
          <SubmitButton form={form} busy="Sending…">Send reset link</SubmitButton>
        </form>
      )}
      <Button asChild variant="outline"><Link to="/login">Back to sign in</Link></Button>
    </DoorPage>
  )
}

export function VerifyEmailPage() {
  const token = useLinkToken()
  const form = useForm()
  const [done, setDone] = useState(false)
  // A button, not an effect: mail scanners that open links must not use them up.
  const submit = form.handleSubmit(async () => {
    try {
      await api('/auth/email/verify', { method: 'POST', body: { token } })
      await refreshSession()
      setDone(true)
    } catch (error) {
      showApiError(form, error)
    }
  })
  if (done) return <DoorPage title="Email confirmed"><Button asChild><Link to="/">Continue</Link></Button></DoorPage>
  return (
    <DoorPage title="Confirm your email address">
      <form onSubmit={submit} className="grid gap-4">
        <FormError form={form} />
        <SubmitButton form={form} busy="Confirming…">Confirm</SubmitButton>
      </form>
    </DoorPage>
  )
}

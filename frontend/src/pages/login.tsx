import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { Navigate, useLocation } from 'react-router'
import { z } from 'zod'
import { FormError, SubmitButton, TextField } from '@/components/form'
import { DoorPage } from '@/components/shell'
import { api } from '@/lib/api'
import { email, showApiError } from '@/lib/forms'
import { homePath, startSession, useSessionQuery } from '@/lib/session'

const schema = z.object({ email, password: z.string().min(1, 'Enter your password.') })

export function LoginPage() {
  const { data: session } = useSessionQuery()
  const from = (useLocation().state as { from?: string } | null)?.from
  const form = useForm({ resolver: zodResolver(schema), defaultValues: { email: '', password: '' } })

  if (session) return <Navigate to={from && from !== '/' ? from : homePath(session)} replace />

  const submit = form.handleSubmit(async (values) => {
    try {
      const { accessToken } = await api<{ accessToken: string }>('/auth/login', { method: 'POST', body: values })
      await startSession(accessToken)
    } catch (error) {
      showApiError(form, error)
    }
  })

  return (
    <DoorPage title="Sign in">
      <form onSubmit={submit} noValidate className="grid gap-4">
        <FormError form={form} />
        <TextField form={form} name="email" label="Email" type="email" autoComplete="username" autoFocus />
        <TextField form={form} name="password" label="Password" type="password" autoComplete="current-password" />
        <SubmitButton form={form} busy="Signing in…">Sign in</SubmitButton>
      </form>
      <p className="text-sm text-muted-foreground">Forgot your password? Clinic admins can get a reset link from the platform team.</p>
    </DoorPage>
  )
}

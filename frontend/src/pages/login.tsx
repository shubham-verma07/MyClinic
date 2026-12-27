import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, Navigate, useLocation } from 'react-router'
import { z } from 'zod'
import { CodeStep } from '@/components/code-step'
import { FormError, SubmitButton, TextField } from '@/components/form'
import { DoorPage } from '@/components/shell'
import { api } from '@/lib/api'
import { email, showApiError } from '@/lib/forms'
import { homePath, startSession, useSessionQuery } from '@/lib/session'
import type { SignIn } from '@/lib/types'

const schema = z.object({ email, password: z.string().min(1, 'Enter your password.') })

export function LoginPage() {
  const { data: session } = useSessionQuery()
  const from = (useLocation().state as { from?: string } | null)?.from
  const [mfaToken, setMfaToken] = useState<string | null>(null)
  const form = useForm({ resolver: zodResolver(schema), defaultValues: { email: '', password: '' } })

  if (session) return <Navigate to={from && from !== '/' ? from : homePath(session)} replace />
  if (mfaToken) return <CodeStep mfaToken={mfaToken} onCancel={() => { form.resetField('password'); setMfaToken(null) }} />

  const submit = form.handleSubmit(async (values) => {
    try {
      const result = await api<SignIn>('/auth/login', { method: 'POST', body: values })
      if ('mfaToken' in result) setMfaToken(result.mfaToken)
      else await startSession(result.accessToken)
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
      <Link to="/forgot-password" className="justify-self-start text-sm text-primary underline underline-offset-4">Forgot your password?</Link>
    </DoorPage>
  )
}

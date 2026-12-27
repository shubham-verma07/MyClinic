import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { FormError, SubmitButton, TextField } from '@/components/form'
import { DoorPage } from '@/components/shell'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { code, showApiError } from '@/lib/forms'
import { startSession } from '@/lib/session'

const schema = z.object({ code })

/** Second step of a sign-in, after the password was accepted. */
export function CodeStep({ mfaToken, onDone, onCancel }: { mfaToken: string; onDone?: () => void; onCancel: () => void }) {
  const form = useForm({ resolver: zodResolver(schema), defaultValues: { code: '' } })
  const submit = form.handleSubmit(async (values) => {
    try {
      const { accessToken } = await api<{ accessToken: string }>('/auth/mfa/login', { method: 'POST', body: { mfaToken, ...values } })
      await startSession(accessToken)
      onDone?.()
    } catch (error) {
      showApiError(form, error)
    }
  })
  return (
    <DoorPage title="Enter your code">
      <form onSubmit={submit} noValidate className="grid gap-4">
        <FormError form={form} />
        <TextField
          form={form} name="code" label="Code" autoComplete="one-time-code" autoFocus
          hint="From your authenticator app. Without it, use one of your recovery codes."
        />
        <SubmitButton form={form} busy="Checking…">Sign in</SubmitButton>
        <Button type="button" variant="outline" onClick={onCancel}>Start again</Button>
      </form>
    </DoorPage>
  )
}

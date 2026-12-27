import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toDataURL } from 'qrcode'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'
import { ConfirmButton, Loaded, Panel } from '@/components/common'
import { FormError, SubmitButton, TextField } from '@/components/form'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { describeDevice, formatDateTime } from '@/lib/format'
import { code, showApiError } from '@/lib/forms'
import { refreshSession, useSession } from '@/lib/session'
import type { DeviceSession } from '@/lib/types'

const password = z.string().min(1, 'Enter your password.')
const passwordSchema = z.object({ password })
const codeSchema = z.object({ code })
const disableSchema = z.object({ password, code })

export function EmailNotice() {
  const { user } = useSession()
  const [sent, setSent] = useState(false)
  if (!user.canVerifyEmail) return null
  const send = () => api('/auth/email/verification', { method: 'POST' }).then(() => setSent(true), (e: Error) => toast.error(e.message))
  return (
    <Panel title="Email address">
      <div className="grid justify-items-start gap-3 p-5">
        <p>{sent ? `We sent a link to ${user.email}. Open it to confirm the address.` : `${user.email} is not confirmed yet.`}</p>
        {!sent && <Button variant="outline" onClick={send}>Send a confirmation link</Button>}
      </div>
    </Panel>
  )
}

export function TwoStepPanel() {
  const { mfa } = useSession()
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null)
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null)
  return (
    <Panel title="Two-step sign-in">
      <div className="grid gap-4 p-5">
        {recoveryCodes ? <RecoveryCodes codes={recoveryCodes} onDone={() => { setRecoveryCodes(null); setSetup(null); void refreshSession() }} />
          : mfa.enabled ? <DisableForm />
          : setup ? <ConfirmForm setup={setup} onConfirmed={setRecoveryCodes} />
          : <StartForm required={mfa.setupRequired} onStarted={setSetup} />}
      </div>
    </Panel>
  )
}

function StartForm({ required, onStarted }: { required: boolean; onStarted: (setup: { secret: string; qr: string }) => void }) {
  const form = useForm({ resolver: zodResolver(passwordSchema), defaultValues: { password: '' } })
  const submit = form.handleSubmit(async (body) => {
    try {
      const { secret, uri } = await api<{ secret: string; uri: string }>('/auth/mfa/setup', { method: 'POST', body })
      onStarted({ secret, qr: await toDataURL(uri, { margin: 1, width: 208 }) })
    } catch (error) { showApiError(form, error) }
  })
  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <p>
        {required ? 'Platform pages stay closed until you turn this on. ' : ''}
        A code from an authenticator app is asked for after your password, so a stolen password is not enough.
      </p>
      <FormError form={form} />
      <TextField form={form} name="password" label="Your password" type="password" autoComplete="current-password" />
      <SubmitButton form={form} busy="Starting…" className="justify-self-start">Turn on</SubmitButton>
    </form>
  )
}

function ConfirmForm({ setup, onConfirmed }: { setup: { secret: string; qr: string }; onConfirmed: (codes: string[]) => void }) {
  const form = useForm({ resolver: zodResolver(codeSchema), defaultValues: { code: '' } })
  const submit = form.handleSubmit(async (body) => {
    try {
      onConfirmed((await api<{ recoveryCodes: string[] }>('/auth/mfa/confirm', { method: 'POST', body })).recoveryCodes)
    } catch (error) { showApiError(form, error) }
  })
  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <p>Scan this with your authenticator app, then enter the code it shows.</p>
      <img src={setup.qr} alt="QR code for your authenticator app" width={208} height={208} />
      <p>Cannot scan? Enter this key: <code data-testid="mfa-secret" className="break-all">{setup.secret}</code></p>
      <FormError form={form} />
      <TextField form={form} name="code" label="Code from the app" inputMode="numeric" autoComplete="one-time-code" />
      <SubmitButton form={form} busy="Checking…" className="justify-self-start">Confirm</SubmitButton>
    </form>
  )
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return (
    <>
      <p role="status">Two-step sign-in is on. Save these recovery codes somewhere safe: each one signs you in once if you lose your phone. They are not shown again.</p>
      <ul aria-label="Recovery codes" className="grid gap-1 sm:grid-cols-2">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
      <Button className="justify-self-start" onClick={onDone}>I have saved them</Button>
    </>
  )
}

function DisableForm() {
  const form = useForm({ resolver: zodResolver(disableSchema), defaultValues: { password: '', code: '' } })
  const submit = form.handleSubmit(async (body) => {
    try {
      await api('/auth/mfa/disable', { method: 'POST', body })
      await refreshSession()
      toast.success('Two-step sign-in is off')
    } catch (error) { showApiError(form, error) }
  })
  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <p>Two-step sign-in is on. To turn it off, confirm with your password and a code.</p>
      <FormError form={form} />
      <TextField form={form} name="password" label="Your password" type="password" autoComplete="current-password" />
      <TextField form={form} name="code" label="Code" autoComplete="one-time-code" />
      <SubmitButton form={form} busy="Turning off…" variant="outline" className="justify-self-start">Turn off</SubmitButton>
    </form>
  )
}

export function DevicesPanel() {
  const client = useQueryClient()
  const query = useQuery({ queryKey: ['devices'], queryFn: () => api<DeviceSession[]>('/auth/sessions') })
  const end = async (path: string, method: 'POST' | 'DELETE') => {
    await api(`/auth/sessions/${path}`, { method })
    await client.invalidateQueries({ queryKey: ['devices'] })
  }
  return (
    <Panel title="Signed-in devices" action={(query.data?.length ?? 0) > 1 && (
      <ConfirmButton
        label="Sign out all others" title="Sign out all other devices?" description="Everyone using your account elsewhere has to sign in again."
        confirm="Sign out others" done="Other devices are signed out" action={() => end('revoke-others', 'POST')}
      />
    )}>
      <Loaded query={query}>{(devices) => (
        <ul className="divide-y">
          {devices.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <span>
                <span className="block font-medium">{describeDevice(d.userAgent)}{d.isCurrent && ' (this device)'}</span>
                <span className="text-sm text-muted-foreground">Since {formatDateTime(d.createdAt)}{d.ip && `, from ${d.ip}`}</span>
              </span>
              {!d.isCurrent && (
                <Button variant="outline" onClick={() => { end(d.id, 'DELETE').catch((e: Error) => toast.error(e.message)) }}>Sign out</Button>
              )}
            </li>
          ))}
        </ul>
      )}</Loaded>
    </Panel>
  )
}

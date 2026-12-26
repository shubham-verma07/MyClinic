import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'
import { ContactFields, FormError, SubmitButton, TextField } from '@/components/form'
import { changedValues, optionalEmail, optionalText, phone, requiredText, showApiError } from '@/lib/forms'
import type { ClinicProfile } from '@/lib/types'

const schema = z.object({
  name: requiredText('the clinic name', 160),
  phone,
  email: optionalEmail,
  addressLine: optionalText(255),
  city: optionalText(100),
  state: optionalText(100),
  postalCode: optionalText(12),
  timezone: z.string().trim().min(1, 'Choose a time zone.'),
  website: z.union([z.literal(''), z.string().trim().regex(/^https?:\/\/\S+\.\S+$/, 'Start with https://, for example https://clinic.in.')]),
})
type Values = z.infer<typeof schema>

const toValues = (c: ClinicProfile): Values => ({
  name: c.name, phone: c.phone ?? '', email: c.email ?? '', addressLine: c.addressLine ?? '', city: c.city ?? '',
  state: c.state ?? '', postalCode: c.postalCode ?? '', timezone: c.timezone, website: c.website ?? '',
})

/** Same form for the Clinic Admin's own profile and the Super Admin's view of it. */
export function ClinicProfileForm({ clinic, readOnly, onSave }: {
  clinic: ClinicProfile; readOnly?: boolean; onSave: (changes: Record<string, unknown>) => Promise<ClinicProfile>
}) {
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(clinic) })
  const { dirtyFields } = form.formState
  const submit = form.handleSubmit(async (values) => {
    try {
      form.reset(toValues(await onSave(changedValues(dirtyFields, values))))
      toast.success('Clinic profile saved')
    } catch (error) { showApiError(form, error) }
  })
  return (
    <form onSubmit={submit} noValidate className="grid gap-4 p-5 sm:grid-cols-2">
      <div className="empty:hidden sm:col-span-2"><FormError form={form} /></div>
      <TextField form={form} name="name" label="Clinic name" disabled={readOnly} className="sm:col-span-2" autoComplete="off" />
      <ContactFields form={form} disabled={readOnly} />
      {!readOnly && (
        <SubmitButton form={form} busy="Saving…" disabled={!form.formState.isDirty || form.formState.isSubmitting} className="justify-self-start">
          Save changes
        </SubmitButton>
      )}
    </form>
  )
}

import { zodResolver } from '@hookform/resolvers/zod'
import { AlertTriangle } from 'lucide-react'
import { useId, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'
import { CheckboxField, FormError, SelectField, SubmitButton, TextField } from '@/components/form'
import { Checkbox } from '@/components/ui/checkbox'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { api, ApiError } from '@/lib/api'
import {
  blankToNull, changedValues, optionalEmail, optionalText, phone, requiredText, showApiError,
} from '@/lib/forms'
import { queryClient } from '@/lib/session'
import type { FamilyRelationship, PatientDetail, PatientGender } from '@/lib/types'

const GENDER_OPTIONS: Record<'UNSPECIFIED' | PatientGender, string> = {
  UNSPECIFIED: 'Not specified',
  FEMALE: 'Female',
  MALE: 'Male',
  OTHER: 'Other',
  PREFER_NOT_TO_SAY: 'Prefer not to say',
}

const RELATIONSHIP_OPTIONS: Record<'UNSPECIFIED' | FamilyRelationship, string> = {
  UNSPECIFIED: 'Not specified',
  SELF: 'Self',
  FATHER: 'Father',
  MOTHER: 'Mother',
  SPOUSE: 'Spouse',
  CHILD: 'Child',
  OTHER: 'Other',
}

const optionalDate = z.string().trim().refine(
  (v) => v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v),
  'Enter a valid date (YYYY-MM-DD).',
)

const schema = z.object({
  fullName: requiredText("the patient's name", 160),
  phone,
  email: optionalEmail.refine((v) => v.length <= 254, 'Use at most 254 characters.'),
  dateOfBirth: optionalDate,
  gender: z.enum(['UNSPECIFIED', 'FEMALE', 'MALE', 'OTHER', 'PREFER_NOT_TO_SAY']),
  familyRelationship: z.enum(['UNSPECIFIED', 'SELF', 'FATHER', 'MOTHER', 'SPOUSE', 'CHILD', 'OTHER']),
  addressLine: optionalText(255),
  city: optionalText(100),
  state: optionalText(100),
  postalCode: optionalText(12),
  isMinor: z.boolean(),
})

interface DuplicateMatch {
  id: string
  fullName: string
  phone: string | null
}

function extractDuplicateMatches(error: ApiError): DuplicateMatch[] {
  const details: unknown = error.details
  if (!details || typeof details !== 'object' || !('matches' in details)) return []
  const raw = (details as { matches?: unknown }).matches
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is DuplicateMatch =>
    typeof item === 'object'
    && item !== null
    && typeof (item as { id?: unknown }).id === 'string'
    && typeof (item as { fullName?: unknown }).fullName === 'string'
    && ((item as { phone?: unknown }).phone === null || typeof (item as { phone?: unknown }).phone === 'string'),
  )
}

export function PatientForm({
  clinicId,
  patient,
  onDone,
}: {
  clinicId: string
  patient: PatientDetail | null
  onDone: (patient: PatientDetail) => void
}) {
  const duplicateCheckboxId = useId()
  const [duplicateWarning, setDuplicateWarning] = useState<{
    phone: string
    message: string
    matches: DuplicateMatch[]
  } | null>(null)
  const [allowDuplicatePhone, setAllowDuplicatePhone] = useState(false)

  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      fullName: patient?.fullName ?? '',
      phone: patient?.phone ?? '',
      email: patient?.email ?? '',
      dateOfBirth: patient?.dateOfBirth ?? '',
      gender: (patient?.gender ?? 'UNSPECIFIED') as 'UNSPECIFIED' | PatientGender,
      familyRelationship: (patient?.familyRelationship ?? 'UNSPECIFIED') as 'UNSPECIFIED' | FamilyRelationship,
      addressLine: patient?.addressLine ?? '',
      city: patient?.city ?? '',
      state: patient?.state ?? '',
      postalCode: patient?.postalCode ?? '',
      isMinor: patient?.isMinor ?? false,
    },
  })

  const { dirtyFields } = form.formState
  const currentPhone = (useWatch({ control: form.control, name: 'phone' }) ?? '').trim()
  const activeDuplicate = !patient && duplicateWarning && duplicateWarning.phone === currentPhone
    ? duplicateWarning
    : null
  const overrideDuplicate = Boolean(activeDuplicate && allowDuplicatePhone)

  const submit = form.handleSubmit(async (values) => {
    try {
      const normalized = {
        ...values,
        gender: values.gender === 'UNSPECIFIED' ? '' : values.gender,
        familyRelationship: values.familyRelationship === 'UNSPECIFIED' ? '' : values.familyRelationship,
      }
      const body = patient
        ? changedValues(dirtyFields, normalized)
        : {
            ...blankToNull(normalized),
            ...(overrideDuplicate ? { allowDuplicatePhone: true } : {}),
          }
      const saved = await api<PatientDetail>(patient ? `/clinic/patients/${patient.id}` : '/clinic/patients', {
        method: patient ? 'PATCH' : 'POST',
        clinicId,
        body,
      })
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'patients'] })
      toast.success(patient ? 'Patient saved' : 'Patient added')
      onDone(saved)
    } catch (error) {
      if (!patient && error instanceof ApiError && error.code === 'DUPLICATE_PHONE') {
        setDuplicateWarning({
          phone: values.phone.trim(),
          message: error.message || 'A patient with this phone number already exists.',
          matches: extractDuplicateMatches(error),
        })
        setAllowDuplicatePhone(false)
        form.clearErrors('root')
        return
      }
      showApiError(form, error)
    }
  })

  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{patient ? `Edit ${patient.fullName}` : 'Add patient'}</DialogTitle>
        <DialogDescription>The phone number is stored encrypted. Every look at a patient’s record is logged.</DialogDescription>
      </DialogHeader>
      <FormError form={form} />
      {activeDuplicate && (
        <div
          role="alert"
          className="grid gap-2.5 rounded-lg border border-primary/25 bg-pending p-3.5 text-sm text-pending-foreground"
        >
          <p className="flex items-start gap-2 font-semibold">
            <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>{activeDuplicate.message}</span>
          </p>
          {activeDuplicate.matches.length > 0 && (
            <ul className="ml-6 list-disc space-y-0.5">
              {activeDuplicate.matches.map((m) => (
                <li key={m.id}>
                  <span className="font-medium">{m.fullName}</span>
                  {m.phone && <span className="tabular-nums"> ({m.phone})</span>}
                </li>
              ))}
            </ul>
          )}
          <Label htmlFor={duplicateCheckboxId} className="mt-0.5 flex min-h-10 cursor-pointer items-center gap-2 font-normal text-pending-foreground">
            <Checkbox
              id={duplicateCheckboxId}
              checked={allowDuplicatePhone}
              onCheckedChange={(checked) => setAllowDuplicatePhone(checked === true)}
            />
            <span>Create a separate patient record with this duplicate phone number</span>
          </Label>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField form={form} name="fullName" label="Full name" autoComplete="off" className="sm:col-span-2" />
        <TextField form={form} name="phone" label="Phone (optional)" type="tel" autoComplete="off" />
        <TextField form={form} name="email" label="Email (optional)" type="email" autoComplete="off" />
        <TextField form={form} name="dateOfBirth" label="Date of birth (optional)" type="date" autoComplete="off" />
        <SelectField form={form} name="gender" label="Gender (optional)" options={GENDER_OPTIONS} />
        <SelectField form={form} name="familyRelationship" label="Relationship to contact owner (optional)" options={RELATIONSHIP_OPTIONS} />
      </div>
      <fieldset className="grid gap-3 rounded-lg border p-3.5">
        <legend className="px-1 text-sm font-medium text-muted-foreground">Address (optional)</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField form={form} name="addressLine" label="Street address" autoComplete="off" className="sm:col-span-2" />
          <TextField form={form} name="city" label="City" autoComplete="off" />
          <TextField form={form} name="state" label="State" autoComplete="off" />
          <TextField form={form} name="postalCode" label="PIN code" inputMode="numeric" autoComplete="off" />
        </div>
      </fieldset>
      <CheckboxField form={form} name="isMinor" label="Under 18" hint="A parent or guardian then has to give consent." />
      <DialogFooter>
        <SubmitButton form={form} busy="Saving…">
          {patient ? 'Save patient' : overrideDuplicate ? 'Add patient anyway' : 'Add patient'}
        </SubmitButton>
      </DialogFooter>
    </form>
  )
}

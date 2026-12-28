import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'
import type { IssuedLink } from '@/components/common'
import { AreaField, CheckboxGroup, FormError, SelectField, SubmitButton, TextField } from '@/components/form'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api } from '@/lib/api'
import { changedValues, email, optionalText, phone, showApiError } from '@/lib/forms'
import type { Doctor, OneTimeLink, Page, Staff } from '@/lib/types'
import { branchesQuery } from '@/pages/clinic/branches'

export const minutes = (min: number, max: number) =>
  z.string().trim().refine((v) => /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max, `Enter ${min} to ${max} minutes.`)
export const optionalMinutes = (min: number, max: number) => z.union([z.literal(''), minutes(min, max)])

const NEW = 'NEW'
const schema = z.object({
  person: z.string(),
  email: z.string(),
  displayName: z.string().trim().max(160, 'Use at most 160 characters.'),
  phone,
  specialization: optionalText(120), qualification: optionalText(200), registrationNumber: optionalText(60), description: optionalText(2000),
  consultationMinutes: minutes(5, 240), bufferMinutes: minutes(0, 120), slotIntervalMinutes: optionalMinutes(5, 480),
  branchIds: z.array(z.string()).min(1, 'Choose at least one branch.'),
}).superRefine((v, ctx) => {
  if (v.person === NEW) {
    const address = email.safeParse(v.email)
    if (!address.success) ctx.addIssue({ code: 'custom', path: ['email'], message: address.error.issues[0].message })
    if (v.displayName.length < 2) ctx.addIssue({ code: 'custom', path: ['displayName'], message: 'Enter a name.' })
  }
  if (v.slotIntervalMinutes && Number(v.slotIntervalMinutes) < Number(v.consultationMinutes) + Number(v.bufferMinutes)) {
    ctx.addIssue({ code: 'custom', path: ['slotIntervalMinutes'], message: 'Must cover at least one consultation and the time after it.' })
  }
})

/** The person's own fields come from the staff list, so an edit there and here is the same edit. */
export function DoctorForm({ clinicId, doctor, onDone }: { clinicId: string; doctor: Doctor | null; onDone: (doctor: Doctor, link: IssuedLink | null) => void }) {
  const branches = useQuery(branchesQuery(clinicId))
  const staff = useQuery({
    queryKey: ['clinic', clinicId, 'staff', 'all'], enabled: !doctor, queryFn: () => api<Page<Staff>>('/clinic/staff?pageSize=100', { clinicId }),
  })
  const others = (staff.data?.items ?? []).filter((s) => !s.roles.includes('DOCTOR') && s.status !== 'DISABLED')
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      person: doctor ? doctor.membershipId : NEW, email: '', displayName: doctor?.displayName ?? '', phone: doctor?.phone ?? '',
      specialization: doctor?.specialization ?? '', qualification: doctor?.qualification ?? '', registrationNumber: doctor?.registrationNumber ?? '',
      description: doctor?.description ?? '', consultationMinutes: String(doctor?.consultationMinutes ?? 15), bufferMinutes: String(doctor?.bufferMinutes ?? 0),
      slotIntervalMinutes: String(doctor?.slotIntervalMinutes ?? ''), branchIds: doctor?.branches.map((b) => b.id) ?? [],
    },
  })
  const isNew = form.watch('person') === NEW
  const { dirtyFields } = form.formState

  const submit = form.handleSubmit(async ({ person, email: address, ...v }) => {
    const values = {
      ...v, consultationMinutes: Number(v.consultationMinutes), bufferMinutes: Number(v.bufferMinutes),
      slotIntervalMinutes: v.slotIntervalMinutes ? Number(v.slotIntervalMinutes) : null,
    }
    try {
      if (doctor) {
        const body = changedValues(dirtyFields, values)
        const saved = Object.keys(body).length > 0 ? await api<Doctor>(`/doctors/${doctor.id}`, { method: 'PATCH', clinicId, body }) : doctor
        toast.success('Doctor saved')
        return onDone(saved, null)
      }
      // Untouched fields stay out: an existing staff member keeps their name and phone
      const { displayName, phone: number, ...profile } = values
      const body = {
        ...changedValues(profile, profile), ...(isNew ? { email: address, displayName, phone: number || null } : { membershipId: person }),
      }
      const res = await api<{ doctor: Doctor; invitation: OneTimeLink | null }>('/doctors', { method: 'POST', clinicId, body })
      toast.success('Doctor added')
      onDone(res.doctor, res.invitation && { kind: 'invitation', person: res.doctor.displayName, link: res.invitation })
    } catch (error) { showApiError(form, error) }
  })

  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{doctor ? `Edit ${doctor.displayName}` : 'Add doctor'}</DialogTitle>
        <DialogDescription>{doctor ? doctor.email : 'A new person gets an invitation. If they already have an account, it is linked by the email address.'}</DialogDescription>
      </DialogHeader>
      <FormError form={form} />
      {!doctor && others.length > 0 && (
        <SelectField form={form} name="person" label="Who is it?" options={{ [NEW]: 'Someone new', ...Object.fromEntries(others.map((s) => [s.id, `${s.displayName} (on the staff list)`])) }} />
      )}
      {isNew && <TextField form={form} name="email" label="Email" type="email" autoComplete="off" />}
      <div className="grid gap-4 sm:grid-cols-2">
        {(isNew || doctor) && <>
          <TextField form={form} name="displayName" label="Full name" autoComplete="off" />
          <TextField form={form} name="phone" label="Phone (optional)" type="tel" autoComplete="off" />
        </>}
        <TextField form={form} name="specialization" label="Specialization (optional)" autoComplete="off" />
        <TextField form={form} name="qualification" label="Qualification (optional)" placeholder="MBBS, MD" autoComplete="off" />
        <TextField form={form} name="registrationNumber" label="Medical registration no. (optional)" autoComplete="off" className="sm:col-span-2" />
      </div>
      <CheckboxGroup
        form={form} name="branchIds" label="Branches"
        hint={branches.data?.length === 0 ? 'Add a branch first, on the Branches page.' : undefined}
        options={(branches.data ?? []).map((b) => ({ value: b.id, label: b.isActive ? b.name : `${b.name} (closed)` }))}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField form={form} name="consultationMinutes" label="Minutes per consultation" inputMode="numeric" autoComplete="off" />
        <TextField form={form} name="bufferMinutes" label="Minutes free afterwards" inputMode="numeric" autoComplete="off" />
        <TextField form={form} name="slotIntervalMinutes" label="New start every (optional)" hint="In minutes. Empty: one after the other." inputMode="numeric" autoComplete="off" />
      </div>
      <AreaField form={form} name="description" label="About the doctor (optional)" />
      <DialogFooter><SubmitButton form={form} busy="Saving…">{doctor ? 'Save doctor' : 'Add doctor'}</SubmitButton></DialogFooter>
    </form>
  )
}

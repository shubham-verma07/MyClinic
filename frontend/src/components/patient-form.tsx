import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'
import { CheckboxField, FormError, SubmitButton, TextField } from '@/components/form'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api } from '@/lib/api'
import { blankToNull, changedValues, phone, requiredText, showApiError } from '@/lib/forms'
import { queryClient } from '@/lib/session'
import type { PatientDetail } from '@/lib/types'

const schema = z.object({ fullName: requiredText("the patient's name", 160), phone, isMinor: z.boolean() })

export function PatientForm({ clinicId, patient, onDone }: { clinicId: string; patient: PatientDetail | null; onDone: (patient: PatientDetail) => void }) {
  const form = useForm({
    resolver: zodResolver(schema), defaultValues: { fullName: patient?.fullName ?? '', phone: patient?.phone ?? '', isMinor: patient?.isMinor ?? false },
  })
  const { dirtyFields } = form.formState
  const submit = form.handleSubmit(async (values) => {
    try {
      const saved = await api<PatientDetail>(patient ? `/clinic/patients/${patient.id}` : '/clinic/patients', {
        method: patient ? 'PATCH' : 'POST', clinicId, body: patient ? changedValues(dirtyFields, values) : blankToNull(values),
      })
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'patients'] })
      toast.success(patient ? 'Patient saved' : 'Patient added')
      onDone(saved)
    } catch (error) { showApiError(form, error) }
  })
  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{patient ? `Edit ${patient.fullName}` : 'Add patient'}</DialogTitle>
        <DialogDescription>The phone number is stored encrypted. Every look at a patient’s record is logged.</DialogDescription>
      </DialogHeader>
      <FormError form={form} />
      <TextField form={form} name="fullName" label="Full name" autoComplete="off" />
      <TextField form={form} name="phone" label="Phone (optional)" type="tel" autoComplete="off" />
      <CheckboxField form={form} name="isMinor" label="Under 18" hint="A parent or guardian then has to give consent." />
      <DialogFooter><SubmitButton form={form} busy="Saving…">{patient ? 'Save patient' : 'Add patient'}</SubmitButton></DialogFooter>
    </form>
  )
}

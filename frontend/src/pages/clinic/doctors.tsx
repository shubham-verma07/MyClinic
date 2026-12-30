import { zodResolver } from '@hookform/resolvers/zod'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import * as m from 'motion/react-m'
import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { useFieldArray, useForm } from 'react-hook-form'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'
import { AddButton, Chip, Empty, EmptyState, Filter, LinkDialog, Loaded, PageHeader, Pager, Panel, SearchBox, Status, type IssuedLink } from '@/components/common'
import { DoctorForm } from '@/components/doctor-form'
import { DoctorPhoto } from '@/components/doctor-photo'
import { CheckboxField, FormError, SelectField, SubmitButton, TextField } from '@/components/form'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api, query } from '@/lib/api'
import { showApiError } from '@/lib/forms'
import { listItem } from '@/lib/motion'
import { NOW_LABELS, NOW_TONES, rulesQuery, scheduleChanged } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import type { Doctor, Page, SchedulingRules } from '@/lib/types'
import { branchesQuery } from './branches'


export function DoctorsPage() {
  const clinic = useClinic()
  const clinicId = clinic.id
  const [search, setSearch] = useState('')
  const [specialization, setSpecialization] = useState('')
  const [branchId, setBranchId] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<'doctor' | 'rules' | null>(useSearchParams()[0].has('add') ? 'doctor' : null)
  const [issued, setIssued] = useState<IssuedLink | null>(null)
  const branches = useQuery(branchesQuery(clinicId))
  const doctors = useQuery({
    queryKey: ['clinic', clinicId, 'doctors', search, specialization, branchId, status, page],
    queryFn: () => api<Page<Doctor> & { specializations: string[] }>(`/doctors${query({ search, specialization, branchId, status, page })}`, { clinicId }),
    placeholderData: keepPreviousData,
  })
  const filter = (set: (v: string) => void) => (v: string) => { set(v); setPage(1) }
  const isFiltered = Boolean(search || specialization || branchId || status)

  return (
    <>
      <PageHeader title="Doctors" art="doctor">
        {clinic.can('clinic:update') && <Button variant="outline" onClick={() => setOpen('rules')}>Scheduling rules</Button>}
        {clinic.can('doctor:manage') && <AddButton label="Add Doctor" onClick={() => setOpen('doctor')} />}
      </PageHeader>
      <div className="mb-4 flex flex-wrap gap-3">
        <SearchBox label="Search by name, email or number" onSearch={filter(setSearch)} />
        <Filter label="Specialization" all="All specializations" options={Object.fromEntries((doctors.data?.specializations ?? []).map((s) => [s, s]))} value={specialization} onChange={filter(setSpecialization)} />
        <Filter label="Branch" all="All branches" options={Object.fromEntries((branches.data ?? []).map((b) => [b.id, b.name]))} value={branchId} onChange={filter(setBranchId)} />
        <Filter label="Status" all="All statuses" options={{ ACTIVE: 'Taking appointments', INACTIVE: 'Not taking appointments' }} value={status} onChange={filter(setStatus)} />
      </div>
      <Panel>
        <Loaded query={doctors}>
          {(data) => data.items.length === 0 ? (
            isFiltered ? <Empty>No doctor matches these filters.</Empty>
              : <EmptyState art="doctor" title="No doctors yet" action={clinic.can('doctor:manage') && <AddButton label="Add Doctor" onClick={() => setOpen('doctor')} />}>After that, set the weekly hours in which they see patients.</EmptyState>
          ) : (
            <>
              <ul className="divide-y">
                {data.items.map((d) => (
                  <m.li key={d.id} {...listItem} className="group relative flex items-start gap-4 px-5 py-4 transition-colors hover:bg-accent/40">
                    <div className="transition-transform duration-200 group-hover:scale-105">
                      <DoctorPhoto clinicId={clinicId} doctor={d} />
                    </div>
                    <div className="min-w-0 grow">
                      <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
                        <Link to={d.id} className="outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset">{d.displayName}</Link>
                        <Chip tone={NOW_TONES[d.availability]}>{NOW_LABELS[d.availability]}</Chip>
                        {d.access !== 'ACTIVE' && <Status value={d.access} />}
                      </h2>
                      <p>{[d.specialization, d.qualification].filter(Boolean).join(', ') || 'No specialization yet'}</p>
                      <p className="text-muted-foreground">{d.branches.map((b) => b.name).join(', ') || 'No branch yet'}</p>
                    </div>
                  </m.li>
                ))}
              </ul>
              <Pager data={data} onPage={setPage} />
            </>
          )}
        </Loaded>
      </Panel>
      <Dialog open={open !== null} onOpenChange={(isOpen) => { if (!isOpen) setOpen(null) }}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
          {open === 'doctor' && <DoctorForm clinicId={clinicId} doctor={null} onDone={(_, link) => { setOpen(null); setIssued(link); void scheduleChanged(clinicId) }} />}
          {open === 'rules' && <RulesDialog clinicId={clinicId} onDone={() => setOpen(null)} />}
        </DialogContent>
      </Dialog>
      <LinkDialog issued={issued} onClose={() => setIssued(null)} />
    </>
  )
}

const SELF_SERVICE = { APPROVAL: 'Doctors ask, an admin decides', DIRECT: 'Doctors decide themselves', NONE: 'Only admins, doctors cannot ask' }
const RESCHEDULE_POLICY = {
  APPROVAL: 'Needs approval before moving',
  DIRECT: 'Moves immediately without approval',
  NONE: 'Only admins can reschedule',
}
const SELF = ['APPROVAL', 'DIRECT', 'NONE'] as const

const wholeNumberInRange = (min: number, max: number, unit: string) =>
  z.string()
    .regex(/^\d+$/, `Enter whole ${unit}.`)
    .refine((v) => Number(v) >= min && Number(v) <= max, `Enter ${min} to ${max} ${unit}.`)

const appointmentTypeSchema = z.object({
  code: z.string()
    .trim()
    .min(1, 'Enter a code.')
    .max(60, 'Use at most 60 characters.')
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'Use letters, digits, hyphens or underscores.'),
  label: z.string().trim().min(1, 'Enter a label.').max(100, 'Use at most 100 characters.'),
  durationMinutes: wholeNumberInRange(5, 240, 'minutes'),
})

const rulesSchema = z.object({
  doctorSchedule: z.enum(SELF),
  doctorLeave: z.enum(SELF),
  halfDayTime: z.string().regex(/^\d\d:\d\d$/, 'Enter a time.').refine((v) => v !== '00:00', 'Choose a time during the day.'),
  allowDuplicateRegistration: z.boolean(),
  approvalExpiryMinutes: wholeNumberInRange(5, 1440, 'minutes'),
  reschedulePolicy: z.enum(SELF),
  maxReschedulesPerAppointment: wholeNumberInRange(0, 20, 'times'),
  patientCancelCutoffMinutes: wholeNumberInRange(0, 10080, 'minutes'),
  requireCancelReason: z.boolean(),
  requireApprovalForStaff: z.boolean(),
  requireApprovalForExternal: z.boolean(),
  appointmentTypes: z.array(appointmentTypeSchema).max(50, 'At most 50 appointment types.').superRefine((items, ctx) => {
    const seen = new Set<string>()
    items.forEach((item, index) => {
      const normalized = item.code.trim().toLowerCase()
      if (!normalized) return
      if (seen.has(normalized)) {
        ctx.addIssue({ code: 'custom', path: [index, 'code'], message: 'Code must be unique.' })
      }
      seen.add(normalized)
    })
  }),
})

export function RulesDialog({ clinicId, onDone }: { clinicId: string; onDone: () => void }) {
  const rules = useQuery({ ...rulesQuery(clinicId), staleTime: 0 })
  return (
    <>
      <DialogHeader>
        <DialogTitle>Scheduling rules</DialogTitle>
        <DialogDescription>They apply to every doctor of this clinic.</DialogDescription>
      </DialogHeader>
      <Loaded query={rules}>{(data) => <RulesForm clinicId={clinicId} rules={data} onDone={onDone} />}</Loaded>
    </>
  )
}

function RulesForm({ clinicId, rules, onDone }: { clinicId: string; rules: SchedulingRules; onDone: () => void }) {
  const form = useForm({
    resolver: zodResolver(rulesSchema),
    defaultValues: {
      doctorSchedule: rules.doctorSchedule,
      doctorLeave: rules.doctorLeave,
      halfDayTime: rules.halfDayTime,
      allowDuplicateRegistration: rules.allowDuplicateRegistration,
      approvalExpiryMinutes: String(rules.approvalExpiryMinutes ?? 15),
      reschedulePolicy: rules.reschedulePolicy ?? 'APPROVAL',
      maxReschedulesPerAppointment: String(rules.maxReschedulesPerAppointment ?? 3),
      patientCancelCutoffMinutes: String(rules.patientCancelCutoffMinutes ?? 60),
      requireCancelReason: rules.requireCancelReason ?? false,
      requireApprovalForStaff: rules.requireApprovalForStaff ?? true,
      requireApprovalForExternal: rules.requireApprovalForExternal ?? true,
      appointmentTypes: (rules.appointmentTypes ?? []).map((t) => ({
        code: t.code,
        label: t.label,
        durationMinutes: String(t.durationMinutes),
      })),
    },
  })
  const types = useFieldArray({ control: form.control, name: 'appointmentTypes' })

  const submit = form.handleSubmit(async (v) => {
    const body = {
      doctorSchedule: v.doctorSchedule,
      doctorLeave: v.doctorLeave,
      halfDayTime: v.halfDayTime,
      allowDuplicateRegistration: v.allowDuplicateRegistration,
      approvalExpiryMinutes: Number(v.approvalExpiryMinutes),
      reschedulePolicy: v.reschedulePolicy,
      maxReschedulesPerAppointment: Number(v.maxReschedulesPerAppointment),
      patientCancelCutoffMinutes: Number(v.patientCancelCutoffMinutes),
      requireCancelReason: v.requireCancelReason,
      requireApprovalForStaff: v.requireApprovalForStaff,
      requireApprovalForExternal: v.requireApprovalForExternal,
      appointmentTypes: v.appointmentTypes.map((t) => ({
        code: t.code.trim(),
        label: t.label.trim(),
        durationMinutes: Number(t.durationMinutes),
      })),
    }
    try {
      await api('/scheduling-settings', { method: 'PATCH', clinicId, body })
      await scheduleChanged(clinicId)
      toast.success('Scheduling rules saved')
      onDone()
    } catch (error) { showApiError(form, error) }
  })
  return (
    <form onSubmit={submit} noValidate className="grid gap-5">
      <FormError form={form} />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField form={form} name="doctorSchedule" label="Working hours" options={SELF_SERVICE} />
        <SelectField form={form} name="doctorLeave" label="Leave" options={SELF_SERVICE} />
        <TextField form={form} name="halfDayTime" label="Half a day ends at" type="time" hint="The second half starts then. Existing leave keeps its times." />
        <div className="self-end">
          <CheckboxField form={form} name="allowDuplicateRegistration" label="Two doctors may have the same registration number" />
        </div>
      </div>

      <fieldset className="grid gap-4 border-t pt-4">
        <legend className="pr-2 font-heading text-base font-semibold">Appointment booking</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField form={form} name="approvalExpiryMinutes" label="Approval expires after (minutes)" inputMode="numeric" hint="5 to 1440 minutes." />
          <SelectField form={form} name="reschedulePolicy" label="Reschedule policy" options={RESCHEDULE_POLICY} />
          <TextField form={form} name="maxReschedulesPerAppointment" label="Max reschedules per appointment" inputMode="numeric" hint="0 to 20 times." />
          <TextField form={form} name="patientCancelCutoffMinutes" label="Patient cancel cutoff (minutes)" inputMode="numeric" hint="Before start time (0 to 10080)." />
        </div>
        <div className="grid gap-1">
          <CheckboxField form={form} name="requireCancelReason" label="Require a cancellation reason on WhatsApp self-service" />
          <CheckboxField form={form} name="requireApprovalForStaff" label="Staff-booked appointments wait for approval" />
          <CheckboxField form={form} name="requireApprovalForExternal" label="External bookings (WhatsApp, online) wait for approval" />
        </div>
      </fieldset>

      <fieldset className="grid gap-3 border-t pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <legend className="font-heading text-base font-semibold">Appointment types</legend>
          <Button
            type="button" variant="outline" size="sm"
            disabled={types.fields.length >= 50}
            onClick={() => types.append({ code: '', label: '', durationMinutes: '15' })}
          >
            <Plus className="size-4" />Add type
          </Button>
        </div>
        {types.fields.length === 0 ? (
          <p className="text-sm text-muted-foreground">No custom appointment types yet. Bookings use the doctor&apos;s default duration.</p>
        ) : (
          <div className="grid gap-3">
            {types.fields.map((field, index) => (
              <div key={field.id} className="grid items-start gap-2 rounded-lg border bg-muted/40 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_7rem_auto]">
                <TextField form={form} name={`appointmentTypes.${index}.code`} label="Code" placeholder="CONSULT" autoComplete="off" />
                <TextField form={form} name={`appointmentTypes.${index}.label`} label="Label" placeholder="Consultation" autoComplete="off" />
                <TextField form={form} name={`appointmentTypes.${index}.durationMinutes`} label="Minutes" inputMode="numeric" autoComplete="off" />
                <Button
                  type="button" variant="ghost" size="icon"
                  className="mt-6 text-muted-foreground hover:text-destructive"
                  aria-label={`Remove appointment type ${index + 1}`}
                  onClick={() => types.remove(index)}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </fieldset>

      <DialogFooter><SubmitButton form={form} busy="Saving…">Save rules</SubmitButton></DialogFooter>
    </form>
  )
}

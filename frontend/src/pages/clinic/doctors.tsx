import { zodResolver } from '@hookform/resolvers/zod'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'
import { Chip, Empty, EmptyState, Filter, LinkDialog, Loaded, PageHeader, Pager, Panel, SearchBox, Status, type IssuedLink } from '@/components/common'
import { DoctorForm } from '@/components/doctor-form'
import { DoctorPhoto } from '@/components/doctor-photo'
import { CheckboxField, FormError, SelectField, SubmitButton, TextField } from '@/components/form'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api, query } from '@/lib/api'
import { showApiError } from '@/lib/forms'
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
        {clinic.can('doctor:manage') && <Button onClick={() => setOpen('doctor')}>Add doctor</Button>}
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
              : <EmptyState art="doctor" title="No doctors yet" action={clinic.can('doctor:manage') && <Button onClick={() => setOpen('doctor')}>Add the first doctor</Button>}>After that, set the weekly hours in which they see patients.</EmptyState>
          ) : (
            <>
              <ul className="divide-y">
                {data.items.map((d) => (
                  <li key={d.id} className="relative flex items-start gap-4 px-5 py-4 hover:bg-muted">
                    <DoctorPhoto clinicId={clinicId} doctor={d} />
                    <div className="min-w-0 grow">
                      <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
                        <Link to={d.id} className="outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset">{d.displayName}</Link>
                        <Chip tone={NOW_TONES[d.availability]}>{NOW_LABELS[d.availability]}</Chip>
                        {d.access !== 'ACTIVE' && <Status value={d.access} />}
                      </h2>
                      <p>{[d.specialization, d.qualification].filter(Boolean).join(', ') || 'No specialization yet'}</p>
                      <p className="text-muted-foreground">{d.branches.map((b) => b.name).join(', ') || 'No branch yet'}</p>
                    </div>
                  </li>
                ))}
              </ul>
              <Pager data={data} onPage={setPage} />
            </>
          )}
        </Loaded>
      </Panel>
      <Dialog open={open !== null} onOpenChange={(isOpen) => { if (!isOpen) setOpen(null) }}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
          {open === 'doctor' && <DoctorForm clinicId={clinicId} doctor={null} onDone={(_, link) => { setOpen(null); setIssued(link); void scheduleChanged(clinicId) }} />}
          {open === 'rules' && <RulesDialog clinicId={clinicId} onDone={() => setOpen(null)} />}
        </DialogContent>
      </Dialog>
      <LinkDialog issued={issued} onClose={() => setIssued(null)} />
    </>
  )
}

const SELF_SERVICE = { APPROVAL: 'Doctors ask, an admin decides', DIRECT: 'Doctors decide themselves', NONE: 'Only admins, doctors cannot ask' }
const SELF = ['APPROVAL', 'DIRECT', 'NONE'] as const
const rulesSchema = z.object({
  doctorSchedule: z.enum(SELF), doctorLeave: z.enum(SELF), halfDayTime: z.string().regex(/^\d\d:\d\d$/, 'Enter a time.').refine((v) => v !== '00:00', 'Choose a time during the day.'),
  allowDuplicateRegistration: z.boolean(),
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
  const form = useForm({ resolver: zodResolver(rulesSchema), defaultValues: rules })
  const submit = form.handleSubmit(async (body) => {
    try {
      await api('/scheduling-settings', { method: 'PATCH', clinicId, body })
      await scheduleChanged(clinicId)
      toast.success('Scheduling rules saved')
      onDone()
    } catch (error) { showApiError(form, error) }
  })
  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <FormError form={form} />
      <SelectField form={form} name="doctorSchedule" label="Working hours" options={SELF_SERVICE} />
      <SelectField form={form} name="doctorLeave" label="Leave" options={SELF_SERVICE} />
      <TextField form={form} name="halfDayTime" label="Half a day ends at" type="time" hint="The second half starts then. Existing leave keeps its times." />
      <CheckboxField form={form} name="allowDuplicateRegistration" label="Two doctors may have the same registration number" />
      <DialogFooter><SubmitButton form={form} busy="Saving…">Save rules</SubmitButton></DialogFooter>
    </form>
  )
}

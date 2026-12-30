import { zodResolver } from '@hookform/resolvers/zod'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'
import { AddButton, ConfirmButton, Empty, Filter, LinkDialog, Loaded, PageHeader, Pager, Panel, SearchBox, Status, type IssuedLink } from '@/components/common'
import { CheckboxField, CheckboxGroup, FormError, SubmitButton, TextField } from '@/components/form'
import { SidePanel } from '@/components/side-panel'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api, query } from '@/lib/api'
import { formatDate, formatPhone, listRoles, ROLE_LABELS, STATUS_LABELS } from '@/lib/format'
import { email, optionalText, phone, requiredText, showApiError } from '@/lib/forms'
import { queryClient, refreshSession, useClinic } from '@/lib/session'
import { ROLES, type OneTimeLink, type Page, type Role, type Staff } from '@/lib/types'
import { branchesQuery } from './branches'

export function StaffPage() {
  const clinic = useClinic()
  const clinicId = clinic.id
  const [params, setParams] = useSearchParams()
  const status = params.get('status') ?? ''
  const [search, setSearch] = useState('')
  const [role, setRole] = useState('')
  const [page, setPage] = useState(1)
  const [editing, setEditing] = useState<Staff | 'new' | null>(params.has('add') ? 'new' : null)
  const [viewing, setViewing] = useState<Staff | null>(null)
  const [issued, setIssued] = useState<IssuedLink | null>(null)
  const canManage = clinic.can('staff:manage')
  const staff = useQuery({
    queryKey: ['clinic', clinicId, 'staff', search, role, status, page],
    queryFn: () => api<Page<Staff>>(`/clinic/staff${query({ search, role, status, page })}`, { clinicId }),
    placeholderData: keepPreviousData,
  })

  async function changed() {
    void queryClient.invalidateQueries({ queryKey: ['audit', clinicId] })
    void refreshSession() // admins can change their own roles
    await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId] })
  }
  const setAccess = async (s: Staff, action: 'disable' | 'enable') => {
    await api(`/clinic/staff/${s.id}/${action}`, { method: 'POST', clinicId })
    await changed()
  }
  async function renew(s: Staff) {
    try {
      setIssued({ kind: 'invitation', person: s.displayName, link: await api<OneTimeLink>(`/clinic/staff/${s.id}/invitation`, { method: 'POST', clinicId }) })
      await changed()
    } catch (error) { toast.error((error as Error).message) }
  }

  return (
    <>
      <PageHeader title="Staff" art="staff">{canManage && <AddButton label="Add Staff" onClick={() => setEditing('new')} />}</PageHeader>
      <div className="mb-4 flex flex-wrap gap-3">
        <SearchBox label="Search by name or email" onSearch={(text) => { setSearch(text); setPage(1) }} />
        <Filter label="Role" all="All roles" options={ROLE_LABELS} value={role} onChange={(v) => { setRole(v); setPage(1) }} />
        <Filter label="Status" all="All statuses" options={STATUS_LABELS} value={status} onChange={(v) => { setParams(v ? { status: v } : {}, { replace: true }); setPage(1) }} />
      </div>
      <Panel>
        <Loaded query={staff}>
          {(data) => data.items.length === 0 ? <Empty>Nobody matches these filters.</Empty> : (
            <>
              <ul className="divide-y">
                {data.items.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4 transition-colors hover:bg-accent/35">
                    <div className="flex min-w-0 basis-72 grow items-start gap-3.5">
                      <Avatar name={s.displayName} size="lg" tone={s.roles.includes('CLINIC_ADMIN') ? 'navy' : s.roles.includes('DOCTOR') ? 'teal' : 'sage'} />
                      <div className="min-w-0">
                        <h2 className="flex flex-wrap items-center gap-2 font-heading text-base font-bold"><button type="button" onClick={() => setViewing(s)} className="cursor-pointer rounded text-left underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50">{s.displayName}</button> <Status value={s.status} /></h2>
                        <p className="text-sm">{listRoles(s.roles)}{s.doctorProfile?.specialization && `, ${s.doctorProfile.specialization}`}</p>
                        <p className="text-xs break-words text-muted-foreground">{[s.email, formatPhone(s.phone)].filter(Boolean).join(' · ')}</p>
                        {s.branches.length > 0 && <p className="mt-0.5 text-xs text-muted-foreground">{s.branches.map((b) => b.name).join(', ')}</p>}
                      </div>
                    </div>
                    {canManage && (
                      <div className="flex flex-wrap gap-2">
                        {s.status === 'INVITED' && <Button variant="outline" onClick={() => renew(s)}>New invitation link</Button>}
                        <Button variant="outline" aria-label={`Edit ${s.displayName}`} onClick={() => setEditing(s)}>Edit</Button>
                        {s.status === 'DISABLED' ? (
                          <ConfirmButton
                            key="restore" label="Restore access" confirm="Restore access" done="Access restored" title={`Restore access for ${s.displayName}?`}
                            description={s.joinedAt ? 'They can open this clinic again immediately.' : 'They go back to invited. Make a new invitation link for them afterwards.'}
                            action={() => setAccess(s, 'enable')}
                          />
                        ) : (
                          <ConfirmButton
                            key="remove" destructive label="Remove access" confirm="Remove access" done="Access removed" title={`Remove access for ${s.displayName}?`}
                            description="They can no longer open this clinic. Their record stays, and other clinics they work at are not affected."
                            action={() => setAccess(s, 'disable')}
                          />
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              <Pager data={data} onPage={setPage} />
            </>
          )}
        </Loaded>
      </Panel>
      <StaffPanel staff={viewing} onClose={() => setViewing(null)} />
      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open) setEditing(null) }}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
          {editing && (
            <StaffForm
              clinicId={clinicId} staff={editing === 'new' ? null : editing}
              onDone={async (link) => { setEditing(null); setIssued(link); await changed() }}
            />
          )}
        </DialogContent>
      </Dialog>
      <LinkDialog issued={issued} onClose={() => setIssued(null)} />
    </>
  )
}

/** What a role opens, in the words of the menu. The API decides (backend/src/common/permissions.ts); keep them in step. */
const ROLE_RIGHTS: Record<Role, string> = {
  CLINIC_ADMIN: 'Everything in this clinic, including staff, branches, appointments and settings',
  DOCTOR: 'Own schedule, leave and appointments. Sees patients, branches and staff',
  RECEPTIONIST: 'Adds and changes patients and appointments. Sees doctors, the calendar, branches and staff',
}

function StaffPanel({ staff: s, onClose }: { staff: Staff | null; onClose: () => void }) {
  const clinic = useClinic()
  const facts: [string, ReactNode][] = s ? [
    ['Status', <Status key="s" value={s.status} />], ['Email', s.email], ['Phone', formatPhone(s.phone) ?? 'Not given'], ['Joined', s.joinedAt ? formatDate(s.joinedAt, clinic.timezone) : 'Not yet'],
    ['Branches', s.branches.map((b) => b.name).join(', ') || 'None assigned'], ...(s.doctorProfile?.specialization ? [['Specialization', s.doctorProfile.specialization] as [string, ReactNode]] : []),
  ] : []
  return (
    <SidePanel open={s !== null} onClose={onClose} title={s?.displayName ?? ''} description={s ? listRoles(s.roles) : undefined}>
      {s && (
        <div className="grid gap-6">
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5">{facts.map(([label, value]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-words">{value}</dd></div>)}</dl>
          <section>
            <h3 className="text-lg font-bold">What they can do</h3>
            <ul className="divide-y">
              {s.roles.map((r) => <li key={r} className="py-2.5"><span className="block font-medium">{ROLE_LABELS[r]}</span><span className="text-muted-foreground">{ROLE_RIGHTS[r]}</span></li>)}
              {s.managesSchedules && <li className="py-2.5"><span className="block font-medium">Schedules</span><span className="text-muted-foreground">Changes doctors’ hours and enters their leave</span></li>}
              {s.approvesAppointments && <li className="py-2.5"><span className="block font-medium">Appointment approvals</span><span className="text-muted-foreground">Approves, rejects, or suggests alternatives for appointments</span></li>}
            </ul>
          </section>
        </div>
      )}
    </SidePanel>
  )
}

const schema = z.object({
  email,
  displayName: requiredText('a name', 160),
  phone,
  roles: z.array(z.enum(ROLES)).min(1, 'Choose at least one role.'),
  branchIds: z.array(z.string()),
  managesSchedules: z.boolean(),
  approvesAppointments: z.boolean(),
  specialization: optionalText(120),
  registrationNumber: optionalText(60),
  consultationMinutes: z.string().regex(/^\d+$/, 'Enter whole minutes.').refine((v) => Number(v) >= 5 && Number(v) <= 240, 'Enter 5 to 240 minutes.'),
})

function StaffForm({ clinicId, staff, onDone }: { clinicId: string; staff: Staff | null; onDone: (link: IssuedLink | null) => void }) {
  const branches = useQuery(branchesQuery(clinicId))
  const doctor = staff?.doctorProfile
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      email: staff?.email ?? '', displayName: staff?.displayName ?? '', phone: staff?.phone ?? '', roles: staff?.roles ?? ([] as Role[]),
      branchIds: staff?.branches.map((b) => b.id) ?? [], managesSchedules: staff?.managesSchedules ?? false, approvesAppointments: staff?.approvesAppointments ?? false, specialization: doctor?.specialization ?? '',
      registrationNumber: doctor?.registrationNumber ?? '', consultationMinutes: String(doctor?.consultationMinutes ?? 15),
    },
  })
  const roles = form.watch('roles')
  const isDoctor = roles.includes('DOCTOR')

  const { dirtyFields: dirty } = form.formState
  const submit = form.handleSubmit(async (v) => {
    const body = {
      displayName: v.displayName,
      phone: v.phone || null,
      roles: v.roles,
      branchIds: v.branchIds,
      managesSchedules: v.managesSchedules,
      approvesAppointments: v.approvesAppointments,
      doctorProfile: isDoctor
        ? { specialization: v.specialization || null, registrationNumber: v.registrationNumber || null, consultationMinutes: Number(v.consultationMinutes) }
        : undefined,
    }
    try {
      if (!staff) {
        const { invitation } = await api<{ invitation: OneTimeLink }>('/clinic/staff', { method: 'POST', clinicId, body: { ...body, email: v.email } })
        return onDone({ kind: 'invitation', person: v.displayName, link: invitation })
      }
      // Send what changed, so that the activity log names the right fields.
      const changes = {
        displayName: dirty.displayName ? body.displayName : undefined,
        phone: dirty.phone ? body.phone : undefined,
        roles: dirty.roles ? body.roles : undefined,
        branchIds: dirty.branchIds ? body.branchIds : undefined,
        managesSchedules: dirty.managesSchedules ? body.managesSchedules : undefined,
        approvesAppointments: dirty.approvesAppointments ? body.approvesAppointments : undefined,
        doctorProfile: dirty.specialization || dirty.registrationNumber || dirty.consultationMinutes ? body.doctorProfile : undefined,
      }
      if (Object.values(changes).some((c) => c !== undefined)) await api(`/clinic/staff/${staff.id}`, { method: 'PATCH', clinicId, body: changes })
      toast.success('Staff details saved')
      onDone(null)
    } catch (error) { showApiError(form, error) }
  })

  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{staff ? `Edit ${staff.displayName}` : 'Invite staff'}</DialogTitle>
        <DialogDescription>{staff ? staff.email : 'You get a one-time link to send them. They choose their own password.'}</DialogDescription>
      </DialogHeader>
      <FormError form={form} />
      {!staff && <TextField form={form} name="email" label="Email" type="email" autoComplete="off" />}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField form={form} name="displayName" label="Name" autoComplete="off" />
        <TextField form={form} name="phone" label="Phone (optional)" type="tel" autoComplete="off" />
      </div>
      <CheckboxGroup form={form} name="roles" label="Roles" options={ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] }))} />
      {roles.includes('RECEPTIONIST') && !roles.includes('CLINIC_ADMIN') && (
        <div className="grid gap-1">
          <CheckboxField form={form} name="managesSchedules" label="May change doctors' hours and enter their leave" hint="Without this, receptionists only see them." />
          <CheckboxField form={form} name="approvesAppointments" label="May approve or reject appointments" hint="Without this, receptionists can book and manage appointments but cannot approve or reject them." />
        </div>
      )}
      {isDoctor && (
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField form={form} name="specialization" label="Specialization (optional)" autoComplete="off" />
          <TextField form={form} name="registrationNumber" label="Medical registration no. (optional)" autoComplete="off" />
          <TextField form={form} name="consultationMinutes" label="Minutes per consultation" inputMode="numeric" autoComplete="off" />
        </div>
      )}
      {branches.data && branches.data.length > 0 && (
        <CheckboxGroup
          form={form} name="branchIds" label="Branches"
          options={branches.data.map((b) => ({ value: b.id, label: b.isActive ? b.name : `${b.name} (closed)` }))}
        />
      )}
      <DialogFooter><SubmitButton form={form} busy="Saving…">{staff ? 'Save details' : 'Create invitation link'}</SubmitButton></DialogFooter>
    </form>
  )
}

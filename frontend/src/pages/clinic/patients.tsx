import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Chip, Empty, EmptyState, Filter, Loaded, PageHeader, Pager, Panel, SearchBox, StatusBadge } from '@/components/common'
import { PatientForm } from '@/components/patient-form'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { api, query } from '@/lib/api'
import { formatDate, initials } from '@/lib/format'
import { isPartOfNumber, patientSearch } from '@/lib/patients'
import { useClinic } from '@/lib/session'
import type { Page, Patient } from '@/lib/types'

const STATUS_OPTIONS = { active: 'Active', inactive: 'Inactive' }

export function PatientsPage() {
  const clinic = useClinic()
  const navigate = useNavigate()
  const [text, setText] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(false)
  const canManage = clinic.can('patient:manage')
  const filter = patientSearch(text)
  const isActive = status === 'active' ? 'true' : status === 'inactive' ? 'false' : undefined
  const hasFilters = Boolean(text || status)
  const patients = useQuery({
    queryKey: ['clinic', clinic.id, 'patients', filter, isActive ?? 'all', page], placeholderData: keepPreviousData,
    queryFn: () => api<Page<Patient>>(`/clinic/patients${query({ ...filter, isActive, page })}`, { clinicId: clinic.id }),
  })
  return (
    <>
      <PageHeader title="Patients" art="patient">{canManage && <Button onClick={() => setAdding(true)}>Add patient</Button>}</PageHeader>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <SearchBox label="Search by name or phone" onSearch={(t) => { setText(t); setPage(1) }} />
        <Filter
          label="Status"
          all="All statuses"
          options={STATUS_OPTIONS}
          value={status}
          onChange={(v) => { setStatus(v); setPage(1) }}
        />
        {isPartOfNumber(text) && <p role="status" className="text-sm text-muted-foreground">Enter the whole phone number to find it.</p>}
      </div>
      <Panel>
        <Loaded query={patients}>
          {(data) => data.items.length === 0 ? (
            hasFilters ? <Empty>No patient matches these filters.</Empty>
              : <EmptyState art="noPatients" title="No patients yet" action={canManage && <Button onClick={() => setAdding(true)}>Add the first patient</Button>}>Only staff of this clinic can see them.</EmptyState>
          ) : (
            <>
              <ul className="divide-y">
                {data.items.map((p) => {
                  const active = p.isActive !== false
                  return (
                    <li key={p.id} className="relative flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 transition-colors hover:bg-accent">
                      <span aria-hidden className="grid size-10 shrink-0 place-content-center rounded-full bg-ok font-semibold text-ok-foreground">{initials(p.fullName)}</span>
                      <span className="min-w-0 grow">
                        <Link to={p.id} className="font-semibold break-words outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset">{p.fullName}</Link>
                        <span className="block text-muted-foreground tabular-nums">{p.phone ?? 'No phone number'}</span>
                      </span>
                      <span className="flex flex-wrap items-center gap-2">
                        {p.isMinor && <Chip tone="bg-secondary">Under 18</Chip>}
                        <StatusBadge tone={active ? 'good' : 'off'}>{active ? 'Active' : 'Inactive'}</StatusBadge>
                      </span>
                      <span className="text-sm text-muted-foreground max-sm:hidden">Added {formatDate(p.createdAt, clinic.timezone)}</span>
                    </li>
                  )
                })}
              </ul>
              <Pager data={data} onPage={setPage} />
            </>
          )}
        </Loaded>
      </Panel>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">{adding && <PatientForm clinicId={clinic.id} patient={null} onDone={(p) => navigate(p.id)} />}</DialogContent>
      </Dialog>
    </>
  )
}

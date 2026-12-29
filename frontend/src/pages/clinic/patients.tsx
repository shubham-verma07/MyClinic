import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Plus, X } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Chip, Empty, EmptyState, Filter, Loaded, PageHeader, Pager, Panel, SearchBox, StatusBadge } from '@/components/common'
import { PatientForm } from '@/components/patient-form'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs } from '@/components/ui/tabs'
import { api, query } from '@/lib/api'
import { formatDate } from '@/lib/format'
import { isPartOfNumber, patientSearch } from '@/lib/patients'
import { useClinic } from '@/lib/session'
import type { Page, Patient, PatientRegistrationSource } from '@/lib/types'
import { cn } from '@/lib/utils'

const STATUS_OPTIONS = { active: 'Active', inactive: 'Inactive' }
const SOURCE_OPTIONS = { WHATSAPP: 'WhatsApp', MANUAL: 'Manual', ONLINE: 'Online', IMPORT: 'Import' }
const VERIFIED_OPTIONS = { verified: 'Verified', unverified: 'Unverified' }

const SOURCE_LABELS: Record<PatientRegistrationSource, string> = {
  MANUAL: 'Manual',
  WHATSAPP: 'WhatsApp',
  ONLINE: 'Online',
  IMPORT: 'Import',
}

export function PatientsPage() {
  const clinic = useClinic()
  const navigate = useNavigate()
  const [text, setText] = useState('')
  const [status, setStatus] = useState('')
  const [source, setSource] = useState('')
  const [verification, setVerification] = useState('')
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(false)
  const canManage = clinic.can('patient:manage')
  const filter = patientSearch(text)
  const isActive = status === 'active' ? 'true' : status === 'inactive' ? 'false' : undefined
  const isVerified = verification === 'verified' ? 'true' : verification === 'unverified' ? 'false' : undefined
  const hasFilters = Boolean(text || status || source || verification)
  const patients = useQuery({
    queryKey: ['clinic', clinic.id, 'patients', filter, isActive ?? 'all', source || 'all', isVerified ?? 'all', page],
    placeholderData: keepPreviousData,
    queryFn: () => api<Page<Patient>>(
      `/clinic/patients${query({
        ...filter,
        isActive,
        registrationSource: source || undefined,
        isVerified,
        page,
      })}`,
      { clinicId: clinic.id },
    ),
  })

  function applyQuickTab(nextSource: string, nextVerification: string) {
    setSource(nextSource)
    setVerification(nextVerification)
    setPage(1)
  }

  return (
    <>
      <PageHeader
        title="Patients"
        note="Search by name or full phone number. Phone numbers remain masked in list views."
        art="patient"
      >
        {canManage && (
          <Button onClick={() => setAdding(true)}>
            <Plus aria-hidden />
            Add patient
          </Button>
        )}
      </PageHeader>

      <div className="mb-4">
        <Tabs
          value={`${source}:${verification}`}
          onChange={(val) => {
            const [s, v] = val.split(':')
            applyQuickTab(s ?? '', v ?? '')
          }}
          label="Patient quick filters"
          layoutGroup="patients-filter"
          items={[
            { value: ':', label: 'All patients' },
            { value: 'WHATSAPP:', label: 'WhatsApp' },
            { value: 'MANUAL:', label: 'Manual' },
            { value: ':verified', label: 'Verified' },
            { value: ':unverified', label: 'Unverified' },
          ]}
        />
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2.5">
        <SearchBox label="Search by name or phone" value={text} onSearch={(t) => { setText(t); setPage(1) }} />
        <Filter
          label="Source"
          all="All sources"
          options={SOURCE_OPTIONS}
          value={source}
          onChange={(v) => { setSource(v); setPage(1) }}
        />
        <Filter
          label="Verification"
          all="All verification"
          options={VERIFIED_OPTIONS}
          value={verification}
          onChange={(v) => { setVerification(v); setPage(1) }}
        />
        <Filter
          label="Status"
          all="All statuses"
          options={STATUS_OPTIONS}
          value={status}
          onChange={(v) => { setStatus(v); setPage(1) }}
        />
        {hasFilters && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setText('')
              setStatus('')
              setSource('')
              setVerification('')
              setPage(1)
            }}
          >
            <X aria-hidden />
            Clear filters
          </Button>
        )}
        {isPartOfNumber(text) && (
          <p role="status" className="text-xs text-muted-foreground">
            Enter the whole phone number to find it.
          </p>
        )}
      </div>

      <Panel className={cn('overflow-hidden', patients.isPlaceholderData && 'opacity-65 transition-opacity')}>
        <Loaded query={patients}>
          {(data) => data.items.length === 0 ? (
            hasFilters ? <Empty>No patient matches these filters.</Empty>
              : (
                <EmptyState
                  art="noPatients"
                  title="No patients yet"
                  action={canManage && <Button onClick={() => setAdding(true)}>Add the first patient</Button>}
                >
                  Only authorized staff of this clinic can view patient records.
                </EmptyState>
              )
          ) : (
            <>
              {/* Desktop table */}
              <div className="hidden overflow-x-auto md:block">
                <Table className="text-sm">
                  <TableHeader>
                    <TableRow className="bg-muted/45 hover:bg-muted/45">
                      <TableHead className="pl-5 text-xs font-semibold text-muted-foreground">Patient</TableHead>
                      <TableHead className="text-xs font-semibold text-muted-foreground">Phone</TableHead>
                      <TableHead className="text-xs font-semibold text-muted-foreground">Source</TableHead>
                      <TableHead className="text-xs font-semibold text-muted-foreground">Verification</TableHead>
                      <TableHead className="text-right text-xs font-semibold text-muted-foreground">Visits</TableHead>
                      <TableHead className="text-xs font-semibold text-muted-foreground">Last visit</TableHead>
                      <TableHead className="text-xs font-semibold text-muted-foreground">Status</TableHead>
                      <TableHead className="pr-5 text-xs font-semibold text-muted-foreground">Registered</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((p) => {
                      const active = p.isActive !== false
                      const regSource = p.registrationSource ?? 'MANUAL'
                      const verified = Boolean(p.isVerified)
                      return (
                        <TableRow key={p.id} className="relative transition-colors hover:bg-accent/45">
                          <TableCell className="pl-5">
                            <div className="flex items-center gap-3">
                              <Avatar name={p.fullName} size="md" tone={verified ? 'teal' : 'sage'} />
                              <div className="min-w-0">
                                <Link
                                  to={p.id}
                                  className="font-semibold text-foreground outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
                                >
                                  {p.fullName}
                                </Link>
                                {p.isMinor && <Chip tone="bg-secondary ml-2 text-secondary-foreground">Under 18</Chip>}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                            {p.phone ?? '—'}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <Chip tone={regSource === 'WHATSAPP' ? 'bg-ok text-ok-foreground' : 'bg-secondary text-secondary-foreground'}>
                              {SOURCE_LABELS[regSource]}
                            </Chip>
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <StatusBadge tone={verified ? 'good' : 'waiting'}>
                              {verified ? 'Verified' : 'Unverified'}
                            </StatusBadge>
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">{p.totalAppointments ?? 0}</TableCell>
                          <TableCell className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                            {p.lastAppointmentAt ? formatDate(p.lastAppointmentAt, clinic.timezone) : '—'}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <StatusBadge tone={active ? 'good' : 'off'}>{active ? 'Active' : 'Inactive'}</StatusBadge>
                          </TableCell>
                          <TableCell className="pr-5 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                            {formatDate(p.createdAt, clinic.timezone)}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>

              {/* Mobile card rows (zero horizontal scroll at 360px) */}
              <ul className="divide-y divide-border md:hidden" aria-label="Patients">
                {data.items.map((p) => {
                  const active = p.isActive !== false
                  const regSource = p.registrationSource ?? 'MANUAL'
                  const verified = Boolean(p.isVerified)
                  return (
                    <li key={p.id} className="relative p-4 transition-colors hover:bg-accent/40">
                      <div className="flex items-start gap-3">
                        <Avatar name={p.fullName} size="md" tone={verified ? 'teal' : 'sage'} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <Link
                              to={p.id}
                              className="truncate font-semibold text-foreground outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
                            >
                              {p.fullName}
                            </Link>
                            <span className="font-mono text-xs text-muted-foreground tabular-nums">{p.phone ?? '—'}</span>
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            <Chip tone={regSource === 'WHATSAPP' ? 'bg-ok text-ok-foreground' : 'bg-secondary text-secondary-foreground'}>
                              {SOURCE_LABELS[regSource]}
                            </Chip>
                            <StatusBadge tone={verified ? 'good' : 'waiting'}>
                              {verified ? 'Verified' : 'Unverified'}
                            </StatusBadge>
                            {!active && <StatusBadge tone="off">Inactive</StatusBadge>}
                            {p.isMinor && <Chip tone="bg-secondary text-secondary-foreground">Under 18</Chip>}
                          </div>
                          <p className="mt-1.5 text-xs text-muted-foreground tabular-nums">
                            {p.totalAppointments ?? 0} visits
                            {p.lastAppointmentAt ? ` · Last ${formatDate(p.lastAppointmentAt, clinic.timezone)}` : ''}
                            {` · Added ${formatDate(p.createdAt, clinic.timezone)}`}
                          </p>
                        </div>
                      </div>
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
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
          {adding && <PatientForm clinicId={clinic.id} patient={null} onDone={(p) => navigate(p.id)} />}
        </DialogContent>
      </Dialog>
    </>
  )
}

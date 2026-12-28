import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { GitMerge } from 'lucide-react'
import { useState, type KeyboardEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { MergePatientDialog } from '@/components/appointment-dialogs'
import { ConfirmButton, Empty, Loaded, PageHeader, Pager, Panel, Section, StatusBadge } from '@/components/common'
import { PatientForm } from '@/components/patient-form'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { api, query } from '@/lib/api'
import { APPOINTMENT_STATUS_LABELS, APPOINTMENT_STATUS_TONES } from '@/lib/appointments'
import { formatAddress, formatDate, formatDateTime, formatPhone } from '@/lib/format'
import { formatDay } from '@/lib/schedule'
import { queryClient, useClinic } from '@/lib/session'
import type {
  ConsentPurpose, Page, PatientAccess, PatientAppointment, PatientAppointmentBucket, PatientDetail, PatientGender,
} from '@/lib/types'
import { cn } from '@/lib/utils'

const PURPOSES: Record<ConsentPurpose, string> = {
  TREATMENT: 'Treatment', APPOINTMENT_MESSAGES: 'Messages about appointments', RECORD_SHARING: 'Sharing the record', MARKETING: 'News and offers',
}
const GENDER_LABELS: Record<PatientGender, string> = {
  FEMALE: 'Female',
  MALE: 'Male',
  OTHER: 'Other',
  PREFER_NOT_TO_SAY: 'Prefer not to say',
}
const ACCESS: Record<PatientAccess['action'], string> = {
  LIST: 'saw the name in a list', VIEW: 'opened the record', CREATE: 'added the patient', UPDATE: 'changed the record', EXPORT: 'exported the record', ERASE: 'erased the record', MERGE: 'merged the record',
}
type AppointmentTab = Exclude<PatientAppointmentBucket, 'all'>
const APPOINTMENT_TABS: { value: AppointmentTab; label: string; empty: string }[] = [
  { value: 'upcoming', label: 'Upcoming', empty: 'No upcoming appointments.' },
  { value: 'history', label: 'History', empty: 'No past appointments yet.' },
  { value: 'cancelled', label: 'Cancelled', empty: 'No cancelled or declined appointments.' },
]

export function PatientPage() {
  const clinic = useClinic()
  const navigate = useNavigate()
  const { patientId } = useParams()
  const [editing, setEditing] = useState(false)
  const [merging, setMerging] = useState(false)
  const canManage = clinic.can('patient:manage')
  const canMerge = clinic.can('patient:merge')
  const patient = useQuery({
    queryKey: ['clinic', clinic.id, 'patients', 'one', patientId],
    queryFn: () => api<PatientDetail>(`/clinic/patients/${patientId}`, { clinicId: clinic.id }),
  })

  async function setActive(id: string, isActive: boolean) {
    await api<PatientDetail>(`/clinic/patients/${id}`, {
      method: 'PATCH',
      clinicId: clinic.id,
      body: { isActive },
    })
    await queryClient.invalidateQueries({ queryKey: ['clinic', clinic.id, 'patients'] })
  }

  return (
    <>
      <Link to={`/c/${clinic.id}/patients`} className="mb-3 inline-block font-medium text-primary underline underline-offset-4 md:hidden">Back to patients</Link>
      <Loaded query={patient}>
        {(p) => {
          const isActive = p.isActive !== false
          const isEditable = !p.erasedAt && !p.mergedIntoId
          const address = formatAddress({
            addressLine: p.addressLine ?? null,
            city: p.city ?? null,
            state: p.state ?? null,
            postalCode: p.postalCode ?? null,
          })
          return (
            <>
              <PageHeader
                title={p.fullName}
                art="patient"
                note={
                  <span className="flex flex-wrap items-center gap-2">
                    <span>Patient since {formatDate(p.createdAt, clinic.timezone)}</span>
                    <StatusBadge tone={isActive ? 'good' : 'off'}>{isActive ? 'Active' : 'Inactive'}</StatusBadge>
                  </span>
                }
              >
                {canManage && isEditable && <Button variant="outline" onClick={() => setEditing(true)}>Edit patient</Button>}
                {canManage && isEditable && (
                  isActive ? (
                    <ConfirmButton
                      key="deactivate"
                      label="Deactivate"
                      title={`Deactivate ${p.fullName}?`}
                      description="Inactive patients stay in history but cannot be booked for new appointments until reactivated."
                      confirm="Deactivate patient"
                      done="Patient deactivated"
                      destructive
                      action={() => setActive(p.id, false)}
                    />
                  ) : (
                    <ConfirmButton
                      key="reactivate"
                      label="Reactivate"
                      title={`Reactivate ${p.fullName}?`}
                      description="This patient will be able to receive new appointments again."
                      confirm="Reactivate patient"
                      done="Patient reactivated"
                      action={() => setActive(p.id, true)}
                    />
                  )
                )}
                {canMerge && isEditable && (
                  <Button variant="outline" onClick={() => setMerging(true)}>
                    <GitMerge aria-hidden />
                    Merge duplicate
                  </Button>
                )}
              </PageHeader>
              {p.erasedAt && <p role="status" className="mb-6 rounded-lg bg-pending px-4 py-3 text-pending-foreground">The name and phone number were erased on {formatDate(p.erasedAt, clinic.timezone)}.</p>}
              {p.mergedIntoId && (
                <p role="status" className="mb-6 rounded-lg bg-pending px-4 py-3 text-pending-foreground">
                  This record was merged into{' '}
                  <Link to={`/c/${clinic.id}/patients/${p.mergedIntoId}`} className="font-semibold underline underline-offset-4">
                    the surviving patient record
                  </Link>
                  .
                </p>
              )}
              {(p.mergedFromIds?.length ?? 0) > 0 && !p.mergedIntoId && (
                <p role="status" className="mb-6 rounded-lg bg-ok px-4 py-3 text-sm text-ok-foreground">
                  {p.mergedFromIds!.length === 1
                    ? '1 duplicate patient record has been merged into this record.'
                    : `${p.mergedFromIds!.length} duplicate patient records have been merged into this record.`}
                </p>
              )}
              <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-x-14 gap-y-10 lg:grid-cols-2">
                <Section title="Profile & contact">
                  <dl className="divide-y">
                    <div className="flex justify-between gap-4 py-3"><dt className="text-muted-foreground">Status</dt><dd><StatusBadge tone={isActive ? 'good' : 'off'}>{isActive ? 'Active' : 'Inactive'}</StatusBadge></dd></div>
                    <div className="flex justify-between gap-4 py-3"><dt className="text-muted-foreground">Phone</dt><dd className="tabular-nums">{p.phone ? <a href={`tel:${p.phone}`} className="font-medium text-primary underline underline-offset-4">{formatPhone(p.phone)}</a> : 'Not given'}</dd></div>
                    <div className="flex justify-between gap-4 py-3"><dt className="text-muted-foreground">Email</dt><dd className="min-w-0 break-words text-right">{p.email ? <a href={`mailto:${p.email}`} className="font-medium text-primary underline underline-offset-4">{p.email}</a> : 'Not given'}</dd></div>
                    <div className="flex justify-between gap-4 py-3"><dt className="text-muted-foreground">Date of birth</dt><dd className="tabular-nums">{p.dateOfBirth ? formatDay(p.dateOfBirth, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Not given'}</dd></div>
                    <div className="flex justify-between gap-4 py-3"><dt className="text-muted-foreground">Gender</dt><dd>{p.gender ? GENDER_LABELS[p.gender] : 'Not given'}</dd></div>
                    <div className="flex justify-between gap-4 py-3"><dt className="text-muted-foreground">Age group</dt><dd>{p.isMinor ? 'Under 18' : 'Adult'}</dd></div>
                    <div className="flex justify-between gap-4 py-3"><dt className="text-muted-foreground">Address</dt><dd className="min-w-0 max-w-xs break-words text-right">{address || 'Not given'}</dd></div>
                  </dl>
                </Section>
                <Section title="Consent">
                  <dl className="divide-y">
                    {(Object.keys(PURPOSES) as ConsentPurpose[]).map((purpose) => {
                      const consent = p.consents.find((c) => c.purpose === purpose)
                      return (
                        <div key={purpose} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
                          <dt>{PURPOSES[purpose]}{consent && <span className="block text-sm text-muted-foreground">{consent.givenBy === 'GUARDIAN' ? 'By a guardian, ' : ''}{formatDate(consent.createdAt, clinic.timezone)}</span>}</dt>
                          <dd>{!consent ? <span className="text-muted-foreground">Not recorded</span> : consent.action === 'GRANTED' ? <StatusBadge tone="good">Given</StatusBadge> : <StatusBadge tone="off">Withdrawn</StatusBadge>}</dd>
                        </div>
                      )
                    })}
                  </dl>
                </Section>
                <PatientAppointments key={p.id} patientId={p.id} />
                {clinic.can('privacy:manage') && <AccessLog patientId={p.id} />}
              </div>
              <Dialog open={editing} onOpenChange={setEditing}>
                <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">{editing && <PatientForm clinicId={clinic.id} patient={p} onDone={() => setEditing(false)} />}</DialogContent>
              </Dialog>
              {canMerge && isEditable && (
                <MergePatientDialog
                  open={merging}
                  sourcePatient={{ id: p.id, fullName: p.fullName, phone: p.phone }}
                  onClose={() => setMerging(false)}
                  onMerged={(result) => navigate(`/c/${clinic.id}/patients/${result.targetPatientId}`)}
                />
              )}
            </>
          )
        }}
      </Loaded>
    </>
  )
}

function PatientAppointments({ patientId }: { patientId: string }) {
  const clinic = useClinic()
  const [bucket, setBucket] = useState<AppointmentTab>('upcoming')
  const [page, setPage] = useState(1)
  const activeTab = APPOINTMENT_TABS.find((t) => t.value === bucket) ?? APPOINTMENT_TABS[0]

  const appointments = useQuery({
    queryKey: ['clinic', clinic.id, 'patients', 'appointments', patientId, bucket, page],
    placeholderData: keepPreviousData,
    queryFn: () => api<Page<PatientAppointment>>(
      `/clinic/patients/${patientId}/appointments${query({ bucket, page, pageSize: 10 })}`,
      { clinicId: clinic.id },
    ),
  })

  function selectTab(next: AppointmentTab) {
    setBucket(next)
    setPage(1)
  }

  function handleTabKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    e.preventDefault()
    const offset = e.key === 'ArrowRight' ? 1 : -1
    const next = APPOINTMENT_TABS[(index + offset + APPOINTMENT_TABS.length) % APPOINTMENT_TABS.length]
    selectTab(next.value)
    document.getElementById(`patient-appts-tab-${next.value}`)?.focus()
  }

  return (
    <Section title="Appointments" className="lg:col-span-2">
      <div
        role="tablist"
        aria-label="Patient appointments"
        className="mt-4 mb-3 inline-flex rounded-lg border bg-card p-0.5"
      >
        {APPOINTMENT_TABS.map((tab, index) => {
          const selected = tab.value === bucket
          return (
            <Button
              key={tab.value}
              id={`patient-appts-tab-${tab.value}`}
              type="button"
              role="tab"
              size="sm"
              tabIndex={selected ? 0 : -1}
              aria-selected={selected}
              aria-controls={`patient-appts-panel-${tab.value}`}
              variant={selected ? 'default' : 'ghost'}
              onClick={() => selectTab(tab.value)}
              onKeyDown={(e) => handleTabKeyDown(e, index)}
            >
              {tab.label}
            </Button>
          )
        })}
      </div>
      <Panel
        className={cn(appointments.isPlaceholderData && 'opacity-60')}
      >
        <div
          id={`patient-appts-panel-${bucket}`}
          role="tabpanel"
          aria-labelledby={`patient-appts-tab-${bucket}`}
        >
          <Loaded query={appointments}>
            {(data) => data.items.length === 0 ? (
              <Empty>{activeTab.empty}</Empty>
            ) : (
              <>
                <ul className="divide-y">
                  {data.items.map((a) => (
                    <li key={a.id} className="relative flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-3 transition-colors hover:bg-accent">
                      <div className="min-w-0 grow">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <Link
                            to={`/c/${clinic.id}/appointments/${a.id}`}
                            className="font-semibold text-foreground outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
                          >
                            {formatDateTime(a.startsAt, clinic.timezone)}
                          </Link>
                          <span className="font-mono text-xs text-muted-foreground tabular-nums">{a.appointmentNumber}</span>
                        </div>
                        <p className="text-sm text-muted-foreground">
                          {a.doctor.displayName} · {a.branch.name}
                        </p>
                      </div>
                      <StatusBadge tone={APPOINTMENT_STATUS_TONES[a.status]}>
                        {APPOINTMENT_STATUS_LABELS[a.status]}
                      </StatusBadge>
                    </li>
                  ))}
                </ul>
                <Pager data={data} onPage={setPage} />
              </>
            )}
          </Loaded>
        </div>
      </Panel>
    </Section>
  )
}

function AccessLog({ patientId }: { patientId: string }) {
  const clinic = useClinic()
  const [page, setPage] = useState(1)
  const log = useQuery({
    queryKey: ['clinic', clinic.id, 'patients', 'access', patientId, page], placeholderData: keepPreviousData,
    queryFn: () => api<Page<PatientAccess>>(`/clinic/patients/${patientId}/access-log?pageSize=10&page=${page}`, { clinicId: clinic.id }),
  })
  return (
    <Section title="Who has seen this record" className="lg:col-span-2">
      <Loaded query={log}>
        {(data) => data.items.length === 0 ? <Empty>Nobody yet.</Empty> : (
          <>
            <ul className="divide-y">
              {data.items.map((a) => (
                <li key={a.id} className="flex flex-wrap justify-between gap-x-6 py-2.5"><span><span className="font-medium">{a.by ?? 'A former staff member'}</span> {ACCESS[a.action]}</span><time dateTime={a.createdAt} className="text-sm text-muted-foreground">{formatDateTime(a.createdAt, clinic.timezone)}</time></li>
              ))}
            </ul>
            <Pager data={data} onPage={setPage} />
          </>
        )}
      </Loaded>
    </Section>
  )
}

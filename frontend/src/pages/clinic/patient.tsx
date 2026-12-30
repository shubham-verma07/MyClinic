import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Download, GitMerge, History, MessageSquare, ShieldAlert, ShieldPlus } from 'lucide-react'
import { useState, type KeyboardEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import { MergePatientDialog } from '@/components/appointment-dialogs'
import { Chip, ConfirmButton, Empty, Figures, Loaded, PageHeader, Pager, Panel, Section, StatusBadge } from '@/components/common'
import { PatientForm } from '@/components/patient-form'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { api, query } from '@/lib/api'
import { APPOINTMENT_STATUS_LABELS, APPOINTMENT_STATUS_TONES } from '@/lib/appointments'
import { formatAddress, formatDate, formatDateTime, formatPhone } from '@/lib/format'
import { formatDay } from '@/lib/schedule'
import { queryClient, useClinic } from '@/lib/session'
import type { NotificationPreferenceItem } from '@/lib/notifications'
import type {
  ConsentAction, ConsentGiver, ConsentHistoryItem, ConsentMethod, ConsentPurpose, Page, PatientAccess,
  PatientAppointment, PatientAppointmentBucket, PatientCommunicationsResponse, PatientDetail, PatientExport,
  PatientGender, PatientRegistrationSource, PrivacyNotice,
} from '@/lib/types'
import { cn } from '@/lib/utils'

const PURPOSES: Record<ConsentPurpose, string> = {
  TREATMENT: 'Treatment', APPOINTMENT_MESSAGES: 'Messages about appointments', RECORD_SHARING: 'Sharing the record', MARKETING: 'News and offers',
}
const CONSENT_METHODS: Record<ConsentMethod, string> = {
  IN_PERSON: 'In person', PHONE: 'Phone', WHATSAPP: 'WhatsApp', WEB: 'Web',
}
const GENDER_LABELS: Record<PatientGender, string> = {
  FEMALE: 'Female',
  MALE: 'Male',
  OTHER: 'Other',
  PREFER_NOT_TO_SAY: 'Prefer not to say',
}
const SOURCE_LABELS: Record<PatientRegistrationSource, string> = {
  MANUAL: 'Manual registration',
  WHATSAPP: 'WhatsApp self-service',
  ONLINE: 'Online booking',
  IMPORT: 'Imported',
}
const ACCESS: Record<PatientAccess['action'], string> = {
  LIST: 'saw the name in a list', VIEW: 'opened the record', CREATE: 'added the patient', UPDATE: 'changed the record', EXPORT: 'exported the record', ERASE: 'erased the record', MERGE: 'merged the record',
}
type AppointmentTab = PatientAppointmentBucket
const APPOINTMENT_TABS: { value: AppointmentTab; label: string; empty: string }[] = [
  { value: 'upcoming', label: 'Upcoming', empty: 'No upcoming appointments.' },
  { value: 'history', label: 'History & no-show', empty: 'No past appointments yet.' },
  { value: 'cancelled', label: 'Cancelled / rejected', empty: 'No cancelled or declined appointments.' },
  { value: 'all', label: 'All', empty: 'No appointments yet.' },
]

export function PatientPage() {
  const clinic = useClinic()
  const navigate = useNavigate()
  const { patientId } = useParams()
  const [editing, setEditing] = useState(false)
  const [merging, setMerging] = useState(false)
  const [consentOpen, setConsentOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const canManage = clinic.can('patient:manage')
  const canMerge = clinic.can('patient:merge')
  const canPrivacy = clinic.can('privacy:manage')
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

  async function setVerified(id: string, verified: boolean) {
    await api<PatientDetail>(`/clinic/patients/${id}/verify`, {
      method: 'POST',
      clinicId: clinic.id,
      body: { verified },
    })
    await queryClient.invalidateQueries({ queryKey: ['clinic', clinic.id, 'patients'] })
  }

  async function requestErasure(id: string) {
    await api(`/clinic/patients/${id}/erasure-requests`, { method: 'POST', clinicId: clinic.id })
    await queryClient.invalidateQueries({ queryKey: ['clinic', clinic.id, 'privacy', 'erasure'] })
  }

  async function exportData(id: string) {
    setExporting(true)
    try {
      const payload = await api<PatientExport>(`/clinic/patients/${id}/export`, { clinicId: clinic.id })
      // Data URL avoids blob: URLs blocked by the strict Content-Security-Policy.
      const link = document.createElement('a')
      link.href = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(payload, null, 2))}`
      link.download = `patient-${id.slice(0, 8)}-export.json`
      document.body.append(link)
      link.click()
      link.remove()
      toast.success('Patient export downloaded.')
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinic.id, 'patients', 'access', id] })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not export patient data.')
    } finally {
      setExporting(false)
    }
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
                    <Chip tone={p.registrationSource === 'WHATSAPP' ? 'bg-ok text-ok-foreground' : 'bg-secondary'}>
                      {SOURCE_LABELS[p.registrationSource ?? 'MANUAL']}
                    </Chip>
                    <StatusBadge tone={p.isVerified ? 'good' : 'waiting'}>
                      {p.isVerified ? 'Identity verified' : 'Unverified identity'}
                    </StatusBadge>
                    <StatusBadge tone={isActive ? 'good' : 'off'}>{isActive ? 'Active' : 'Inactive'}</StatusBadge>
                  </span>
                }
              >
                {canManage && isEditable && (
                  p.isVerified ? (
                    <ConfirmButton
                      key="unverify"
                      label="Mark unverified"
                      title={`Mark ${p.fullName} as unverified?`}
                      description="Use this if identity details need to be re-checked at the reception desk."
                      confirm="Mark unverified"
                      done="Marked as unverified"
                      action={() => setVerified(p.id, false)}
                    />
                  ) : (
                    <ConfirmButton
                      key="verify"
                      label="Verify identity"
                      title={`Verify identity for ${p.fullName}?`}
                      description="Confirm you have verified this patient's identity (for example, name and DOB at reception) before marking the profile verified."
                      confirm="Mark verified"
                      done="Patient identity verified"
                      action={() => setVerified(p.id, true)}
                    />
                  )
                )}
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
                {canPrivacy && (
                  <Button variant="outline" disabled={exporting} onClick={() => void exportData(p.id)}>
                    <Download aria-hidden />
                    {exporting ? 'Exporting…' : 'Export data'}
                  </Button>
                )}
                {canManage && isEditable && (
                  <ConfirmButton
                    key="erasure"
                    label="Request erasure"
                    title={`Request erasure for ${p.fullName}?`}
                    description="Creates a pending erasure request for a clinic admin to review. No data is deleted yet."
                    confirm="Submit request"
                    done="Erasure request submitted"
                    action={() => requestErasure(p.id)}
                  />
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
              {p.hasPublishedPrivacyNotice === false && (
                <div role="status" className="mb-6 flex items-start gap-3 rounded-lg border border-pending-foreground/25 bg-pending px-4 py-3 text-sm text-pending-foreground">
                  <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <p>
                    <strong>No privacy notice is published yet.</strong> Consent cannot be recorded as granted, and automated WhatsApp reminders remain paused until a clinic admin publishes a notice in{' '}
                    {canPrivacy
                      ? <Link to={`/c/${clinic.id}/settings/privacy`} className="font-semibold underline underline-offset-4">Settings → Privacy &amp; data</Link>
                      : 'Settings → Privacy & data'}.
                  </p>
                </div>
              )}
              {!p.isVerified && isEditable && (
                <div role="status" className="mb-6 flex items-start gap-3 rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
                  <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
                  <p>
                    <strong>Unverified identity.</strong>{' '}
                    {p.registrationSource === 'WHATSAPP'
                      ? 'This patient registered automatically via WhatsApp self-service. Do not treat the name or WhatsApp profile name as verified identity until checked at reception.'
                      : 'Verify this patient’s identity details at reception before disclosing visit history.'}
                  </p>
                </div>
              )}
              {p.appointmentStats && (
                <div className="mb-6 overflow-hidden rounded-xl border border-border bg-card shadow-[var(--shadow-card)]">
                  <Figures
                    items={[
                      { label: 'Total appointments', value: p.appointmentStats.total },
                      { label: 'Upcoming', value: p.appointmentStats.upcoming },
                      { label: 'Pending approval', value: p.appointmentStats.pendingApproval },
                      { label: 'Completed', value: p.appointmentStats.completed },
                      { label: 'Cancelled / rejected', value: p.appointmentStats.cancelled },
                      { label: 'No-shows', value: p.appointmentStats.noShow },
                    ]}
                  />
                </div>
              )}
              <nav aria-label="Patient 360 sections" className="mb-7 flex max-w-full flex-wrap gap-1.5 border-b border-border pb-3">
                {[
                  { href: '#patient-info', label: 'Overview' },
                  { href: '#patient-consent', label: 'Privacy & consent' },
                  { href: '#patient-appointments', label: 'Appointments' },
                  { href: '#patient-communications', label: 'Communications' },
                  ...(canPrivacy ? [{ href: '#patient-access', label: 'Access log' }] : []),
                ].map((nav) => (
                  <a
                    key={nav.href}
                    href={nav.href}
                    className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-muted-foreground transition-[transform,border-color,color,box-shadow] duration-150 hover:-translate-y-0.5 hover:border-primary/40 hover:text-foreground hover:shadow-[var(--shadow-card)]"
                  >
                    {nav.label}
                  </a>
                ))}
              </nav>
              <div id="patient-info" className="scroll-mt-20 grid grid-cols-[minmax(0,1fr)] items-start gap-x-10 gap-y-8 lg:grid-cols-2">
                <Section title="Personal & contact information">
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
                <Section title="Registration & verification">
                  <dl className="divide-y">
                    <div className="flex justify-between gap-4 py-3">
                      <dt className="text-muted-foreground">Registration source</dt>
                      <dd><Chip tone={p.registrationSource === 'WHATSAPP' ? 'bg-ok text-ok-foreground' : 'bg-secondary'}>{SOURCE_LABELS[p.registrationSource ?? 'MANUAL']}</Chip></dd>
                    </div>
                    <div className="flex justify-between gap-4 py-3">
                      <dt className="text-muted-foreground">Registered on</dt>
                      <dd className="tabular-nums">{formatDateTime(p.createdAt, clinic.timezone)}</dd>
                    </div>
                    <div className="flex justify-between gap-4 py-3">
                      <dt className="text-muted-foreground">Identity verification</dt>
                      <dd>
                        <StatusBadge tone={p.isVerified ? 'good' : 'waiting'}>
                          {p.isVerified ? 'Verified' : 'Unverified'}
                        </StatusBadge>
                      </dd>
                    </div>
                    {p.verifiedAt && (
                      <div className="flex justify-between gap-4 py-3">
                        <dt className="text-muted-foreground">Verified by</dt>
                        <dd className="text-right text-sm">
                          {p.verifiedByName ?? 'Staff'} · <span className="tabular-nums">{formatDateTime(p.verifiedAt, clinic.timezone)}</span>
                        </dd>
                      </div>
                    )}
                    <div className="flex justify-between gap-4 py-3">
                      <dt className="text-muted-foreground">Last appointment</dt>
                      <dd className="tabular-nums">
                        {p.appointmentStats?.lastAppointmentAt ? formatDateTime(p.appointmentStats.lastAppointmentAt, clinic.timezone) : 'None yet'}
                      </dd>
                    </div>
                    {p.familyRelationship && (
                      <div className="flex justify-between gap-4 py-3">
                        <dt className="text-muted-foreground">Relationship</dt>
                        <dd className="font-medium capitalize">{p.familyRelationship.toLowerCase()}</dd>
                      </div>
                    )}
                  </dl>
                </Section>
                {(p.sharedPhonePatients?.length ?? 0) > 0 && (
                  <Section title="Family members sharing this contact number">
                    <ul className="divide-y">
                      {p.sharedPhonePatients!.map((rel) => (
                        <li key={rel.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <Link to={`/c/${clinic.id}/patients/${rel.id}`} className="font-medium text-primary underline-offset-4 hover:underline">
                              {rel.fullName}
                            </Link>
                            {rel.familyRelationship && (
                              <span className="rounded bg-secondary px-1.5 py-0.5 text-xs capitalize text-secondary-foreground">
                                {rel.familyRelationship.toLowerCase()}
                              </span>
                            )}
                          </div>
                          <StatusBadge tone={rel.isVerified ? 'good' : 'waiting'}>
                            {rel.isVerified ? 'Verified' : 'ID unverified'}
                          </StatusBadge>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs text-muted-foreground">
                      Patients sharing a contact number are kept as separate records. Do not merge family members into one profile.
                    </p>
                  </Section>
                )}
                <div id="patient-consent" className="scroll-mt-20">
                  <Section
                    title="Privacy & consent records"
                  action={(
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" size="sm" onClick={() => setHistoryOpen(true)}>
                        <History aria-hidden className="size-4" />
                        History
                      </Button>
                      {canManage && isEditable && (
                        <Button size="sm" onClick={() => setConsentOpen(true)}>
                          <ShieldPlus aria-hidden className="size-4" />
                          Record consent
                        </Button>
                      )}
                    </div>
                  )}
                >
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
                  <p className="mt-2 text-xs text-muted-foreground">
                    Booking consent and notification / marketing consent are tracked separately and require a published privacy notice before granting.
                  </p>
                  </Section>
                </div>
                <PatientNotes key={`notes-${p.id}-${p.internalNotes ?? ''}`} clinicId={clinic.id} patient={p} canEdit={canManage && isEditable} />
                <div id="patient-appointments" className="scroll-mt-20 lg:col-span-2">
                  <PatientAppointments key={p.id} patientId={p.id} />
                </div>
                <div id="patient-communications" className="scroll-mt-20 lg:col-span-2">
                  <PatientCommunications key={`comm-${p.id}`} clinicId={clinic.id} patientId={p.id} timeZone={clinic.timezone} canOpenInbox={canManage} />
                </div>
                {canManage && isEditable && <PatientCommunicationPreferences key={`pref-${p.id}`} clinicId={clinic.id} patientId={p.id} />}
                {canPrivacy && <div id="patient-access" className="scroll-mt-20 lg:col-span-2"><AccessLog patientId={p.id} /></div>}
              </div>
              <Dialog open={editing} onOpenChange={setEditing}>
                <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">{editing && <PatientForm clinicId={clinic.id} patient={p} onDone={() => setEditing(false)} />}</DialogContent>
              </Dialog>
              <Dialog open={consentOpen} onOpenChange={setConsentOpen}>
                <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
                  {consentOpen && (
                    <RecordConsentDialog
                      clinicId={clinic.id}
                      patient={p}
                      onDone={() => setConsentOpen(false)}
                    />
                  )}
                </DialogContent>
              </Dialog>
              <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
                <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
                  {historyOpen && <ConsentHistoryDialog clinicId={clinic.id} patientId={p.id} patientName={p.fullName} timeZone={clinic.timezone} />}
                </DialogContent>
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

function RecordConsentDialog({ clinicId, patient, onDone }: { clinicId: string; patient: PatientDetail; onDone: () => void }) {
  const notices = useQuery({
    queryKey: ['clinic', clinicId, 'privacy', 'notices'],
    queryFn: () => api<PrivacyNotice[]>('/clinic/privacy/notices', { clinicId }),
  })
  const [purpose, setPurpose] = useState<ConsentPurpose>('APPOINTMENT_MESSAGES')
  const [action, setAction] = useState<ConsentAction>('GRANTED')
  const [method, setMethod] = useState<ConsentMethod>('IN_PERSON')
  const [givenBy, setGivenBy] = useState<ConsentGiver>(patient.isMinor ? 'GUARDIAN' : 'PATIENT')
  const [guardianName, setGuardianName] = useState('')
  const [noticeId, setNoticeId] = useState('')
  const [error, setError] = useState<string | null>(null)

  const selectedNoticeId = noticeId || notices.data?.[0]?.id || ''

  const save = useMutation({
    mutationFn: () => api(`/clinic/patients/${patient.id}/consents`, {
      method: 'POST',
      clinicId,
      body: {
        purpose,
        action,
        method,
        givenBy,
        guardianName: givenBy === 'GUARDIAN' ? guardianName.trim() : null,
        noticeId: action === 'GRANTED' ? selectedNoticeId : (selectedNoticeId || undefined),
      },
    }),
    onSuccess: async () => {
      toast.success(action === 'GRANTED' ? 'Consent recorded.' : 'Withdrawal recorded.')
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'patients', 'one', patient.id] })
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'patients', 'consents', patient.id] })
      onDone()
    },
    onError: (err: Error) => setError(err.message),
  })

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        setError(null)
        if (givenBy === 'GUARDIAN' && !guardianName.trim()) {
          setError("Enter the parent's or guardian's name.")
          return
        }
        if (action === 'GRANTED' && !selectedNoticeId) {
          setError('Publish a privacy notice in Settings → Privacy & data before granting consent.')
          return
        }
        save.mutate()
      }}
      className="grid gap-4"
    >
      <DialogHeader>
        <DialogTitle>Record consent</DialogTitle>
        <DialogDescription>Consent records are append-only. Recording a new choice keeps the full history for {patient.fullName}.</DialogDescription>
      </DialogHeader>
      {error && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor="consent-purpose">Purpose</Label>
          <Select value={purpose} onValueChange={(v) => setPurpose(v as ConsentPurpose)}>
            <SelectTrigger id="consent-purpose"><SelectValue /></SelectTrigger>
            <SelectContent>
              {(Object.keys(PURPOSES) as ConsentPurpose[]).map((p) => (
                <SelectItem key={p} value={p}>{PURPOSES[p]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="consent-action">Decision</Label>
          <Select value={action} onValueChange={(v) => setAction(v as ConsentAction)}>
            <SelectTrigger id="consent-action"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="GRANTED">Grant consent</SelectItem>
              <SelectItem value="WITHDRAWN">Withdraw consent</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="consent-method">Method</Label>
          <Select value={method} onValueChange={(v) => setMethod(v as ConsentMethod)}>
            <SelectTrigger id="consent-method"><SelectValue /></SelectTrigger>
            <SelectContent>
              {(Object.keys(CONSENT_METHODS) as ConsentMethod[]).map((m) => (
                <SelectItem key={m} value={m}>{CONSENT_METHODS[m]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="consent-giver">Given by</Label>
          <Select value={givenBy} onValueChange={(v) => setGivenBy(v as ConsentGiver)}>
            <SelectTrigger id="consent-giver"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="PATIENT" disabled={patient.isMinor && action === 'GRANTED'}>Patient</SelectItem>
              <SelectItem value="GUARDIAN">Parent / guardian</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      {givenBy === 'GUARDIAN' && (
        <div className="grid gap-2">
          <Label htmlFor="consent-guardian">Parent or guardian name</Label>
          <Input id="consent-guardian" maxLength={160} value={guardianName} onChange={(e) => setGuardianName(e.target.value)} />
        </div>
      )}
      {action === 'GRANTED' && (
        <div className="grid gap-2">
          <Label htmlFor="consent-notice">Privacy notice shown</Label>
          {notices.isPending ? (
            <p className="text-sm text-muted-foreground">Loading notices…</p>
          ) : (notices.data?.length ?? 0) === 0 ? (
            <p className="text-sm text-muted-foreground">
              No privacy notices are published yet. Ask a clinic admin to publish one in Settings → Privacy &amp; data.
            </p>
          ) : (
            <Select value={selectedNoticeId} onValueChange={setNoticeId}>
              <SelectTrigger id="consent-notice"><SelectValue /></SelectTrigger>
              <SelectContent>
                {notices.data!.map((n) => (
                  <SelectItem key={n.id} value={n.id}>{n.language} · v{n.version}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save consent'}</Button>
      </DialogFooter>
    </form>
  )
}

function PatientCommunicationPreferences({ clinicId, patientId }: { clinicId: string; patientId: string }) {
  const prefs = useQuery({
    queryKey: ['clinic', clinicId, 'patients', 'notification-prefs', patientId],
    queryFn: () => api<NotificationPreferenceItem>(`/notification-preferences${query({ patientId })}`, { clinicId }),
  })
  const update = useMutation({
    mutationFn: (patch: Partial<Pick<NotificationPreferenceItem, 'whatsappEnabled' | 'emailEnabled' | 'smsEnabled'>>) =>
      api<NotificationPreferenceItem>('/notification-preferences', {
        method: 'PUT',
        clinicId,
        body: { patientId, ...patch },
      }),
    onSuccess: async () => {
      toast.success('Communication preferences updated.')
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'patients', 'notification-prefs', patientId] })
    },
    onError: (err: Error) => toast.error(err.message),
  })
  return (
    <Section title="Communication preferences">
      <Loaded query={prefs}>
        {(p) => (
          <dl className="divide-y">
            {([
              ['whatsappEnabled', 'WhatsApp messages'],
              ['emailEnabled', 'Email notifications'],
              ['smsEnabled', 'SMS notifications'],
            ] as const).map(([key, label]) => (
              <div key={key} className="flex items-center justify-between gap-4 py-3">
                <dt className="text-sm">{label}</dt>
                <dd>
                  <Button
                    type="button"
                    size="sm"
                    variant={p[key] ? 'default' : 'outline'}
                    disabled={update.isPending}
                    aria-pressed={p[key]}
                    onClick={() => update.mutate({ [key]: !p[key] })}
                  >
                    {p[key] ? 'Enabled' : 'Opted out'}
                  </Button>
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Loaded>
      <p className="mt-2 text-xs text-muted-foreground">
        Appointment messages also require active APPOINTMENT_MESSAGES consent.
      </p>
    </Section>
  )
}

function PatientNotes({ clinicId, patient, canEdit }: { clinicId: string; patient: PatientDetail; canEdit: boolean }) {
  const [notes, setNotes] = useState(patient.internalNotes ?? '')
  const save = useMutation({
    mutationFn: () => api<PatientDetail>(`/clinic/patients/${patient.id}`, {
      method: 'PATCH',
      clinicId,
      body: { internalNotes: notes.trim() || null },
    }),
    onSuccess: async () => {
      toast.success('Administrative notes saved.')
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'patients', 'one', patient.id] })
    },
    onError: (err: Error) => toast.error(err.message),
  })
  return (
    <Section title="Internal administrative notes">
      <p className="mb-3 text-xs text-muted-foreground">
        For front-desk coordination only (e.g., preferred contact window or verification remarks). Never enter clinical diagnoses or prescriptions here.
      </p>
      {canEdit ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate()
          }}
          className="grid gap-3"
        >
          <Textarea
            aria-label="Internal administrative notes"
            rows={4}
            maxLength={2000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Add administrative notes…"
          />
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted-foreground tabular-nums">{notes.length}/2000</span>
            <Button type="submit" size="sm" disabled={save.isPending}>
              <CheckCircle2 aria-hidden className="size-4" />
              {save.isPending ? 'Saving…' : 'Save notes'}
            </Button>
          </div>
        </form>
      ) : (
        <p className="whitespace-pre-wrap rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground">
          {patient.internalNotes || 'No administrative notes recorded.'}
        </p>
      )}
    </Section>
  )
}

function PatientCommunications({ clinicId, patientId, timeZone, canOpenInbox }: { clinicId: string; patientId: string; timeZone: string; canOpenInbox: boolean }) {
  const [page, setPage] = useState(1)
  const comms = useQuery({
    queryKey: ['clinic', clinicId, 'patients', 'communications', patientId, page],
    placeholderData: keepPreviousData,
    queryFn: () => api<PatientCommunicationsResponse>(
      `/clinic/patients/${patientId}/communications${query({ page, pageSize: 10 })}`,
      { clinicId },
    ),
  })
  return (
    <Section
      title="Communication history"
      className="lg:col-span-2"
      action={canOpenInbox ? (
        <Button asChild size="sm" variant="outline">
          <Link to={`/c/${clinicId}/inbox`}>
            <MessageSquare aria-hidden className="size-4" />
            Open WhatsApp inbox
          </Link>
        </Button>
      ) : undefined}
    >
      <Loaded query={comms}>
        {(data) => (
          <div className="grid gap-6">
            <Panel>
              <div className="border-b px-5 py-3">
                <h3 className="text-sm font-semibold">WhatsApp messages</h3>
              </div>
              {data.whatsapp.items.length === 0 ? (
                <Empty>No WhatsApp messages recorded for this patient yet.</Empty>
              ) : (
                <>
                  <ul className="divide-y">
                    {data.whatsapp.items.map((m) => (
                      <li key={m.id} className="grid gap-1 px-5 py-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-medium">
                            {m.direction === 'INBOUND' ? 'Patient (inbound)' : m.senderName ? `${m.senderName} (staff)` : 'Clinic bot (outbound)'}
                          </span>
                          <div className="flex items-center gap-2">
                            <StatusBadge tone={m.status === 'FAILED' ? 'alert' : m.status === 'SKIPPED_NO_CONSENT' ? 'off' : 'good'}>
                              {m.status}
                            </StatusBadge>
                            <time dateTime={m.createdAt} className="text-xs text-muted-foreground tabular-nums">
                              {formatDateTime(m.createdAt, timeZone)}
                            </time>
                          </div>
                        </div>
                        <p className="whitespace-pre-wrap text-sm text-muted-foreground">{m.body ?? m.summary ?? m.templateName ?? '—'}</p>
                        {m.errorMessage && <p className="text-xs text-destructive">{m.errorMessage}</p>}
                      </li>
                    ))}
                  </ul>
                  <Pager data={data.whatsapp} onPage={setPage} />
                </>
              )}
            </Panel>
            {data.notifications.length > 0 && (
              <Panel>
                <div className="border-b px-5 py-3">
                  <h3 className="text-sm font-semibold">Notification deliveries</h3>
                </div>
                <ul className="divide-y">
                  {data.notifications.map((d) => (
                    <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                      <div>
                        <p className="font-medium">{d.eventType} <span className="font-normal text-muted-foreground">({d.channel})</span></p>
                        {d.failureReason && <p className="text-xs text-destructive">{d.failureReason}</p>}
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusBadge tone={d.status === 'FAILED' ? 'alert' : d.status === 'SKIPPED' ? 'off' : 'good'}>{d.status}</StatusBadge>
                        <time dateTime={d.createdAt} className="text-xs text-muted-foreground tabular-nums">{formatDateTime(d.createdAt, timeZone)}</time>
                      </div>
                    </li>
                  ))}
                </ul>
              </Panel>
            )}
          </div>
        )}
      </Loaded>
    </Section>
  )
}

function ConsentHistoryDialog({ clinicId, patientId, patientName, timeZone }: { clinicId: string; patientId: string; patientName: string; timeZone: string }) {
  const history = useQuery({
    queryKey: ['clinic', clinicId, 'patients', 'consents', patientId],
    queryFn: () => api<ConsentHistoryItem[]>(`/clinic/patients/${patientId}/consents`, { clinicId }),
  })
  return (
    <>
      <DialogHeader>
        <DialogTitle>Consent history</DialogTitle>
        <DialogDescription>Immutable record of consent decisions for {patientName}.</DialogDescription>
      </DialogHeader>
      <Loaded query={history}>
        {(items) => items.length === 0 ? (
          <Empty>No consent decisions recorded yet.</Empty>
        ) : (
          <ul className="divide-y">
            {items.map((item, idx) => (
              <li key={`${item.purpose}-${item.createdAt}-${idx}`} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 py-3">
                <div className="min-w-0">
                  <p className="font-medium">{PURPOSES[item.purpose]}</p>
                  <p className="text-sm text-muted-foreground">
                    {CONSENT_METHODS[item.method]} · {item.givenBy === 'GUARDIAN' ? `Guardian${item.guardianName ? ` (${item.guardianName})` : ''}` : 'Patient'}
                    {item.notice ? ` · Notice ${item.notice.language} v${item.notice.version}` : ''}
                  </p>
                </div>
                <div className="text-right">
                  <StatusBadge tone={item.action === 'GRANTED' ? 'good' : 'off'}>
                    {item.action === 'GRANTED' ? 'Given' : 'Withdrawn'}
                  </StatusBadge>
                  <time dateTime={item.createdAt} className="mt-1 block text-xs text-muted-foreground tabular-nums">
                    {formatDateTime(item.createdAt, timeZone)}
                  </time>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Loaded>
    </>
  )
}

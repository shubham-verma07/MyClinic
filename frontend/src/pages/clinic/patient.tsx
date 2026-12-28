import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { Empty, Loaded, PageHeader, Pager, Section, StatusBadge } from '@/components/common'
import { PatientForm } from '@/components/patient-form'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { api } from '@/lib/api'
import { formatDate, formatDateTime, formatPhone } from '@/lib/format'
import { useClinic } from '@/lib/session'
import type { ConsentPurpose, Page, PatientAccess, PatientDetail } from '@/lib/types'

const PURPOSES: Record<ConsentPurpose, string> = {
  TREATMENT: 'Treatment', APPOINTMENT_MESSAGES: 'Messages about appointments', RECORD_SHARING: 'Sharing the record', MARKETING: 'News and offers',
}
const ACCESS: Record<PatientAccess['action'], string> = {
  LIST: 'saw the name in a list', VIEW: 'opened the record', CREATE: 'added the patient', UPDATE: 'changed the record', EXPORT: 'exported the record', ERASE: 'erased the record', MERGE: 'merged the record',
}

export function PatientPage() {
  const clinic = useClinic()
  const { patientId } = useParams()
  const [editing, setEditing] = useState(false)
  const patient = useQuery({
    queryKey: ['clinic', clinic.id, 'patients', 'one', patientId], queryFn: () => api<PatientDetail>(`/clinic/patients/${patientId}`, { clinicId: clinic.id }),
  })
  return (
    <>
      <Link to={`/c/${clinic.id}/patients`} className="mb-3 inline-block font-medium text-primary underline underline-offset-4 md:hidden">Back to patients</Link>
      <Loaded query={patient}>
        {(p) => (
          <>
            <PageHeader title={p.fullName} art="patient" note={`Patient since ${formatDate(p.createdAt, clinic.timezone)}`}>
              {clinic.can('patient:manage') && !p.erasedAt && <Button variant="outline" onClick={() => setEditing(true)}>Edit patient</Button>}
            </PageHeader>
            {p.erasedAt && <p role="status" className="mb-6 rounded-lg bg-pending px-4 py-3 text-pending-foreground">The name and phone number were erased on {formatDate(p.erasedAt, clinic.timezone)}.</p>}
            <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-x-14 gap-y-10 lg:grid-cols-2">
              <Section title="Contact">
                <dl className="divide-y">
                  <div className="flex justify-between gap-4 py-3"><dt className="text-muted-foreground">Phone</dt><dd className="tabular-nums">{p.phone ? <a href={`tel:${p.phone}`} className="font-medium text-primary underline underline-offset-4">{formatPhone(p.phone)}</a> : 'Not given'}</dd></div>
                  <div className="flex justify-between gap-4 py-3"><dt className="text-muted-foreground">Age group</dt><dd>{p.isMinor ? 'Under 18' : 'Adult'}</dd></div>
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
              {clinic.can('privacy:manage') && <AccessLog patientId={p.id} />}
            </div>
            <Dialog open={editing} onOpenChange={setEditing}>
              <DialogContent>{editing && <PatientForm clinicId={clinic.id} patient={p} onDone={() => setEditing(false)} />}</DialogContent>
            </Dialog>
          </>
        )}
      </Loaded>
    </>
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

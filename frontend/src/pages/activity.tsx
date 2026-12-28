import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { AuditList, Filter, Loaded, PageHeader, Pager, Panel } from '@/components/common'
import { api, query } from '@/lib/api'
import { useClinic } from '@/lib/session'
import type { AuditEntry, Page } from '@/lib/types'

const TOPICS = { clinic: 'Clinic', branch: 'Branches', staff: 'Staff', doctor: 'Doctors', schedule: 'Working hours', leave: 'Leave', holiday: 'Holidays' }

function Activity({ path, clinicId, topics, timeZone }: { path: string; clinicId?: string; topics: Record<string, string>; timeZone?: string }) {
  const [topic, setTopic] = useState('')
  const [page, setPage] = useState(1)
  const logs = useQuery({
    queryKey: ['audit', clinicId ?? 'platform', topic, page],
    queryFn: () => api<Page<AuditEntry>>(`${path}${query({ page, action: topic && `${topic}.` })}`, { clinicId }),
    placeholderData: keepPreviousData,
  })
  return (
    <>
      <PageHeader title="Activity history">
        <Filter label="Show" all="Everything" options={topics} value={topic} onChange={(v) => { setTopic(v); setPage(1) }} />
      </PageHeader>
      <Panel>
        <Loaded query={logs}>
          {(data) => <><AuditList entries={data.items} timeZone={timeZone} showClinic={!clinicId} /><Pager data={data} onPage={setPage} /></>}
        </Loaded>
      </Panel>
    </>
  )
}

export const PlatformActivity = () => <Activity path="/platform/audit-logs" topics={{ ...TOPICS, auth: 'Sign-ins and passwords' }} />

export function ClinicActivity() {
  const clinic = useClinic()
  return <Activity path="/clinic/audit-logs" clinicId={clinic.id} topics={TOPICS} timeZone={clinic.timezone} />
}

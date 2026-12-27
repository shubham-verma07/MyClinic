import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { AuditList, Figures, Loaded, PageHeader, Panel } from '@/components/common'
import { ConflictsPanel } from '@/components/leave'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { useClinic } from '@/lib/session'
import type { AuditEntry, Page } from '@/lib/types'

interface ClinicDashboard {
  activeBranches: number
  activeStaff: number
  doctors: number
  receptionists: number
  admins: number
  pendingInvitations: number
  pendingLeaves: number
  pendingScheduleRequests: number
  profileComplete: boolean
}

export function ClinicOverview() {
  const clinic = useClinic()
  const base = `/c/${clinic.id}`
  const dashboard = useQuery({ queryKey: ['clinic', clinic.id, 'dashboard'], queryFn: () => api<ClinicDashboard>('/clinic/dashboard', { clinicId: clinic.id }) })
  const recent = useQuery({
    queryKey: ['audit', clinic.id, 'recent'], enabled: clinic.can('audit:read'),
    queryFn: () => api<Page<AuditEntry>>('/clinic/audit-logs?pageSize=6', { clinicId: clinic.id }),
  })
  const todo = (d: ClinicDashboard) => [
    !d.profileComplete && { text: 'Add the clinic phone number and address', to: `${base}/profile`, action: 'Open profile' },
    d.activeBranches === 0 && { text: 'Add the first branch', to: `${base}/branches`, action: 'Open branches' },
    d.doctors === 0 && { text: 'No doctor has access yet', to: `${base}/staff`, action: 'Open staff' },
    d.pendingInvitations > 0 && {
      text: d.pendingInvitations === 1 ? '1 person has not accepted their invitation' : `${d.pendingInvitations} people have not accepted their invitations`,
      to: `${base}/staff?status=INVITED`, action: 'See who',
    },
    d.pendingLeaves + d.pendingScheduleRequests > 0 && {
      text: d.pendingLeaves + d.pendingScheduleRequests === 1 ? 'A doctor is waiting for your decision' : `${d.pendingLeaves + d.pendingScheduleRequests} requests from doctors are waiting for your decision`,
      to: `${base}/leave`, action: 'Decide',
    },
  ].filter((t) => t !== false)

  return (
    <>
      <PageHeader title="Overview" />
      <Loaded query={dashboard}>
        {(d) => (
          <>
            <Figures items={[
              { label: 'Open branches', value: d.activeBranches },
              { label: 'Doctors', value: d.doctors },
              { label: 'Receptionists', value: d.receptionists },
              { label: 'People with access', value: d.activeStaff },
            ]} />
            {clinic.can('staff:manage') && todo(d).length > 0 && (
              <Panel title="To do" className="mb-6">
                <ul className="divide-y">
                  {todo(d).map((t) => (
                    <li key={t.text} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                      <span>{t.text}</span><Button asChild variant="outline"><Link to={t.to}>{t.action}</Link></Button>
                    </li>
                  ))}
                </ul>
              </Panel>
            )}
          </>
        )}
      </Loaded>
      <ConflictsPanel />
      {clinic.can('audit:read') && (
        <Panel title="Recent activity" action={<Button asChild variant="link"><Link to={`${base}/activity`}>All activity</Link></Button>}>
          <Loaded query={recent}>{(data) => <AuditList entries={data.items} timeZone={clinic.timezone} />}</Loaded>
        </Panel>
      )}
    </>
  )
}

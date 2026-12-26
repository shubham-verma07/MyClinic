import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { AuditList, Empty, Figures, Loaded, PageHeader, Panel } from '@/components/common'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { formatDate } from '@/lib/format'
import type { AuditEntry, Page } from '@/lib/types'

interface PlatformDashboard {
  activeClinics: number
  suspendedClinics: number
  newClinics30d: number
  activeStaff: number
  branches: number
  clinicsWithoutAdmin: { id: string; name: string; createdAt: string }[]
}

export function PlatformOverview() {
  const dashboard = useQuery({ queryKey: ['platform-dashboard'], queryFn: () => api<PlatformDashboard>('/platform/dashboard') })
  const recent = useQuery({ queryKey: ['audit', 'platform', 'recent'], queryFn: () => api<Page<AuditEntry>>('/platform/audit-logs?pageSize=6&action=clinic') })
  return (
    <>
      <PageHeader title="Overview"><Button asChild><Link to="/platform/clinics?register">Register clinic</Link></Button></PageHeader>
      <Loaded query={dashboard}>
        {(d) => (
          <>
            <Figures items={[
              { label: 'Active clinics', value: d.activeClinics },
              { label: 'New in 30 days', value: d.newClinics30d },
              { label: 'Suspended', value: d.suspendedClinics },
              { label: 'People with access', value: d.activeStaff },
            ]} />
            <Panel title="Waiting for a first admin" className="mb-6">
              {d.clinicsWithoutAdmin.length === 0 ? <Empty>Every active clinic has an admin.</Empty> : (
                <ul className="divide-y">
                  {d.clinicsWithoutAdmin.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                      <Link to={`/platform/clinics/${c.id}`} className="font-medium text-primary underline-offset-4 hover:underline">{c.name}</Link>
                      <span className="text-sm text-muted-foreground">Registered {formatDate(c.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </>
        )}
      </Loaded>
      <Panel title="Recent clinic changes" action={<Button asChild variant="link"><Link to="/platform/activity">All activity</Link></Button>}>
        <Loaded query={recent}>{(data) => <AuditList entries={data.items} showClinic />}</Loaded>
      </Panel>
    </>
  )
}

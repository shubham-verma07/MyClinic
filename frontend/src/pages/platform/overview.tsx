import { useQuery } from '@tanstack/react-query'
import { Eye, Plus } from 'lucide-react'
import * as m from 'motion/react-m'
import { lazy, Suspense, useState } from 'react'
import { Link } from 'react-router'
import { AuditList, ChartCard, EmptyState, Loaded, PageHeader, Panel, StatCard, Status, StatusBadge } from '@/components/common'
import { DataTable } from '@/components/data-table'
import { ChaiBreak } from '@/components/illustrations'
import { SidePanel } from '@/components/side-panel'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/lib/api'
import { formatDate } from '@/lib/format'
import { growthByMonth } from '@/lib/growth'
import { growX } from '@/lib/motion'
import type { AuditEntry, ClinicDetail, ClinicListItem, Page } from '@/lib/types'

const GrowthChart = lazy(() => import('@/components/growth-chart'))
const MONTHS = 12

interface PlatformDashboard {
  activeClinics: number
  suspendedClinics: number
  newClinics30d: number
  activeStaff: number
  branches: number
  clinicsWithoutAdmin: { id: string; name: string; createdAt: string }[]
}

/** Registration dates back to the first month of the chart. The list comes newest first. */
async function loadRegistrations() {
  const since = new Date()
  since.setMonth(since.getMonth() - MONTHS)
  const dates: string[] = []
  for (let page = 1; ; page++) {
    const { items, total } = await api<Page<ClinicListItem>>(`/platform/clinics?pageSize=100&page=${page}`)
    dates.push(...items.map((c) => c.createdAt))
    if (dates.length >= total || items.length === 0 || new Date(items.at(-1)!.createdAt) < since) return { dates, total }
  }
}

export function PlatformOverview() {
  const [viewing, setViewing] = useState<{ id: string; name: string } | null>(null)
  const dashboard = useQuery({ queryKey: ['platform-dashboard'], queryFn: () => api<PlatformDashboard>('/platform/dashboard') })
  const growth = useQuery({ queryKey: ['platform-clinics', 'growth'], queryFn: loadRegistrations })
  const suspended = useQuery({ queryKey: ['platform-clinics', 'suspended'], queryFn: () => api<Page<ClinicListItem>>('/platform/clinics?status=SUSPENDED&pageSize=10') })
  const recent = useQuery({ queryKey: ['audit', 'platform', 'recent'], queryFn: () => api<Page<AuditEntry>>('/platform/audit-logs?pageSize=6&action=clinic') })
  return (
    <>
      <PageHeader title="Overview"><Button asChild><Link to="/platform/clinics?register"><Plus />Register clinic</Link></Button></PageHeader>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {growth.data ? (
            <ChartCard title="Registered clinics" figure={growth.data.total.toLocaleString('en-IN')} summary={dashboard.data ? newWords(dashboard.data.newClinics30d) : ''}>
              <Suspense fallback={<Skeleton className="h-64" />}><GrowthChart points={growthByMonth(growth.data.dates, growth.data.total, MONTHS)} /></Suspense>
            </ChartCard>
          ) : <Panel title="Registered clinics"><Loaded query={growth}>{() => null}</Loaded></Panel>}
        </div>
        <Panel title="By status">
          <Loaded query={dashboard}>
            {(d) => (
              <>
                <StatusBar active={d.activeClinics} suspended={d.suspendedClinics} />
                <dl className="divide-y border-t">
                  <StatCard label="People with access" note="At all clinics" value={d.activeStaff} />
                  <StatCard label="Open branches" note="At all clinics" value={d.branches} />
                </dl>
              </>
            )}
          </Loaded>
        </Panel>
        <Panel title="Clinics that need attention" className="self-start lg:col-span-2">
          <Loaded query={dashboard}>
            {(d) => <Loaded query={suspended}>
              {(s) => {
                const rows = [
                  ...d.clinicsWithoutAdmin.map((c) => ({ ...c, waiting: true })),
                  ...s.items.map((c) => ({ id: c.id, name: c.name, createdAt: c.createdAt, waiting: false })),
                ]
                return rows.length === 0 ? (
                  <EmptyState picture={<ChaiBreak />} title="Nothing needs you now">Every clinic is active and has an admin.</EmptyState>
                ) : (
                  <DataTable
                    label="Clinics that need attention" rows={rows} rowKey={(c) => c.id}
                    columns={[
                      { key: 'name', header: 'Clinic', sort: (c) => c.name, cell: (c) => <Link to={`/platform/clinics/${c.id}`} className="font-medium underline-offset-4 hover:underline">{c.name}</Link> },
                      { key: 'why', header: 'Why', sort: (c) => String(c.waiting), cell: (c) => c.waiting ? <StatusBadge tone="waiting">No admin yet</StatusBadge> : <Status value="SUSPENDED" /> },
                      { key: 'since', header: 'Registered', sort: (c) => c.createdAt, className: 'max-sm:hidden', cell: (c) => formatDate(c.createdAt) },
                      { key: 'view', header: '', className: 'w-px text-right', cell: (c) => <Button variant="ghost" size="icon" aria-label={`Quick view: ${c.name}`} onClick={() => setViewing(c)}><Eye /></Button> },
                    ]}
                  />
                )
              }}
            </Loaded>}
          </Loaded>
        </Panel>
        <Panel title="Recent changes" className="self-start" action={<Button asChild variant="link" className="px-0"><Link to="/platform/activity">All activity</Link></Button>}>
          <Loaded query={recent}>{(data) => <AuditList entries={data.items} showClinic />}</Loaded>
        </Panel>
      </div>
      <ClinicPanel clinic={viewing} onClose={() => setViewing(null)} />
    </>
  )
}

const newWords = (n: number) => (n === 0 ? 'None new in the last 30 days' : `${n.toLocaleString('en-IN')} new in the last 30 days`)

function StatusBar({ active, suspended }: { active: number; suspended: number }) {
  const parts = [{ label: 'Active', value: active, tone: 'bg-primary' }, { label: 'Suspended', value: suspended, tone: 'hatched' }]
  return (
    <div className="px-5 py-4">
      <div aria-hidden className="flex h-4 gap-1 overflow-hidden rounded">
        {parts.filter((p) => p.value > 0).map((p) => <m.span key={p.label} {...growX()} className={`rounded-sm ${p.tone}`} style={{ flexGrow: p.value, transformOrigin: 'left' }} />)}
      </div>
      <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2">
        {parts.map((p) => (
          <div key={p.label} className="flex flex-col-reverse">
            <dt className="flex items-center gap-1.5"><span aria-hidden className={`size-3.5 rounded-[3px] ${p.tone}`} />{p.label}</dt>
            <dd className="font-heading text-3xl font-semibold tabular-nums">{p.value.toLocaleString('en-IN')}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function ClinicPanel({ clinic, onClose }: { clinic: { id: string; name: string } | null; onClose: () => void }) {
  const detail = useQuery({ queryKey: ['platform-clinic', clinic?.id], enabled: clinic !== null, queryFn: () => api<ClinicDetail>(`/platform/clinics/${clinic!.id}`) })
  return (
    <SidePanel open={clinic !== null} onClose={onClose} title={clinic?.name ?? ''} footer={clinic && <Button asChild><Link to={`/platform/clinics/${clinic.id}`}>Open clinic</Link></Button>}>
      <Loaded query={detail}>
        {(c) => (
          <div className="grid gap-6">
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5">
              {([['Status', <Status key="s" value={c.status} />], ['City', c.city ?? 'Not given'], ['Phone', c.phone ?? 'Not given'], ['Registered', formatDate(c.createdAt)], ['Branches', c.branchCount], ['People with access', c.staffCount]] as const).map(([label, value]) => (
                <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd>{value}</dd></div>
              ))}
            </dl>
            <section>
              <h3 className="text-lg font-semibold">Admins</h3>
              {c.admins.length === 0 ? <p className="text-muted-foreground">Nobody has been invited yet.</p> : (
                <ul className="divide-y">
                  {c.admins.map((a) => <li key={a.id} className="flex items-center justify-between gap-3 py-2.5"><span className="min-w-0"><span className="block font-medium">{a.displayName}</span><span className="block text-sm break-all text-muted-foreground">{a.email}</span></span><Status value={a.status} /></li>)}
                </ul>
              )}
            </section>
          </div>
        )}
      </Loaded>
    </SidePanel>
  )
}

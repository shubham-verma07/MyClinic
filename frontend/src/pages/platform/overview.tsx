import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import * as m from 'motion/react-m'
import { useState } from 'react'
import { Link } from 'react-router'
import { AuditList, EmptyState, Figures, Loaded, Section, Status, Welcome } from '@/components/common'
import { NoticeList } from '@/components/notices'
import { SidePanel } from '@/components/side-panel'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/lib/api'
import { platformDashboardQuery, usePlatformNotices, WITHOUT_ADMIN_LIMIT, type PlatformDashboard } from '@/lib/dashboard'
import { formatDate, formatPhone } from '@/lib/format'
import { growX } from '@/lib/motion'
import type { AuditEntry, ClinicDetail, ClinicListItem, Page } from '@/lib/types'

const ADD_CLINIC = '/platform/clinics?register'

export function PlatformOverview() {
  const [viewing, setViewing] = useState<{ id: string; name: string } | null>(null)
  const dashboard = useQuery(platformDashboardQuery)
  const newest = useQuery({ queryKey: ['platform-clinics', 'newest'], queryFn: () => api<Page<ClinicListItem>>('/platform/clinics?pageSize=6') })
  const activity = useQuery({ queryKey: ['audit', 'platform', 'recent'], queryFn: () => api<Page<AuditEntry>>('/platform/audit-logs?pageSize=8') })
  const notices = usePlatformNotices()

  return (
    <>
      <Welcome
        title="Home" note={new Intl.DateTimeFormat('en-IN', { dateStyle: 'full' }).format(new Date())} art="clinicNetwork"
        figures={<Loaded query={dashboard} skeleton={<div className="px-8 pb-6" aria-busy="true" aria-label="Loading"><Skeleton className="h-16" /></div>}>
          {(d) => <Figures items={[
            { label: 'Registered clinics', value: d.activeClinics + d.suspendedClinics, to: '/platform/clinics' },
            { label: 'Added in 30 days', value: d.newClinics30d },
            { label: 'Open branches', value: d.branches },
            { label: 'People with access', value: d.activeStaff },
          ]} />}
        </Loaded>}
      >
        <Button asChild className="bg-white text-navy hover:bg-sage"><Link to={ADD_CLINIC}><Plus />Add clinic</Link></Button>
        <Button asChild variant="outline" className="border-white/25 bg-white/10 text-white hover:bg-white/18 hover:text-white"><Link to="/platform/clinics">View all clinics</Link></Button>
      </Welcome>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-x-14 gap-y-12 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-12">
          <Section title="Recently added clinics">
            <Loaded query={newest}>
              {(data) => data.items.length === 0 ? <EmptyState art="noClinics" title="No clinics yet" action={<Button asChild><Link to={ADD_CLINIC}>Add the first clinic</Link></Button>}>Its admin gets an invitation and sets up branches and staff.</EmptyState> : (
                <ul className="divide-y">
                  {data.items.map((c) => (
                    <li key={c.id}>
                      <button type="button" onClick={() => setViewing(c)} className="-mx-3 flex w-[calc(100%+1.5rem)] cursor-pointer flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg px-3 py-3 text-left transition-colors outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50">
                        <span className="min-w-0 flex-1 basis-52">
                          <span className="block font-semibold break-words">{c.name}</span>
                          <span className="block text-muted-foreground">{[c.city, `${c.branchCount} ${c.branchCount === 1 ? 'branch' : 'branches'}`, `${c.staffCount} staff`].filter(Boolean).join(', ')}</span>
                        </span>
                        <span className="text-sm text-muted-foreground">{formatDate(c.createdAt)}</span>
                        <Status value={c.status} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Loaded>
          </Section>
          <Section title="Recent activity" action={<Link to="/platform/activity" className="text-xs font-semibold text-primary underline underline-offset-4">View all activity</Link>}>
            <div className="mt-2 overflow-hidden rounded-xl border border-border bg-card shadow-[var(--shadow-card)]"><Loaded query={activity}>{(data) => <AuditList entries={data.items} showClinic />}</Loaded></div>
          </Section>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-12">
          <Section title="Clinic status"><Loaded query={dashboard}>{(d) => <StatusOverview {...d} />}</Loaded></Section>
          <NoticeList title="Clinics that need attention" notices={notices} nothing="Every clinic is active and has an admin." />
        </div>
      </div>
      <ClinicPanel clinic={viewing} onClose={() => setViewing(null)} />
    </>
  )
}

function StatusOverview({ activeClinics, suspendedClinics, clinicsWithoutAdmin }: PlatformDashboard) {
  const total = activeClinics + suspendedClinics
  const waiting = clinicsWithoutAdmin.length
  const parts = [
    { label: 'Active', value: activeClinics - waiting, tone: 'bg-primary' },
    { label: 'Active, no admin yet', value: waiting, tone: 'bg-highlight' },
    { label: 'Paused', value: suspendedClinics, tone: 'bg-away' },
  ]
  return (
    <div className="pt-5">
      {total > 0 && <m.div aria-hidden {...growX()} className="mb-4 flex h-3 gap-0.5 overflow-hidden rounded-full">{parts.filter((p) => p.value > 0).map((p) => <span key={p.label} style={{ flexGrow: p.value }} className={p.tone} />)}</m.div>}
      <dl className="divide-y">
        {parts.map((p) => (
          <div key={p.label} className="flex items-center gap-3 py-2">
            <span aria-hidden className={`size-3 rounded-full ${p.tone}`} /><dt className="grow">{p.label}</dt><dd className="font-heading text-xl font-bold tabular-nums">{p.value.toLocaleString('en-IN')}</dd>
          </div>
        ))}
      </dl>
      {waiting === WITHOUT_ADMIN_LIMIT && <p className="text-sm text-muted-foreground">More of the active clinics may have no admin: at most {WITHOUT_ADMIN_LIMIT} are counted.</p>}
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
              {([['Status', <Status key="s" value={c.status} />], ['City', c.city ?? 'Not given'], ['Phone', formatPhone(c.phone) ?? 'Not given'], ['Added', formatDate(c.createdAt)], ['Branches', c.branchCount], ['People with access', c.staffCount]] as const).map(([label, value]) => (
                <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd>{value}</dd></div>
              ))}
            </dl>
            <section>
              <h3 className="text-lg font-bold">Admins</h3>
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

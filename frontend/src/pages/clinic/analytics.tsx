import { useQuery } from '@tanstack/react-query'
import { CalendarCheck2, CheckCircle2, Clock3, MessageSquareText, ShieldCheck, UserRound, UserX, XCircle } from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Empty, Loaded, PageHeader, Panel, Section } from '@/components/common'
import { MotionItem, MotionStagger } from '@/components/motion-primitives'
import { KpiCard } from '@/components/ui/kpi-card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api } from '@/lib/api'
import { APPOINTMENT_SOURCE_LABELS } from '@/lib/appointments'
import { useClinic } from '@/lib/session'
import type { ClinicAnalytics } from '@/lib/types'

const SOURCE_COLORS = ['var(--primary)', 'var(--navy)', 'var(--waiting)', 'var(--teal)', 'var(--away)']

export function ClinicAnalyticsPage() {
  const clinic = useClinic()
  const prefersReduced = useReducedMotion()
  const analytics = useQuery({
    queryKey: ['clinic', clinic.id, 'analytics'],
    refetchInterval: 60_000,
    queryFn: () => api<ClinicAnalytics>('/clinic/analytics', { clinicId: clinic.id }),
  })

  return (
    <>
      <PageHeader
        title="Analytics"
        note="Tenant-scoped patient registration and appointment metrics filtered to your role."
        art="calendar"
      />
      <Loaded query={analytics}>
        {(data) => {
          const sourceChartData = data.bySource.map((s, idx) => ({
            name: APPOINTMENT_SOURCE_LABELS[s.source] ?? s.source,
            value: s.count,
            fill: SOURCE_COLORS[idx % SOURCE_COLORS.length],
          }))
          const doctorChartData = data.byDoctor.slice(0, 8).map((d) => ({
            name: d.displayName.replace(/^Dr\.?\s+/i, ''),
            Completed: d.completed,
            Confirmed: d.confirmed,
            Pending: d.pendingApproval,
            Cancelled: d.cancelled + d.noShow,
          }))

          return (
            <div className="grid gap-8">
              {data.patients && (
                <Section title="Patient registrations">
                  <MotionStagger className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <KpiCard item={{ label: 'Total patients', value: data.patients.total, icon: UserRound, tone: 'primary' }} />
                    <KpiCard item={{ label: 'New this month', value: data.patients.newThisMonth, note: `${data.patients.newToday} today`, icon: CalendarCheck2 }} />
                    <KpiCard item={{ label: 'WhatsApp registrations', value: data.patients.whatsapp, note: `${data.patients.manual} manual`, icon: MessageSquareText }} />
                    <KpiCard item={{ label: 'Verified profiles', value: data.patients.verified, note: `${data.patients.unverified} unverified`, icon: ShieldCheck, tone: 'primary' }} />
                  </MotionStagger>
                </Section>
              )}

              <Section title="Appointments overview">
                <MotionStagger className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  <KpiCard item={{ label: 'Total appointments', value: data.appointments.total, icon: CalendarCheck2 }} />
                  <KpiCard item={{ label: 'Pending approvals', value: data.appointments.pendingApproval, icon: Clock3, tone: 'amber' }} />
                  <KpiCard item={{ label: 'Confirmed', value: data.appointments.confirmed, icon: CheckCircle2, tone: 'primary' }} />
                  <KpiCard item={{ label: 'Completed', value: data.appointments.completed, icon: CheckCircle2 }} />
                  <KpiCard item={{ label: 'No-show rate', value: `${data.appointments.noShowRate}%`, note: `${data.appointments.noShow} no-show · ${data.appointments.cancelled} cancelled`, icon: data.appointments.noShow > 0 ? UserX : XCircle, tone: data.appointments.noShowRate > 15 ? 'danger' : 'default' }} />
                </MotionStagger>
              </Section>

              <MotionStagger className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
                <MotionItem>
                <Panel title="Doctor workload breakdown" description="Confirmed, pending, completed, and cancelled appointments">
                  {doctorChartData.length === 0 ? (
                    <Empty>No appointments recorded yet.</Empty>
                  ) : (
                    <div className="h-72 px-3 pt-4 pb-2" role="img" aria-label="Doctor workload bar chart">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={doctorChartData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                          <XAxis dataKey="name" tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }} axisLine={false} tickLine={false} />
                          <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }} axisLine={false} tickLine={false} />
                          <Tooltip
                            contentStyle={{
                              background: 'var(--popover)',
                              border: '1px solid var(--border)',
                              borderRadius: '0.625rem',
                              color: 'var(--popover-foreground)',
                              fontSize: '0.8125rem',
                            }}
                          />
                          <Legend wrapperStyle={{ fontSize: '0.75rem' }} />
                          <Bar dataKey="Confirmed" stackId="a" fill="var(--primary)" isAnimationActive={!prefersReduced} animationBegin={0} animationDuration={460} />
                          <Bar dataKey="Completed" stackId="a" fill="var(--navy)" isAnimationActive={!prefersReduced} animationBegin={0} animationDuration={460} />
                          <Bar dataKey="Pending" stackId="a" fill="var(--waiting)" isAnimationActive={!prefersReduced} animationBegin={0} animationDuration={460} />
                          <Bar dataKey="Cancelled" stackId="a" fill="var(--away)" radius={[4, 4, 0, 0]} isAnimationActive={!prefersReduced} animationBegin={0} animationDuration={460} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </Panel>
                </MotionItem>

                <MotionItem>
                <Panel title="Booking source distribution" description="Where appointments originated">
                  {sourceChartData.length === 0 ? (
                    <Empty>No booking sources recorded yet.</Empty>
                  ) : (
                    <div className="grid gap-4 p-5">
                      <div className="h-52" role="img" aria-label="Booking source donut chart">
                        <ResponsiveContainer width="100%" height="100%">
                          <PieChart>
                            <Pie
                              data={sourceChartData}
                              dataKey="value"
                              nameKey="name"
                              innerRadius={52}
                              outerRadius={80}
                              paddingAngle={2}
                              isAnimationActive={!prefersReduced}
                              animationBegin={0}
                              animationDuration={480}
                            >
                              {sourceChartData.map((entry) => <Cell key={entry.name} fill={entry.fill} />)}
                            </Pie>
                            <Tooltip
                              contentStyle={{
                                background: 'var(--popover)',
                                border: '1px solid var(--border)',
                                borderRadius: '0.625rem',
                                color: 'var(--popover-foreground)',
                                fontSize: '0.8125rem',
                              }}
                            />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                      <ul className="divide-y divide-border text-sm">
                        {sourceChartData.map((s) => (
                          <li key={s.name} className="flex items-center justify-between gap-3 py-2">
                            <span className="inline-flex items-center gap-2 font-medium text-foreground">
                              <span aria-hidden className="size-2.5 rounded-full" style={{ background: s.fill }} />
                              {s.name}
                            </span>
                            <span className="font-semibold text-foreground tabular-nums">{s.value.toLocaleString('en-IN')}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </Panel>
                </MotionItem>
              </MotionStagger>

              <Panel title="Doctor-wise table">
                {data.byDoctor.length === 0 ? (
                  <Empty>No appointments recorded yet.</Empty>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="bg-muted/45 hover:bg-muted/45">
                          <TableHead className="pl-5">Doctor</TableHead>
                          <TableHead className="text-right">Total</TableHead>
                          <TableHead className="text-right">Pending</TableHead>
                          <TableHead className="text-right">Confirmed</TableHead>
                          <TableHead className="text-right">Completed</TableHead>
                          <TableHead className="text-right">Cancelled</TableHead>
                          <TableHead className="pr-5 text-right">No-show</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.byDoctor.map((d) => (
                          <TableRow key={d.doctorId} className="hover:bg-accent/45">
                            <TableCell className="pl-5 font-medium">{d.displayName}</TableCell>
                            <TableCell className="text-right font-semibold tabular-nums">{d.total}</TableCell>
                            <TableCell className="text-right tabular-nums">{d.pendingApproval}</TableCell>
                            <TableCell className="text-right tabular-nums">{d.confirmed}</TableCell>
                            <TableCell className="text-right tabular-nums">{d.completed}</TableCell>
                            <TableCell className="text-right tabular-nums">{d.cancelled}</TableCell>
                            <TableCell className="pr-5 text-right tabular-nums">{d.noShow}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </Panel>
            </div>
          )
        }}
      </Loaded>
    </>
  )
}

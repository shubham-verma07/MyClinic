import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, Clock3, Megaphone, RefreshCw, SkipForward, Ticket, Users, XCircle } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import { EmptyState, Filter, Loaded, PageHeader, Panel } from '@/components/common'
import { Button } from '@/components/ui/button'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { Input } from '@/components/ui/input'
import { KpiCard } from '@/components/ui/kpi-card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api, query } from '@/lib/api'
import { formatMinutes, type QueueSummaryResponse } from '@/lib/queue'
import { doctorNamesQuery } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import { branchesQuery } from '@/pages/clinic/branches'

const VOLUME_CHART_CONFIG = {
  count: { label: 'Tokens', color: 'var(--primary)' },
} satisfies ChartConfig

export function QueueSummaryPage() {
  const clinic = useClinic()
  const base = `/c/${clinic.id}`
  const [date, setDate] = useState(() => new Date().toLocaleDateString('en-CA', { timeZone: clinic.timezone }))
  const [branchId, setBranchId] = useState('')
  const [doctorId, setDoctorId] = useState('')

  const branches = useQuery(branchesQuery(clinic.id))
  const doctors = useQuery({ ...doctorNamesQuery(clinic.id), enabled: clinic.can('doctor:read-all') })
  const summary = useQuery({
    queryKey: ['clinic', clinic.id, 'queue-summary', { date, branchId, doctorId }],
    refetchInterval: 15_000,
    queryFn: () => api<QueueSummaryResponse>(
      `/patient-queue/summary${query({
        date: date || undefined,
        branchId: branchId || undefined,
        doctorId: doctorId || undefined,
      })}`,
      { clinicId: clinic.id },
    ),
  })

  const branchOptions = Object.fromEntries((branches.data ?? []).map((b) => [b.id, b.name]))
  const doctorOptions = Object.fromEntries((doctors.data?.items ?? []).map((d) => [d.id, d.displayName]))

  return (
    <div className="space-y-6">
      <PageHeader
        title="Aaj Ka Hisaab"
        eyebrow="Daily queue summary"
        note="Live operational counts calculated directly from today's clinic tokens."
      >
        <Button asChild variant="outline">
          <Link to={`${base}/queue`}>Back to live queue</Link>
        </Button>
        <Button variant="outline" onClick={() => void summary.refetch()}>
          <RefreshCw aria-hidden />
          Refresh
        </Button>
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2.5">
        <Input type="date" aria-label="Summary date" value={date} onChange={(e) => setDate(e.target.value)} className="w-40" />
        {Object.keys(branchOptions).length > 1 && (
          <Filter label="Branch" all="All branches" options={branchOptions} value={branchId} onChange={setBranchId} />
        )}
        {clinic.can('doctor:read-all') && (
          <Filter label="Doctor" all="All doctors" options={doctorOptions} value={doctorId} onChange={setDoctorId} />
        )}
      </div>

      <Loaded query={summary}>
        {(data) => (
          <div className="space-y-6">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <KpiCard item={{ label: 'Total tokens', value: data.totals.total, note: `${data.totals.walkIns} walk-in · ${data.totals.booked} booked`, icon: Ticket, tone: 'primary' }} />
              <KpiCard item={{ label: 'Waiting', value: data.totals.waiting, note: `${data.totals.called} called · ${data.totals.inConsultation} in room`, icon: Users, tone: 'amber' }} />
              <KpiCard item={{ label: 'Completed', value: data.totals.completed, note: `Avg consult ${formatMinutes(data.totals.averageConsultationMinutes)}`, icon: CheckCircle2, tone: 'primary' }} />
              <KpiCard item={{ label: 'Average wait', value: data.totals.averageWaitMinutes !== null ? `${data.totals.averageWaitMinutes}m` : '—', note: `${data.totals.skipped} skipped · ${data.totals.cancelled + data.totals.noShow} cancelled/no-show`, icon: Clock3 }} />
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <KpiCard item={{ label: 'Called', value: data.totals.called, icon: Megaphone, tone: 'primary' }} />
              <KpiCard item={{ label: 'Skipped', value: data.totals.skipped, icon: SkipForward, tone: 'amber' }} />
              <KpiCard item={{ label: 'Cancelled & no-show', value: data.totals.cancelled + data.totals.noShow, note: `${data.totals.cancelled} cancelled · ${data.totals.noShow} no-show`, icon: XCircle, tone: 'danger' }} />
            </div>

            {data.totals.total === 0 ? (
              <EmptyState art="calendar" title="No tokens recorded for this day">
                Choose another date or issue tokens from the live queue desk to view analytics here.
              </EmptyState>
            ) : (
              <>
                <Panel title="Hourly token flow">
                  <div className="p-4">
                    <ChartContainer config={VOLUME_CHART_CONFIG} className="h-60 w-full">
                      <BarChart data={data.hourlyVolume}>
                        <CartesianGrid vertical={false} />
                        <XAxis dataKey="hour" tickLine={false} axisLine={false} />
                        <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={32} />
                        <ChartTooltip content={<ChartTooltipContent />} />
                        <Bar dataKey="count" fill="var(--color-count)" radius={[6, 6, 0, 0]} maxBarSize={64} />
                      </BarChart>
                    </ChartContainer>
                  </div>
                </Panel>

                <Panel title="Doctor-wise queue summary">
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Doctor</TableHead>
                          <TableHead className="text-right">Total</TableHead>
                          <TableHead className="text-right">Waiting</TableHead>
                          <TableHead className="text-right">Completed</TableHead>
                          <TableHead className="text-right">Skipped</TableHead>
                          <TableHead className="text-right">Cancelled</TableHead>
                          <TableHead className="text-right">Avg wait</TableHead>
                          <TableHead className="text-right">Avg consult</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.byDoctor.map((d) => (
                          <TableRow key={d.doctorId}>
                            <TableCell>
                              <p className="font-medium text-foreground">{d.displayName}</p>
                              <p className="text-xs text-muted-foreground">{d.branches.join(', ')}</p>
                            </TableCell>
                            <TableCell className="text-right font-semibold tabular-nums">{d.total}</TableCell>
                            <TableCell className="text-right tabular-nums">{d.waiting}</TableCell>
                            <TableCell className="text-right tabular-nums">{d.completed}</TableCell>
                            <TableCell className="text-right tabular-nums">{d.skipped}</TableCell>
                            <TableCell className="text-right tabular-nums">{d.cancelled + d.noShow}</TableCell>
                            <TableCell className="text-right tabular-nums">{formatMinutes(d.averageWaitMinutes)}</TableCell>
                            <TableCell className="text-right tabular-nums">{formatMinutes(d.averageConsultationMinutes)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </Panel>

                <Panel title="Branch-wise queue summary">
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Branch</TableHead>
                          <TableHead className="text-right">Total</TableHead>
                          <TableHead className="text-right">Walk-in</TableHead>
                          <TableHead className="text-right">Booked</TableHead>
                          <TableHead className="text-right">Waiting</TableHead>
                          <TableHead className="text-right">Completed</TableHead>
                          <TableHead className="text-right">Avg wait</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.byBranch.map((br) => (
                          <TableRow key={br.branchId}>
                            <TableCell className="font-medium text-foreground">{br.name}</TableCell>
                            <TableCell className="text-right font-semibold tabular-nums">{br.total}</TableCell>
                            <TableCell className="text-right tabular-nums">{br.walkIns}</TableCell>
                            <TableCell className="text-right tabular-nums">{br.booked}</TableCell>
                            <TableCell className="text-right tabular-nums">{br.waiting}</TableCell>
                            <TableCell className="text-right tabular-nums">{br.completed}</TableCell>
                            <TableCell className="text-right tabular-nums">{formatMinutes(br.averageWaitMinutes)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </Panel>
              </>
            )}
          </div>
        )}
      </Loaded>
    </div>
  )
}

import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Download, ShieldAlert } from 'lucide-react'
import { Link } from 'react-router'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { toast } from 'sonner'
import { Empty, Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import {
  downloadAuthedFile,
  formatPaise,
  labelize,
  type RevenueReport,
} from '@/lib/contracts'

export function BusinessOverviewPage() {
  const report = useQuery({
    queryKey: ['platform', 'reports', 'revenue'],
    queryFn: () => api<RevenueReport>('/platform/reports/revenue'),
  })

  return (
    <>
      <PageHeader
        title="Business overview"
        note="Annual service contracts, invoicing, verified cash collections, and manual license governance"
      >
        <Button
          variant="outline"
          onClick={() =>
            downloadAuthedFile('/platform/reports/revenue?format=csv', 'revenue-report.csv')
              .catch((e: Error) => toast.error(e.message))
          }
        >
          <Download aria-hidden className="size-4" />
          Export CSV
        </Button>
        <Button asChild>
          <Link to="/platform/contracts">
            Manage contracts
            <ArrowRight aria-hidden className="size-4" />
          </Link>
        </Button>
      </PageHeader>

      <Loaded query={report}>
        {(r) => (
          <div className="grid gap-6">
            <section aria-label="Financial summary" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border bg-card p-4">
                <p className="text-xs font-medium text-muted-foreground">Contract value</p>
                <p className="mt-1 font-heading text-2xl font-bold tabular-nums">{formatPaise(r.contractValuePaise)}</p>
                <p className="mt-1 text-xs text-muted-foreground">{r.totalContracts} total · {r.activeContracts} active</p>
              </div>
              <div className="rounded-xl border bg-card p-4">
                <p className="text-xs font-medium text-muted-foreground">Total invoiced</p>
                <p className="mt-1 font-heading text-2xl font-bold tabular-nums">{formatPaise(r.invoicedPaise)}</p>
                <p className="mt-1 text-xs text-muted-foreground">Includes {formatPaise(r.totalTaxInvoicedPaise)} GST</p>
              </div>
              <div className="rounded-xl border bg-card p-4">
                <p className="text-xs font-medium text-muted-foreground">Net collected</p>
                <p className="mt-1 font-heading text-2xl font-bold text-primary tabular-nums">{formatPaise(r.netCollectedPaise)}</p>
                <p className="mt-1 text-xs text-muted-foreground">Refunds: {formatPaise(r.totalRefundedPaise)}</p>
              </div>
              <div className="rounded-xl border bg-card p-4">
                <p className="text-xs font-medium text-muted-foreground">Outstanding balance</p>
                <p className="mt-1 font-heading text-2xl font-bold tabular-nums">{formatPaise(r.outstandingPaise)}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {r.pendingVerificationCount} awaiting verification ({formatPaise(r.pendingVerificationPaise)})
                </p>
              </div>
            </section>

            <div className="flex items-start gap-3 rounded-xl border border-pending/40 bg-pending/15 px-4 py-3 text-sm text-foreground">
              <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-pending-foreground" />
              <p>
                <strong>Governance policy:</strong> Annual contract model only — no recurring auto-debit or automatic
                license suspension. {r.disclaimer}
              </p>
            </div>

            <div className="grid gap-6 lg:grid-cols-3">
              <div className="lg:col-span-2">
                <Panel title="Monthly verified cash collections">
                  {r.monthlyCollections.length === 0 ? (
                    <Empty>No verified payments recorded yet.</Empty>
                  ) : (
                    <div className="h-72 p-4">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          data={r.monthlyCollections.map((m) => ({
                            month: m.month,
                            rupees: Math.round(m.amountPaise / 100),
                          }))}
                        >
                          <CartesianGrid strokeDasharray="3 3" vertical={false} />
                          <XAxis dataKey="month" />
                          <YAxis />
                          <Tooltip formatter={(value) => `₹${Number(value ?? 0).toLocaleString('en-IN')}`} />
                          <Bar dataKey="rupees" name="Collected (INR)" fill="var(--color-primary)" maxBarSize={48} radius={[6, 6, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </Panel>
              </div>

              <div className="grid gap-6">
                <Panel title="Contract status">
                  <div className="grid gap-2.5 p-4 text-sm">
                    {Object.entries(r.contractStatusCounts).length === 0 ? (
                      <p className="text-muted-foreground">No contracts yet.</p>
                    ) : Object.entries(r.contractStatusCounts).map(([status, count]) => (
                      <div key={status} className="flex items-center justify-between">
                        <span>{labelize(status)}</span>
                        <StatusBadge tone={status === 'ACTIVE' ? 'good' : status === 'EXPIRED' || status === 'SUSPENDED' ? 'alert' : 'waiting'}>
                          {count}
                        </StatusBadge>
                      </div>
                    ))}
                  </div>
                </Panel>

                <Panel title="Quick actions">
                  <div className="grid gap-2 p-4">
                    <Button variant="outline" asChild className="justify-between">
                      <Link to="/platform/payments">Verify pending payments <span>{r.pendingVerificationCount}</span></Link>
                    </Button>
                    <Button variant="outline" asChild className="justify-between">
                      <Link to="/platform/renewals">Expiring soon <span>{r.expiringSoonContracts}</span></Link>
                    </Button>
                    <Button variant="outline" asChild className="justify-between">
                      <Link to="/platform/licenses">Manage clinic licenses <span>{r.expiredContracts} expired</span></Link>
                    </Button>
                    <Button variant="outline" asChild className="justify-start">
                      <Link to="/platform/service-pricing">Packages, GST & billing profile</Link>
                    </Button>
                  </div>
                </Panel>
              </div>
            </div>
          </div>
        )}
      </Loaded>
    </>
  )
}

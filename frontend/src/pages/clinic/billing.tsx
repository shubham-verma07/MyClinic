import { useQuery } from '@tanstack/react-query'
import { Empty, Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { api } from '@/lib/api'
import { formatDate } from '@/lib/format'
import { useClinic } from '@/lib/session'
import type { ClinicBillingOverview, SubscriptionStatus } from '@/lib/types'
import { formatMoney } from '@/pages/platform/billing'

const SUB_TONES: Record<SubscriptionStatus, 'good' | 'waiting' | 'alert' | 'off'> = {
  ACTIVE: 'good',
  TRIALING: 'waiting',
  PAST_DUE: 'alert',
  CANCELLED: 'off',
}
const SUB_LABELS: Record<SubscriptionStatus, string> = {
  ACTIVE: 'Active',
  TRIALING: 'Trial',
  PAST_DUE: 'Past due',
  CANCELLED: 'Cancelled',
}

function UsageCard({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : null
  const near = pct !== null && pct >= 90
  return (
    <div className="grid gap-2 rounded-xl border bg-card p-4">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="font-heading text-xl font-bold tabular-nums">
          {used}
          <span className="text-sm font-normal text-muted-foreground"> / {limit ?? '∞'}</span>
        </p>
      </div>
      {pct !== null && (
        <div aria-label={`${label}: ${used} of ${limit}`} className="h-2 overflow-hidden rounded-full bg-muted">
          <div
            className={near ? 'h-full rounded-full bg-destructive transition-all' : 'h-full rounded-full bg-primary transition-all'}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  )
}

export function ClinicBillingPage() {
  const clinic = useClinic()
  const billing = useQuery({
    queryKey: ['clinic', clinic.id, 'billing', 'subscription'],
    queryFn: () => api<ClinicBillingOverview>('/clinic/billing/subscription', { clinicId: clinic.id }),
  })

  return (
    <>
      <PageHeader title="Plan & usage" note={clinic.name} />
      <Loaded query={billing}>
        {({ subscription, usage }) => (
          <div className="grid min-w-0 max-w-4xl gap-6">
            <Panel title="Current plan">
              {!subscription ? (
                <Empty>No subscription plan has been assigned yet. Usage limits are not currently restricted.</Empty>
              ) : (
                <div className="grid gap-4 p-5 sm:grid-cols-3">
                  <div>
                    <p className="text-xs text-muted-foreground">Plan</p>
                    <p className="mt-1 font-heading text-xl font-bold">{subscription.plan.name}</p>
                    {subscription.plan.description && <p className="text-sm text-muted-foreground">{subscription.plan.description}</p>}
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Price & status</p>
                    <p className="mt-1 font-medium tabular-nums">{formatMoney(subscription.plan.monthlyPrice, subscription.plan.currency)} / month</p>
                    <div className="mt-1.5">
                      <StatusBadge tone={SUB_TONES[subscription.status]}>{SUB_LABELS[subscription.status]}</StatusBadge>
                    </div>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Current period ends</p>
                    <p className="mt-1 font-medium tabular-nums">
                      {subscription.currentPeriodEnd ? formatDate(subscription.currentPeriodEnd, clinic.timezone) : '—'}
                    </p>
                  </div>
                </div>
              )}
            </Panel>

            <section aria-label="Plan usage" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <UsageCard label="Active branches" used={usage.branches} limit={subscription?.plan.maxBranches ?? null} />
              <UsageCard label="Active & invited staff" used={usage.staff} limit={subscription?.plan.maxStaff ?? null} />
              <UsageCard label="Active doctors" used={usage.doctors} limit={subscription?.plan.maxDoctors ?? null} />
              <UsageCard label="Active patients" used={usage.patients} limit={null} />
            </section>
          </div>
        )}
      </Loaded>
    </>
  )
}

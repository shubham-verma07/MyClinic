import { useMutation, useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Empty, Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/api'
import { queryClient } from '@/lib/session'
import type { SubscriptionPlan } from '@/lib/types'

export function formatMoney(minorUnits: number, currency = 'INR') {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: minorUnits % 100 === 0 ? 0 : 2 }).format(minorUnits / 100)
}

export function PlatformBillingPage() {
  const [editing, setEditing] = useState<SubscriptionPlan | 'new' | null>(null)
  const plans = useQuery({
    queryKey: ['platform', 'billing', 'plans'],
    queryFn: () => api<SubscriptionPlan[]>('/platform/billing/plans'),
  })

  return (
    <>
      <PageHeader title="Plans & billing" note="Subscription plans and clinic limits">
        <Button onClick={() => setEditing('new')}>
          <Plus aria-hidden className="size-4" />
          New plan
        </Button>
      </PageHeader>
      <Panel title="Subscription plans">
        <Loaded query={plans}>
          {(items) => items.length === 0 ? (
            <Empty>No subscription plans created yet. Clinics without an assigned plan have no enforced caps.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Plan</TableHead>
                    <TableHead>Code</TableHead>
                    <TableHead>Monthly price</TableHead>
                    <TableHead>Limits</TableHead>
                    <TableHead>Clinics</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell>
                        <p className="font-medium">{p.name}</p>
                        {p.description && <p className="text-xs text-muted-foreground">{p.description}</p>}
                      </TableCell>
                      <TableCell className="font-mono text-sm">{p.code}</TableCell>
                      <TableCell className="tabular-nums">{formatMoney(p.monthlyPrice, p.currency)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground tabular-nums">
                        {p.maxBranches ?? '∞'} branches · {p.maxStaff ?? '∞'} staff · {p.maxDoctors ?? '∞'} doctors
                      </TableCell>
                      <TableCell className="tabular-nums">{p.subscriptionCount ?? 0}</TableCell>
                      <TableCell><StatusBadge tone={p.isActive ? 'good' : 'off'}>{p.isActive ? 'Active' : 'Archived'}</StatusBadge></TableCell>
                      <TableCell className="text-right">
                        <Button variant="outline" size="sm" onClick={() => setEditing(p)}>Edit</Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </Loaded>
      </Panel>
      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open) setEditing(null) }}>
        <DialogContent className="sm:max-w-lg">
          {editing && (
            <PlanForm
              plan={editing === 'new' ? null : editing}
              onDone={async () => {
                setEditing(null)
                await queryClient.invalidateQueries({ queryKey: ['platform', 'billing', 'plans'] })
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

function PlanForm({ plan, onDone }: { plan: SubscriptionPlan | null; onDone: () => void }) {
  const [code, setCode] = useState(plan?.code ?? '')
  const [name, setName] = useState(plan?.name ?? '')
  const [description, setDescription] = useState(plan?.description ?? '')
  const [priceRupees, setPriceRupees] = useState(plan ? String(plan.monthlyPrice / 100) : '0')
  const [maxBranches, setMaxBranches] = useState(plan?.maxBranches ? String(plan.maxBranches) : '')
  const [maxStaff, setMaxStaff] = useState(plan?.maxStaff ? String(plan.maxStaff) : '')
  const [maxDoctors, setMaxDoctors] = useState(plan?.maxDoctors ? String(plan.maxDoctors) : '')
  const [isActive, setIsActive] = useState(plan?.isActive ?? true)
  const [error, setError] = useState<string | null>(null)

  const save = useMutation({
    mutationFn: () => {
      const monthlyPrice = Math.round(Number(priceRupees) * 100)
      const parseLimit = (v: string) => (v.trim() === '' ? null : Number(v))
      const payload = {
        name: name.trim(),
        description: description.trim() || null,
        monthlyPrice,
        maxBranches: parseLimit(maxBranches),
        maxStaff: parseLimit(maxStaff),
        maxDoctors: parseLimit(maxDoctors),
        ...(plan ? { isActive } : { code: code.trim().toLowerCase(), currency: 'INR' }),
      }
      return plan
        ? api(`/platform/billing/plans/${plan.id}`, { method: 'PATCH', body: payload })
        : api('/platform/billing/plans', { method: 'POST', body: payload })
    },
    onSuccess: () => {
      toast.success(plan ? 'Plan updated.' : 'Plan created.')
      onDone()
    },
    onError: (err: Error) => setError(err.message),
  })

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        setError(null)
        const rupees = Number(priceRupees)
        if (!Number.isFinite(rupees) || rupees < 0) {
          setError('Enter a valid non-negative monthly price.')
          return
        }
        save.mutate()
      }}
      className="grid gap-4"
    >
      <DialogHeader>
        <DialogTitle>{plan ? `Edit ${plan.name}` : 'Create subscription plan'}</DialogTitle>
        <DialogDescription>Leave any limit blank for unlimited capacity.</DialogDescription>
      </DialogHeader>
      {error && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        {!plan && (
          <div className="grid gap-2">
            <Label htmlFor="plan-code">Code</Label>
            <Input id="plan-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="starter" required />
          </div>
        )}
        <div className="grid gap-2">
          <Label htmlFor="plan-name">Name</Label>
          <Input id="plan-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Starter" required />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="plan-price">Monthly price (INR)</Label>
          <Input id="plan-price" type="number" min={0} step="0.01" value={priceRupees} onChange={(e) => setPriceRupees(e.target.value)} required className="tabular-nums" />
        </div>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="plan-desc">Description (optional)</Label>
        <Textarea id="plan-desc" rows={2} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="grid gap-2">
          <Label htmlFor="plan-branches">Max branches</Label>
          <Input id="plan-branches" type="number" min={1} value={maxBranches} onChange={(e) => setMaxBranches(e.target.value)} placeholder="Unlimited" className="tabular-nums" />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="plan-staff">Max staff</Label>
          <Input id="plan-staff" type="number" min={1} value={maxStaff} onChange={(e) => setMaxStaff(e.target.value)} placeholder="Unlimited" className="tabular-nums" />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="plan-doctors">Max doctors</Label>
          <Input id="plan-doctors" type="number" min={1} value={maxDoctors} onChange={(e) => setMaxDoctors(e.target.value)} placeholder="Unlimited" className="tabular-nums" />
        </div>
      </div>
      {plan && (
        <label className="flex items-center gap-2.5 text-sm">
          <Checkbox checked={isActive} onCheckedChange={(v) => setIsActive(v === true)} />
          <span>Active and available for assignment</span>
        </label>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : plan ? 'Save plan' : 'Create plan'}</Button>
      </DialogFooter>
    </form>
  )
}

import { useMutation, useQuery } from '@tanstack/react-query'
import { Download, Plus, RefreshCw, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Empty, Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/api'
import {
  contractTone,
  downloadAuthedFile,
  formatPaise,
  labelize,
  type ClinicContract,
  type ServicePackage,
} from '@/lib/contracts'
import { queryClient } from '@/lib/session'

interface ClinicOption { id: string; name: string; slug: string }

export function ContractsPage() {
  const [statusFilter, setStatusFilter] = useState<string>('ALL')
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [actionModal, setActionModal] = useState<{ id: string; action: 'suspend' | 'terminate' | 'renew'; number: string } | null>(null)

  const contracts = useQuery({
    queryKey: ['platform', 'contracts', statusFilter, search],
    queryFn: () => {
      const qs = new URLSearchParams()
      if (statusFilter !== 'ALL') qs.set('status', statusFilter)
      if (search.trim()) qs.set('search', search.trim())
      const s = qs.toString()
      return api<ClinicContract[]>(`/platform/contracts${s ? `?${s}` : ''}`)
    },
  })

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['platform', 'contracts'] })

  const simpleTransition = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'approve' | 'activate' }) =>
      api(`/platform/contracts/${id}/${action}`, { method: 'POST', body: {} }),
    onSuccess: async (_, vars) => {
      toast.success(vars.action === 'activate' ? 'Contract activated and license issued.' : 'Contract approved.')
      await refresh()
      await queryClient.invalidateQueries({ queryKey: ['platform', 'licenses'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <>
      <PageHeader
        title="Annual contracts"
        note="Create, approve, activate, renew, and export clinic service contracts. Payments never auto-activate contracts."
      >
        <Button onClick={() => setCreating(true)}>
          <Plus aria-hidden className="size-4" />
          New contract
        </Button>
      </PageHeader>

      <div className="mb-4 flex flex-wrap gap-3">
        <Input
          aria-label="Search contracts"
          placeholder="Search contract # or clinic name"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="max-w-xs"
        />
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger aria-label="Filter contracts by status" className="w-48"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All statuses</SelectItem>
            {['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'ACTIVE', 'EXPIRING_SOON', 'EXPIRED', 'SUSPENDED', 'TERMINATED', 'RENEWAL_PENDING', 'RENEWED'].map((s) => (
              <SelectItem key={s} value={s}>{labelize(s)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <Panel title="Clinic service contracts">
        <Loaded query={contracts}>
          {(rows) => rows.length === 0 ? (
            <Empty>No contracts match your filter yet.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Contract #</TableHead>
                    <TableHead>Clinic</TableHead>
                    <TableHead>Period</TableHead>
                    <TableHead>Payable</TableHead>
                    <TableHead>Outstanding</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell>
                        <button type="button" onClick={() => setActiveId(c.id)} className="font-mono text-sm font-medium text-primary hover:underline">
                          {c.contractNumber}
                        </button>
                      </TableCell>
                      <TableCell>
                        <p className="font-medium">{c.clinicLegalName}</p>
                        {c.licenseReference && <p className="font-mono text-xs text-muted-foreground">{c.licenseReference}</p>}
                      </TableCell>
                      <TableCell className="text-sm tabular-nums">{c.startDate} → {c.endDate}</TableCell>
                      <TableCell className="tabular-nums">{formatPaise(c.finalPayablePaise)}</TableCell>
                      <TableCell className="tabular-nums">{formatPaise(c.balance.outstandingPaise)}</TableCell>
                      <TableCell>
                        <StatusBadge tone={contractTone(c.status)}>{labelize(c.status)}</StatusBadge>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1.5">
                          {(c.status === 'DRAFT' || c.status === 'PENDING_APPROVAL') && (
                            <Button size="sm" variant="outline" disabled={simpleTransition.isPending} onClick={() => simpleTransition.mutate({ id: c.id, action: 'approve' })}>
                              Approve
                            </Button>
                          )}
                          {(c.status === 'APPROVED' || c.status === 'SUSPENDED') && (
                            <Button size="sm" disabled={simpleTransition.isPending} onClick={() => simpleTransition.mutate({ id: c.id, action: 'activate' })}>
                              <ShieldCheck aria-hidden className="size-3.5" />
                              Activate
                            </Button>
                          )}
                          {(c.status === 'ACTIVE' || c.status === 'EXPIRING_SOON' || c.status === 'EXPIRED') && (
                            <Button size="sm" variant="outline" onClick={() => setActionModal({ id: c.id, action: 'renew', number: c.contractNumber })}>
                              <RefreshCw aria-hidden className="size-3.5" />
                              Renew
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Download PDF for ${c.contractNumber}`}
                            onClick={() => downloadAuthedFile(`/platform/contracts/${c.id}/pdf`, `${c.contractNumber}.pdf`).catch((e: Error) => toast.error(e.message))}
                          >
                            <Download className="size-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </Loaded>
      </Panel>

      <CreateContractDialog open={creating} onClose={() => setCreating(false)} onCreated={refresh} />
      <ContractDetailDialog
        contractId={activeId}
        onClose={() => setActiveId(null)}
        onAction={(id, action, number) => setActionModal({ id, action, number })}
      />
      <ContractActionDialog
        target={actionModal}
        onClose={() => setActionModal(null)}
        onDone={async () => {
          setActionModal(null)
          setActiveId(null)
          await refresh()
        }}
      />
    </>
  )
}

function CreateContractDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const clinics = useQuery({
    queryKey: ['platform', 'clinics', 'picker'],
    enabled: open,
    queryFn: async () => {
      const res = await api<{ items: ClinicOption[] } | ClinicOption[]>('/platform/clinics?pageSize=100')
      return Array.isArray(res) ? res : (res.items ?? [])
    },
  })
  const packages = useQuery({
    queryKey: ['platform', 'service-packages'],
    enabled: open,
    queryFn: () => api<ServicePackage[]>('/platform/service-packages'),
  })

  const [tenantId, setTenantId] = useState('')
  const [packageId, setPackageId] = useState('none')
  const [clinicLegalName, setClinicLegalName] = useState('')
  const [clinicAddress, setClinicAddress] = useState('')
  const [stateCode, setStateCode] = useState('27')
  const [rep, setRep] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10))
  const [durationMonths, setDurationMonths] = useState('12')
  const [amountRupees, setAmountRupees] = useState('30000')
  const [discountRupees, setDiscountRupees] = useState('0')
  const [terms, setTerms] = useState('Annual contract. Manual renewal approval required.')

  const create = useMutation({
    mutationFn: () => api('/platform/contracts', {
      method: 'POST',
      body: {
        tenantId,
        packageId: packageId === 'none' ? null : packageId,
        clinicLegalName: clinicLegalName.trim(),
        clinicAddress: clinicAddress.trim(),
        placeOfSupplyStateCode: stateCode.trim(),
        authorizedRepresentative: rep.trim(),
        contactEmail: email.trim(),
        contactPhone: phone.trim(),
        startDate,
        durationMonths: Number(durationMonths) || 12,
        discountPaise: Math.round((Number(discountRupees) || 0) * 100),
        paymentTerms: terms.trim() || undefined,
        items: [{
          description: 'Annual DocDin Software Service',
          itemKind: 'BASE_SERVICE',
          quantity: 1,
          unitPricePaise: Math.round((Number(amountRupees) || 0) * 100),
        }],
      },
    }),
    onSuccess: async () => {
      toast.success('Draft contract created.')
      onClose()
      await onCreated()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>New annual contract</DialogTitle>
          <DialogDescription>Created as DRAFT. Separate Super Admin approval and activation are required.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="cc-clinic">Clinic</Label>
            <Select value={tenantId} onValueChange={(v) => {
              setTenantId(v)
              const found = clinics.data?.find((c) => c.id === v)
              if (found && !clinicLegalName) setClinicLegalName(found.name)
            }}>
              <SelectTrigger id="cc-clinic"><SelectValue placeholder="Select clinic" /></SelectTrigger>
              <SelectContent>
                {(clinics.data ?? []).map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="cc-pkg">Service package (optional)</Label>
            <Select value={packageId} onValueChange={(v) => {
              setPackageId(v)
              const p = packages.data?.find((x) => x.id === v)
              if (p) setAmountRupees(String(p.baseAnnualFeePaise / 100))
            }}>
              <SelectTrigger id="cc-pkg"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Custom / no package</SelectItem>
                {(packages.data ?? []).map((p) => (
                  <SelectItem key={p.id} value={p.id}>{p.name} ({formatPaise(p.baseAnnualFeePaise)})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cc-legal">Legal name</Label>
            <Input id="cc-legal" value={clinicLegalName} onChange={(e) => setClinicLegalName(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cc-state">Place of supply code</Label>
            <Input id="cc-state" maxLength={2} value={stateCode} onChange={(e) => setStateCode(e.target.value)} placeholder="27" />
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="cc-addr">Billing address</Label>
            <Input id="cc-addr" value={clinicAddress} onChange={(e) => setClinicAddress(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cc-rep">Authorized representative</Label>
            <Input id="cc-rep" value={rep} onChange={(e) => setRep(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cc-phone">Contact phone</Label>
            <Input id="cc-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91..." />
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="cc-email">Contact email</Label>
            <Input id="cc-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cc-start">Start date</Label>
            <Input id="cc-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cc-dur">Duration (months)</Label>
            <Input id="cc-dur" type="number" min={1} max={60} value={durationMonths} onChange={(e) => setDurationMonths(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cc-amt">Annual fee (INR)</Label>
            <Input id="cc-amt" type="number" min={0} value={amountRupees} onChange={(e) => setAmountRupees(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cc-disc">Discount (INR)</Label>
            <Input id="cc-disc" type="number" min={0} value={discountRupees} onChange={(e) => setDiscountRupees(e.target.value)} />
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="cc-terms">Payment terms</Label>
            <Textarea id="cc-terms" rows={2} value={terms} onChange={(e) => setTerms(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!tenantId || !clinicLegalName || !rep || !email || create.isPending} onClick={() => create.mutate()}>
            Create draft
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ContractDetailDialog({
  contractId,
  onClose,
  onAction,
}: {
  contractId: string | null
  onClose: () => void
  onAction: (id: string, action: 'suspend' | 'terminate' | 'renew', number: string) => void
}) {
  const detail = useQuery({
    queryKey: ['platform', 'contract', contractId],
    enabled: Boolean(contractId),
    queryFn: () => api<ClinicContract>(`/platform/contracts/${contractId}`),
  })

  return (
    <Dialog open={Boolean(contractId)} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <Loaded query={detail}>
          {(c) => (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2 font-mono">
                  {c.contractNumber}
                  <StatusBadge tone={contractTone(c.status)}>{labelize(c.status)}</StatusBadge>
                </DialogTitle>
                <DialogDescription>{c.clinicLegalName} · {c.startDate} to {c.endDate}</DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 text-sm">
                <div className="grid grid-cols-2 gap-3 rounded-lg border p-3 sm:grid-cols-4">
                  <div><p className="text-xs text-muted-foreground">Subtotal</p><p className="font-semibold tabular-nums">{formatPaise(c.subtotalPaise)}</p></div>
                  <div><p className="text-xs text-muted-foreground">Discount</p><p className="font-semibold tabular-nums">-{formatPaise(c.discountPaise)}</p></div>
                  <div><p className="text-xs text-muted-foreground">GST</p><p className="font-semibold tabular-nums">{formatPaise(c.taxAmountPaise)}</p></div>
                  <div><p className="text-xs text-muted-foreground">Final payable</p><p className="font-semibold tabular-nums">{formatPaise(c.finalPayablePaise)}</p></div>
                </div>
                <div className="grid grid-cols-3 gap-3 rounded-lg bg-muted/40 p-3">
                  <div><p className="text-xs text-muted-foreground">Collected</p><p className="font-semibold tabular-nums">{formatPaise(c.balance.verifiedPaidPaise)}</p></div>
                  <div><p className="text-xs text-muted-foreground">Outstanding</p><p className="font-semibold tabular-nums">{formatPaise(c.balance.outstandingPaise)}</p></div>
                  <div><p className="text-xs text-muted-foreground">Payment status</p><p className="font-semibold">{labelize(c.balance.paymentStatus)}</p></div>
                </div>
                {c.history && c.history.length > 0 && (
                  <div>
                    <p className="mb-2 text-xs font-semibold text-muted-foreground">History</p>
                    <ul className="grid gap-1.5 rounded-lg border p-3 text-xs">
                      {c.history.slice(0, 10).map((h) => (
                        <li key={h.id} className="flex flex-wrap justify-between gap-2">
                          <span><strong>{h.action}</strong> → {labelize(h.toStatus)}{h.reason ? ` · ${h.reason}` : ''}</span>
                          <span className="text-muted-foreground">{h.createdAt.slice(0, 10)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
              <DialogFooter className="flex-wrap gap-2">
                {c.status !== 'TERMINATED' && c.status !== 'RENEWED' && (
                  <>
                    {c.status !== 'SUSPENDED' && (
                      <Button variant="outline" onClick={() => onAction(c.id, 'suspend', c.contractNumber)}>Suspend</Button>
                    )}
                    <Button variant="destructive" onClick={() => onAction(c.id, 'terminate', c.contractNumber)}>Terminate</Button>
                  </>
                )}
                <Button variant="outline" onClick={() => downloadAuthedFile(`/platform/contracts/${c.id}/pdf`, `${c.contractNumber}.pdf`).catch((e: Error) => toast.error(e.message))}>
                  <Download aria-hidden className="size-4" />
                  PDF
                </Button>
              </DialogFooter>
            </>
          )}
        </Loaded>
      </DialogContent>
    </Dialog>
  )
}

function ContractActionDialog({
  target,
  onClose,
  onDone,
}: {
  target: { id: string; action: 'suspend' | 'terminate' | 'renew'; number: string } | null
  onClose: () => void
  onDone: () => void
}) {
  const [reason, setReason] = useState('')
  const [startDate, setStartDate] = useState('2028-01-01')
  const [durationMonths, setDurationMonths] = useState('12')

  const run = useMutation({
    mutationFn: () => {
      if (!target) return Promise.resolve()
      if (target.action === 'renew') {
        return api(`/platform/contracts/${target.id}/renew`, {
          method: 'POST',
          body: { startDate, durationMonths: Number(durationMonths) || 12 },
        })
      }
      return api(`/platform/contracts/${target.id}/${target.action}`, {
        method: 'POST',
        body: { reason: reason.trim() },
      })
    },
    onSuccess: () => {
      toast.success(target?.action === 'renew' ? 'Renewal draft contract created.' : `Contract ${target?.action}d.`)
      setReason('')
      onDone()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open={Boolean(target)} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="capitalize">{target?.action} {target?.number}</DialogTitle>
          <DialogDescription>
            {target?.action === 'renew'
              ? 'Creates a linked renewal draft contract and marks the previous contract RENEWED.'
              : 'Requires a written audit reason.'}
          </DialogDescription>
        </DialogHeader>
        {target?.action === 'renew' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="rn-start">New start date</Label>
              <Input id="rn-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="rn-dur">Duration (months)</Label>
              <Input id="rn-dur" type="number" min={1} max={60} value={durationMonths} onChange={(e) => setDurationMonths(e.target.value)} />
            </div>
          </div>
        ) : (
          <div className="grid gap-1.5">
            <Label htmlFor="act-reason">Reason</Label>
            <Textarea id="act-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            variant={target?.action === 'terminate' ? 'destructive' : 'default'}
            disabled={run.isPending || (target?.action !== 'renew' && reason.trim().length < 3)}
            onClick={() => run.mutate()}
          >
            Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

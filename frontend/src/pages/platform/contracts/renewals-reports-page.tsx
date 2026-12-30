import { useMutation, useQuery } from '@tanstack/react-query'
import { Download, Plus } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Empty, Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs } from '@/components/ui/tabs'
import { api } from '@/lib/api'
import {
  contractTone,
  downloadAuthedFile,
  formatPaise,
  labelize,
  type BillingProfile,
  type ContractStatus,
  type RenewalRequest,
  type RevenueReport,
  type ServicePackage,
  type TaxConfig,
} from '@/lib/contracts'
import { queryClient } from '@/lib/session'

export function RenewalsPage() {
  const renewals = useQuery({
    queryKey: ['platform', 'renewals'],
    queryFn: () => api<{
      requests: RenewalRequest[]
      expiringContracts: { id: string; clinicName: string; contractNumber: string; status: ContractStatus; endDate: string; finalPayablePaise: number }[]
    }>('/platform/renewals'),
  })

  const review = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'APPROVED' | 'REJECTED' }) =>
      api(`/platform/renewals/${id}/review`, { method: 'POST', body: { decision } }),
    onSuccess: async () => {
      toast.success('Renewal request reviewed.')
      await queryClient.invalidateQueries({ queryKey: ['platform', 'renewals'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <>
      <PageHeader title="Renewals" note="Manual renewal review queue and contracts nearing or past expiration. Renewals never auto-charge." />
      <Loaded query={renewals}>
        {({ requests, expiringContracts }) => (
          <div className="grid gap-6">
            <Panel title="Clinic renewal requests">
              {requests.length === 0 ? <Empty>No renewal requests submitted yet.</Empty> : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Clinic</TableHead>
                        <TableHead>Contract</TableHead>
                        <TableHead>Requested</TableHead>
                        <TableHead>Notes</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {requests.map((r) => (
                        <TableRow key={r.id}>
                          <TableCell>{r.clinicName}</TableCell>
                          <TableCell className="font-mono text-xs">{r.contractNumber}</TableCell>
                          <TableCell>{r.requestedDurationM} mo</TableCell>
                          <TableCell className="max-w-xs truncate">{r.notes ?? '—'}</TableCell>
                          <TableCell><StatusBadge tone={r.status === 'APPROVED' || r.status === 'COMPLETED' ? 'good' : r.status === 'REJECTED' ? 'alert' : 'waiting'}>{labelize(r.status)}</StatusBadge></TableCell>
                          <TableCell className="text-right">
                            {r.status === 'PENDING' && (
                              <div className="flex justify-end gap-1.5">
                                <Button size="sm" onClick={() => review.mutate({ id: r.id, decision: 'APPROVED' })}>Approve</Button>
                                <Button size="sm" variant="outline" onClick={() => review.mutate({ id: r.id, decision: 'REJECTED' })}>Reject</Button>
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </Panel>

            <Panel title="Expiring soon & expired contracts">
              {expiringContracts.length === 0 ? <Empty>All active contracts are outside the 60-day renewal window.</Empty> : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Contract #</TableHead>
                        <TableHead>Clinic</TableHead>
                        <TableHead>End date</TableHead>
                        <TableHead>Value</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {expiringContracts.map((c) => (
                        <TableRow key={c.id}>
                          <TableCell className="font-mono text-sm">{c.contractNumber}</TableCell>
                          <TableCell>{c.clinicName}</TableCell>
                          <TableCell className="tabular-nums">{c.endDate}</TableCell>
                          <TableCell className="tabular-nums">{formatPaise(c.finalPayablePaise)}</TableCell>
                          <TableCell><StatusBadge tone={contractTone(c.status)}>{labelize(c.status)}</StatusBadge></TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </Panel>
          </div>
        )}
      </Loaded>
    </>
  )
}

export function RevenueReportsPage() {
  const revenue = useQuery({
    queryKey: ['platform', 'reports', 'revenue'],
    queryFn: () => api<RevenueReport>('/platform/reports/revenue'),
  })
  const outstanding = useQuery({
    queryKey: ['platform', 'reports', 'outstanding'],
    queryFn: () => api<{ rows: { contractId: string; contractNumber: string; clinicName: string; status: ContractStatus; endDate: string; finalPayablePaise: number; netCollectedPaise: number; outstandingPaise: number; paymentStatus: string }[]; totalOutstandingPaise: number }>('/platform/reports/outstanding'),
  })

  return (
    <>
      <PageHeader title="Revenue reports" note="Separates Contract Value, Invoiced, Net Collected, and Outstanding balances.">
        <Button variant="outline" onClick={() => downloadAuthedFile('/platform/reports/revenue?format=csv', 'revenue-report.csv').catch((e: Error) => toast.error(e.message))}>
          <Download aria-hidden className="size-4" /> Revenue CSV
        </Button>
        <Button variant="outline" onClick={() => downloadAuthedFile('/platform/reports/outstanding?format=csv', 'outstanding-report.csv').catch((e: Error) => toast.error(e.message))}>
          <Download aria-hidden className="size-4" /> Outstanding CSV
        </Button>
        <Button variant="outline" onClick={() => downloadAuthedFile('/platform/reports/payments?format=csv', 'payments-report.csv').catch((e: Error) => toast.error(e.message))}>
          <Download aria-hidden className="size-4" /> Payments CSV
        </Button>
      </PageHeader>

      <div className="grid gap-6">
        <Panel title="Summary ledger">
          <Loaded query={revenue}>
            {(r) => (
              <div className="overflow-x-auto">
                <Table>
                  <TableBody>
                    {[
                      ['Contract value (excl. draft/terminated)', formatPaise(r.contractValuePaise)],
                      ['Total invoiced', formatPaise(r.invoicedPaise)],
                      ['Total GST invoiced', formatPaise(r.totalTaxInvoicedPaise)],
                      ['Gross verified cash collected', formatPaise(r.grossCollectedPaise)],
                      ['Total refunds processed', formatPaise(r.totalRefundedPaise)],
                      ['Total credit notes issued', formatPaise(r.totalCreditsPaise)],
                      ['Net collected', formatPaise(r.netCollectedPaise)],
                      ['Outstanding balance', formatPaise(r.outstandingPaise)],
                      ['Pending verification', `${formatPaise(r.pendingVerificationPaise)} (${r.pendingVerificationCount})`],
                    ].map(([label, value]) => (
                      <TableRow key={label}>
                        <TableCell className="font-medium">{label}</TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">{value}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </Loaded>
        </Panel>

        <Panel title="Outstanding contracts">
          <Loaded query={outstanding}>
            {(data) => data.rows.length === 0 ? <Empty>No outstanding balances.</Empty> : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Contract</TableHead>
                      <TableHead>Clinic</TableHead>
                      <TableHead>Payable</TableHead>
                      <TableHead>Collected</TableHead>
                      <TableHead>Outstanding</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.map((r) => (
                      <TableRow key={r.contractId}>
                        <TableCell className="font-mono text-sm">{r.contractNumber}</TableCell>
                        <TableCell>{r.clinicName}</TableCell>
                        <TableCell className="tabular-nums">{formatPaise(r.finalPayablePaise)}</TableCell>
                        <TableCell className="tabular-nums">{formatPaise(r.netCollectedPaise)}</TableCell>
                        <TableCell className="font-semibold tabular-nums">{formatPaise(r.outstandingPaise)}</TableCell>
                        <TableCell><StatusBadge tone="waiting">{labelize(r.paymentStatus)}</StatusBadge></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </Loaded>
        </Panel>
      </div>
    </>
  )
}

export function ContractAuditLogsPage() {
  const [tab, setTab] = useState<'contract' | 'financial'>('contract')
  const logs = useQuery({
    queryKey: ['platform', 'contract-audit-logs'],
    queryFn: () => api<{
      contractLogs: { id: string; action: string; actorName: string | null; actorRole: string; createdAt: string }[]
      financialLogs: { id: string; entityType: string; action: string; amountPaise: number | null; actorName: string | null; createdAt: string }[]
    }>('/platform/contract-audit-logs'),
  })

  return (
    <>
      <PageHeader title="Contract & financial audit logs" note="Immutable audit trail for approvals, payments, refunds, credit notes, and manual license actions." />
      <Loaded query={logs}>
        {({ contractLogs, financialLogs }) => (
          <div className="grid gap-4">
            <Tabs
              value={tab}
              onChange={(v) => setTab(v as typeof tab)}
              label="Audit log type"
              items={[
                { value: 'contract', label: 'Contract & license logs' },
                { value: 'financial', label: 'Financial logs' },
              ]}
            />
            {tab === 'contract' && (<div>
              <Panel title="Contract & license events">
                {contractLogs.length === 0 ? <Empty>No events yet.</Empty> : (
                  <Table>
                    <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Action</TableHead><TableHead>Actor</TableHead><TableHead>Role</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {contractLogs.map((l) => (
                        <TableRow key={l.id}>
                          <TableCell className="tabular-nums text-xs">{l.createdAt.slice(0, 19).replace('T', ' ')}</TableCell>
                          <TableCell className="font-mono text-xs">{l.action}</TableCell>
                          <TableCell>{l.actorName ?? 'System'}</TableCell>
                          <TableCell>{l.actorRole}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </Panel>
            </div>)}
            {tab === 'financial' && (<div>
              <Panel title="Financial events">
                {financialLogs.length === 0 ? <Empty>No financial events yet.</Empty> : (
                  <Table>
                    <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Entity</TableHead><TableHead>Action</TableHead><TableHead>Amount</TableHead><TableHead>Actor</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {financialLogs.map((l) => (
                        <TableRow key={l.id}>
                          <TableCell className="tabular-nums text-xs">{l.createdAt.slice(0, 19).replace('T', ' ')}</TableCell>
                          <TableCell>{l.entityType}</TableCell>
                          <TableCell className="font-mono text-xs">{l.action}</TableCell>
                          <TableCell className="tabular-nums">{l.amountPaise ? formatPaise(l.amountPaise) : '—'}</TableCell>
                          <TableCell>{l.actorName ?? 'System'}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </Panel>
            </div>)}
          </div>
        )}
      </Loaded>
    </>
  )
}

export function ServicePricingPage() {
  const [newPkg, setNewPkg] = useState(false)
  const packages = useQuery({
    queryKey: ['platform', 'service-packages'],
    queryFn: () => api<ServicePackage[]>('/platform/service-packages'),
  })
  const taxAndSeller = useQuery({
    queryKey: ['platform', 'tax-config'],
    queryFn: () => api<{ taxes: TaxConfig[]; sellerProfile: BillingProfile | null }>('/platform/tax-config'),
  })

  return (
    <>
      <PageHeader title="Packages & GST settings" note="Configurable annual service pricing, tax rates, and platform seller billing profile.">
        <Button onClick={() => setNewPkg(true)}>
          <Plus aria-hidden className="size-4" /> New package
        </Button>
      </PageHeader>
      <div className="grid gap-6">
        <Panel title="Annual service packages">
          <Loaded query={packages}>
            {(rows) => rows.length === 0 ? <Empty>No packages configured yet.</Empty> : (
              <Table>
                <TableHeader><TableRow><TableHead>Package</TableHead><TableHead>Base annual fee</TableHead><TableHead>Included (Doc / Br / Staff)</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
                <TableBody>
                  {rows.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell><p className="font-medium">{p.name}</p><p className="font-mono text-xs text-muted-foreground">{p.code}</p></TableCell>
                      <TableCell className="tabular-nums">{formatPaise(p.baseAnnualFeePaise)}</TableCell>
                      <TableCell className="tabular-nums">{p.includedDoctors ?? '∞'} / {p.includedBranches ?? '∞'} / {p.includedStaff ?? '∞'}</TableCell>
                      <TableCell><StatusBadge tone={p.isActive ? 'good' : 'off'}>{p.isActive ? 'Active' : 'Inactive'}</StatusBadge></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Loaded>
        </Panel>

        <Loaded query={taxAndSeller}>
          {(data) => (
            <div className="grid gap-6 lg:grid-cols-2">
              <TaxForm current={data.taxes.find((t) => t.isDefault) ?? data.taxes[0] ?? null} />
              <SellerForm current={data.sellerProfile} />
            </div>
          )}
        </Loaded>
      </div>
      <NewPackageDialog open={newPkg} onClose={() => setNewPkg(false)} />
    </>
  )
}

function TaxForm({ current }: { current: TaxConfig | null }) {
  const [code, setCode] = useState(current?.code ?? 'GST18')
  const [ratePct, setRatePct] = useState(current ? String(current.rateBps / 100) : '18')
  const [state, setState] = useState(current?.sellerState ?? 'Maharashtra')
  const [stateCode, setStateCode] = useState(current?.sellerStateCode ?? '27')
  const [hsn, setHsn] = useState(current?.hsnSacCode ?? '998314')

  const save = useMutation({
    mutationFn: () => api('/platform/tax-config', {
      method: 'PUT',
      body: {
        code: code.trim().toUpperCase(),
        name: `GST ${ratePct}%`,
        gstEnabled: Number(ratePct) > 0,
        rateBps: Math.round(Number(ratePct) * 100),
        sellerState: state.trim(),
        sellerStateCode: stateCode.trim(),
        hsnSacCode: hsn.trim() || null,
        isDefault: true,
      },
    }),
    onSuccess: async () => {
      toast.success('Tax configuration saved.')
      await queryClient.invalidateQueries({ queryKey: ['platform', 'tax-config'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Panel title="GST configuration (requires CA review)">
      <div className="grid gap-3 p-4 sm:grid-cols-2">
        <div className="grid gap-1.5"><Label htmlFor="tx-code">Code</Label><Input id="tx-code" value={code} onChange={(e) => setCode(e.target.value)} /></div>
        <div className="grid gap-1.5"><Label htmlFor="tx-rate">Rate (%)</Label><Input id="tx-rate" type="number" step="0.01" value={ratePct} onChange={(e) => setRatePct(e.target.value)} /></div>
        <div className="grid gap-1.5"><Label htmlFor="tx-state">Seller state</Label><Input id="tx-state" value={state} onChange={(e) => setState(e.target.value)} /></div>
        <div className="grid gap-1.5"><Label htmlFor="tx-sc">State code</Label><Input id="tx-sc" maxLength={2} value={stateCode} onChange={(e) => setStateCode(e.target.value)} /></div>
        <div className="grid gap-1.5 sm:col-span-2"><Label htmlFor="tx-hsn">HSN/SAC code</Label><Input id="tx-hsn" value={hsn} onChange={(e) => setHsn(e.target.value)} /></div>
        <Button className="sm:col-span-2" disabled={save.isPending} onClick={() => save.mutate()}>Save GST settings</Button>
      </div>
    </Panel>
  )
}

function SellerForm({ current }: { current: BillingProfile | null }) {
  const [name, setName] = useState(current?.legalBusinessName ?? '')
  const [gstin, setGstin] = useState(current?.gstin ?? '')
  const [addr, setAddr] = useState(current?.billingAddress ?? '')
  const [state, setState] = useState(current?.state ?? 'Maharashtra')
  const [stateCode, setStateCode] = useState(current?.stateCode ?? '27')

  const save = useMutation({
    mutationFn: () => api('/platform/billing-profile', {
      method: 'PUT',
      body: { legalBusinessName: name.trim(), gstin: gstin.trim() || null, billingAddress: addr.trim(), state: state.trim(), stateCode: stateCode.trim() },
    }),
    onSuccess: async () => {
      toast.success('Seller profile saved.')
      await queryClient.invalidateQueries({ queryKey: ['platform', 'tax-config'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Panel title="Seller billing profile">
      <div className="grid gap-3 p-4 sm:grid-cols-2">
        <div className="grid gap-1.5 sm:col-span-2"><Label htmlFor="sp-name">Legal business name</Label><Input id="sp-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="grid gap-1.5 sm:col-span-2"><Label htmlFor="sp-gstin">GSTIN</Label><Input id="sp-gstin" value={gstin} onChange={(e) => setGstin(e.target.value)} /></div>
        <div className="grid gap-1.5 sm:col-span-2"><Label htmlFor="sp-addr">Address</Label><Input id="sp-addr" value={addr} onChange={(e) => setAddr(e.target.value)} /></div>
        <div className="grid gap-1.5"><Label htmlFor="sp-st">State</Label><Input id="sp-st" value={state} onChange={(e) => setState(e.target.value)} /></div>
        <div className="grid gap-1.5"><Label htmlFor="sp-sc">State code</Label><Input id="sp-sc" maxLength={2} value={stateCode} onChange={(e) => setStateCode(e.target.value)} /></div>
        <Button className="sm:col-span-2" disabled={!name || !addr || save.isPending} onClick={() => save.mutate()}>Save seller profile</Button>
      </div>
    </Panel>
  )
}

function NewPackageDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [feeRupees, setFeeRupees] = useState('30000')
  const [docs, setDocs] = useState('5')
  const [branches, setBranches] = useState('2')
  const [staff, setStaff] = useState('10')

  const create = useMutation({
    mutationFn: () => api('/platform/service-packages', {
      method: 'POST',
      body: {
        code: code.trim().toUpperCase(),
        name: name.trim(),
        baseAnnualFeePaise: Math.round((Number(feeRupees) || 0) * 100),
        includedDoctors: Number(docs) || null,
        includedBranches: Number(branches) || null,
        includedStaff: Number(staff) || null,
      },
    }),
    onSuccess: async () => {
      toast.success('Package created.')
      onClose()
      await queryClient.invalidateQueries({ queryKey: ['platform', 'service-packages'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>New annual service package</DialogTitle></DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5"><Label htmlFor="pk-code">Code</Label><Input id="pk-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="GROWTH_2027" /></div>
          <div className="grid gap-1.5"><Label htmlFor="pk-name">Name</Label><Input id="pk-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="grid gap-1.5 sm:col-span-2"><Label htmlFor="pk-fee">Base annual fee (INR)</Label><Input id="pk-fee" type="number" value={feeRupees} onChange={(e) => setFeeRupees(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="pk-doc">Doctors</Label><Input id="pk-doc" type="number" value={docs} onChange={(e) => setDocs(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="pk-br">Branches</Label><Input id="pk-br" type="number" value={branches} onChange={(e) => setBranches(e.target.value)} /></div>
          <div className="grid gap-1.5 sm:col-span-2"><Label htmlFor="pk-st">Staff</Label><Input id="pk-st" type="number" value={staff} onChange={(e) => setStaff(e.target.value)} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!code || !name || create.isPending} onClick={() => create.mutate()}>Create package</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

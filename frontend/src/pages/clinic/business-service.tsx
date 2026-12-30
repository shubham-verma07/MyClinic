import { useMutation, useQuery } from '@tanstack/react-query'
import { Download, ShieldAlert } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Empty, Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/api'
import {
  MANUAL_PAYMENT_METHODS,
  contractTone,
  downloadAuthedFile,
  formatPaise,
  labelize,
  licenseTone,
  paymentTone,
  type ClinicContract,
  type ClinicLicense,
  type InvoiceRecord,
  type PaymentRecord,
  type ReceiptRecord,
} from '@/lib/contracts'
import { queryClient, useClinic } from '@/lib/session'

function UsageMeter({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : null
  const near = pct !== null && pct >= 90
  return (
    <div className="grid gap-2 rounded-xl border bg-card p-4">
      <div className="flex items-baseline justify-between">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="font-heading text-xl font-bold tabular-nums">
          {used} <span className="text-sm font-normal text-muted-foreground">/ {limit ?? '∞'}</span>
        </p>
      </div>
      {pct !== null && (
        <div className="h-2 overflow-hidden rounded-full bg-muted" aria-label={`${label} usage ${used} of ${limit}`}>
          <div className={near ? 'h-full rounded-full bg-destructive' : 'h-full rounded-full bg-primary'} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  )
}

export function ClinicBusinessServicePage() {
  const clinic = useClinic()
  const [tab, setTab] = useState<'contract' | 'payments' | 'invoices' | 'renewal' | 'license'>('contract')

  const contract = useQuery({
    queryKey: ['clinic', clinic.id, 'contract'],
    queryFn: () => api<ClinicContract | null>('/clinic/contract', { clinicId: clinic.id }),
  })
  const payments = useQuery({
    queryKey: ['clinic', clinic.id, 'payments'],
    queryFn: () => api<PaymentRecord[]>('/clinic/payments', { clinicId: clinic.id }),
  })
  const invoices = useQuery({
    queryKey: ['clinic', clinic.id, 'invoices'],
    queryFn: () => api<InvoiceRecord[]>('/clinic/invoices', { clinicId: clinic.id }),
  })
  const receipts = useQuery({
    queryKey: ['clinic', clinic.id, 'receipts'],
    queryFn: () => api<ReceiptRecord[]>('/clinic/receipts', { clinicId: clinic.id }),
  })
  const license = useQuery({
    queryKey: ['clinic', clinic.id, 'license'],
    queryFn: () => api<{ license: ClinicLicense | null; usage: { doctors: number; branches: number; staff: number; appointments: number; patients: number } }>('/clinic/license', { clinicId: clinic.id }),
  })

  return (
    <>
      <PageHeader
        title="Business & service"
        note={`${clinic.name} — annual service contract, payment proofs, GST invoices, verified receipts, renewal requests, and license limits.`}
      />

      <div className="grid gap-4">
        <Tabs
          value={tab}
          onChange={(v) => setTab(v as typeof tab)}
          label="Business and service sections"
          items={[
            { value: 'contract', label: 'My contract' },
            { value: 'payments', label: 'Payments' },
            { value: 'invoices', label: 'Invoices & receipts' },
            { value: 'renewal', label: 'Renewal' },
            { value: 'license', label: 'License' },
          ]}
        />

        {tab === 'contract' && (<div>
          <Loaded query={contract}>
            {(c) => !c ? (
              <Panel title="Annual service contract">
                <Empty>No annual service contract has been issued for this clinic yet.</Empty>
              </Panel>
            ) : (
              <div className="grid gap-6">
                <Panel title={c.contractNumber}>
                  <div className="grid gap-5 p-5 sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <p className="text-xs text-muted-foreground">Status</p>
                      <div className="mt-1.5"><StatusBadge tone={contractTone(c.status)}>{labelize(c.status)}</StatusBadge></div>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Validity</p>
                      <p className="mt-1 font-medium tabular-nums">{c.startDate} → {c.endDate}</p>
                      <p className="text-xs text-muted-foreground">{c.durationMonths} months</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Total payable (incl. GST)</p>
                      <p className="mt-1 font-heading text-xl font-bold tabular-nums">{formatPaise(c.finalPayablePaise)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Outstanding balance</p>
                      <p className="mt-1 font-heading text-xl font-bold text-primary tabular-nums">{formatPaise(c.balance.outstandingPaise)}</p>
                      <p className="text-xs text-muted-foreground">{labelize(c.balance.paymentStatus)}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3 text-sm">
                    <span className="text-muted-foreground">
                      Annual contract service · No automatic renewal or auto-debit.
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => downloadAuthedFile(`/clinic/contract/${c.id}/pdf`, `${c.contractNumber}.pdf`, clinic.id).catch((e: Error) => toast.error(e.message))}
                    >
                      <Download aria-hidden className="size-4" />
                      Download contract PDF
                    </Button>
                  </div>
                </Panel>

                {c.items && c.items.length > 0 && (
                  <Panel title="Contract line items">
                    <Table>
                      <TableHeader><TableRow><TableHead>Description</TableHead><TableHead>Qty</TableHead><TableHead>Unit price</TableHead><TableHead className="text-right">Total</TableHead></TableRow></TableHeader>
                      <TableBody>
                        {c.items.map((it) => (
                          <TableRow key={it.id}>
                            <TableCell>{it.description}</TableCell>
                            <TableCell className="tabular-nums">{it.quantity}</TableCell>
                            <TableCell className="tabular-nums">{formatPaise(it.unitPricePaise)}</TableCell>
                            <TableCell className="text-right tabular-nums">{formatPaise(it.totalPaise)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </Panel>
                )}
              </div>
            )}
          </Loaded>
        </div>)}

        {tab === 'payments' && (<div>
          <div className="grid gap-6">
            <SubmitPaymentProofForm clinicId={clinic.id} />
            <Panel title="Payment history">
              <Loaded query={payments}>
                {(rows) => rows.length === 0 ? <Empty>No payments recorded yet.</Empty> : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Method</TableHead><TableHead>Ref / UTR</TableHead><TableHead>Amount</TableHead><TableHead>Status</TableHead><TableHead>Receipt</TableHead></TableRow></TableHeader>
                      <TableBody>
                        {rows.map((p) => (
                          <TableRow key={p.id}>
                            <TableCell className="tabular-nums">{p.paymentDate}</TableCell>
                            <TableCell>{labelize(p.method)}</TableCell>
                            <TableCell className="font-mono text-xs">{p.utrNumber ?? p.transactionReference ?? '—'}</TableCell>
                            <TableCell className="font-medium tabular-nums">{formatPaise(p.amountPaise)}</TableCell>
                            <TableCell><StatusBadge tone={paymentTone(p.status)}>{labelize(p.status)}</StatusBadge></TableCell>
                            <TableCell>
                              {p.receipt ? (
                                <Button size="sm" variant="ghost" onClick={() => downloadAuthedFile(`/clinic/receipts/${p.receipt!.id}/pdf`, `${p.receipt!.receiptNumber}.pdf`, clinic.id).catch((e: Error) => toast.error(e.message))}>
                                  <Download aria-hidden className="size-3.5" /> {p.receipt.receiptNumber}
                                </Button>
                              ) : '—'}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </Loaded>
            </Panel>
          </div>
        </div>)}

        {tab === 'invoices' && (<div>
          <div className="grid gap-6">
            <Panel title="Issued invoices">
              <Loaded query={invoices}>
                {(rows) => rows.length === 0 ? <Empty>No invoices issued yet.</Empty> : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader><TableRow><TableHead>Invoice #</TableHead><TableHead>Date</TableHead><TableHead>GST</TableHead><TableHead>Total</TableHead><TableHead className="text-right">PDF</TableHead></TableRow></TableHeader>
                      <TableBody>
                        {rows.map((inv) => (
                          <TableRow key={inv.id}>
                            <TableCell className="font-mono text-sm">{inv.invoiceNumber}</TableCell>
                            <TableCell className="tabular-nums">{inv.invoiceDate}</TableCell>
                            <TableCell className="tabular-nums">{formatPaise(inv.taxAmountPaise)}</TableCell>
                            <TableCell className="font-medium tabular-nums">{formatPaise(inv.totalPayablePaise)}</TableCell>
                            <TableCell className="text-right">
                              <Button size="sm" variant="ghost" onClick={() => downloadAuthedFile(`/clinic/invoices/${inv.id}/pdf`, `${inv.invoiceNumber}.pdf`, clinic.id).catch((e: Error) => toast.error(e.message))}>
                                <Download className="size-4" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </Loaded>
            </Panel>

            <Panel title="Verified payment receipts">
              <Loaded query={receipts}>
                {(rows) => rows.length === 0 ? <Empty>No verified payment receipts yet.</Empty> : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader><TableRow><TableHead>Receipt #</TableHead><TableHead>Date</TableHead><TableHead>Method</TableHead><TableHead>Received</TableHead><TableHead>Remaining balance</TableHead><TableHead className="text-right">PDF</TableHead></TableRow></TableHeader>
                      <TableBody>
                        {rows.map((r) => (
                          <TableRow key={r.id}>
                            <TableCell className="font-mono text-sm">{r.receiptNumber}</TableCell>
                            <TableCell className="tabular-nums">{r.paymentDate}</TableCell>
                            <TableCell>{labelize(r.paymentMethod)}</TableCell>
                            <TableCell className="font-medium tabular-nums">{formatPaise(r.amountReceivedPaise)}</TableCell>
                            <TableCell className="tabular-nums">{formatPaise(r.remainingBalancePaise)}</TableCell>
                            <TableCell className="text-right">
                              <Button size="sm" variant="ghost" onClick={() => downloadAuthedFile(`/clinic/receipts/${r.id}/pdf`, `${r.receiptNumber}.pdf`, clinic.id).catch((e: Error) => toast.error(e.message))}>
                                <Download className="size-4" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </Loaded>
            </Panel>
          </div>
        </div>)}

        {tab === 'renewal' && (<div>
          <RenewalRequestCard clinicId={clinic.id} requests={contract.data?.renewalRequests ?? []} />
        </div>)}

        {tab === 'license' && (<div>
          <Loaded query={license}>
            {({ license: lic, usage }) => (
              <div className="grid gap-6">
                <Panel title="Clinic software license">
                  {!lic ? <Empty>No active license issued yet.</Empty> : (
                    <div className="grid gap-4 p-5 sm:grid-cols-3">
                      <div><p className="text-xs text-muted-foreground">Reference</p><p className="mt-1 font-mono font-semibold">{lic.licenseReference}</p></div>
                      <div><p className="text-xs text-muted-foreground">Validity</p><p className="mt-1 tabular-nums">{lic.validFrom} → {lic.validUntil}</p></div>
                      <div><p className="text-xs text-muted-foreground">Status</p><div className="mt-1.5"><StatusBadge tone={licenseTone(lic.status)}>{labelize(lic.status)}</StatusBadge></div></div>
                    </div>
                  )}
                </Panel>
                <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Resource usage">
                  <UsageMeter label="Active doctors" used={usage.doctors} limit={lic?.doctorLimit ?? null} />
                  <UsageMeter label="Active branches" used={usage.branches} limit={lic?.branchLimit ?? null} />
                  <UsageMeter label="Staff accounts" used={usage.staff} limit={lic?.staffLimit ?? null} />
                  <UsageMeter label="Appointments" used={usage.appointments} limit={lic?.appointmentLimit ?? null} />
                </section>
              </div>
            )}
          </Loaded>
        </div>)}
      </div>
    </>
  )
}

function SubmitPaymentProofForm({ clinicId }: { clinicId: string }) {
  const [amountRupees, setAmountRupees] = useState('')
  const [method, setMethod] = useState<string>('UPI')
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().slice(0, 10))
  const [utr, setUtr] = useState('')
  const [notes, setNotes] = useState('')
  const [file, setFile] = useState<File | null>(null)

  const submit = useMutation({
    mutationFn: async () => {
      let proofDocumentId: string | undefined
      if (file) {
        const uploaded = await api<{ id: string }>(
          `/clinic/contract/documents?kind=PAYMENT_PROOF&fileName=${encodeURIComponent(file.name)}`,
          { method: 'POST', body: file, clinicId },
        )
        proofDocumentId = uploaded.id
      }
      return api('/clinic/payments/submit-proof', {
        method: 'POST',
        clinicId,
        body: {
          amountPaise: Math.round((Number(amountRupees) || 0) * 100),
          method,
          paymentDate,
          utrNumber: utr.trim() || undefined,
          proofDocumentId,
          notes: notes.trim() || undefined,
        },
      })
    },
    onSuccess: async () => {
      toast.success('Payment proof submitted for verification. It does not auto-activate your contract.')
      setAmountRupees('')
      setUtr('')
      setNotes('')
      setFile(null)
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'payments'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Panel title="Submit manual payment proof">
      <div className="grid gap-4 p-5">
        <div className="flex items-start gap-2.5 rounded-lg border border-pending/40 bg-pending/15 px-3 py-2 text-xs">
          <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-pending-foreground" />
          <span>Uploaded proofs stay <strong>PENDING VERIFICATION</strong> until authorized platform finance verification.</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="grid gap-1.5"><Label htmlFor="cp-amt">Amount (INR)</Label><Input id="cp-amt" type="number" min={1} value={amountRupees} onChange={(e) => setAmountRupees(e.target.value)} /></div>
          <div className="grid gap-1.5">
            <Label htmlFor="cp-method">Method</Label>
            <Select value={method} onValueChange={setMethod}>
              <SelectTrigger id="cp-method"><SelectValue /></SelectTrigger>
              <SelectContent>
                {MANUAL_PAYMENT_METHODS.map((m) => <SelectItem key={m} value={m}>{labelize(m)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="cp-date">Payment date</Label><Input id="cp-date" type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="cp-utr">UTR / reference</Label><Input id="cp-utr" value={utr} onChange={(e) => setUtr(e.target.value)} /></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="cp-file">Proof attachment (PDF/PNG/JPEG/WebP, max 5 MB)</Label>
            <Input id="cp-file" type="file" accept=".pdf,image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </div>
          <div className="grid gap-1.5"><Label htmlFor="cp-notes">Notes</Label><Input id="cp-notes" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        </div>
        <div>
          <Button disabled={Number(amountRupees) <= 0 || submit.isPending} onClick={() => submit.mutate()}>
            Submit payment proof
          </Button>
        </div>
      </div>
    </Panel>
  )
}

function RenewalRequestCard({ clinicId, requests }: { clinicId: string; requests: { id: string; requestedDurationM: number; notes: string | null; status: string; createdAt: string }[] }) {
  const [duration, setDuration] = useState('12')
  const [notes, setNotes] = useState('')

  const submit = useMutation({
    mutationFn: () => api('/clinic/contract/renewal-request', {
      method: 'POST',
      clinicId,
      body: { requestedDurationM: Number(duration) || 12, notes: notes.trim() || undefined },
    }),
    onSuccess: async () => {
      toast.success('Renewal request sent for Super Admin review.')
      setNotes('')
      await queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'contract'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="grid gap-6">
      <Panel title="Request contract renewal">
        <div className="grid gap-3 p-5 sm:max-w-lg">
          <div className="grid gap-1.5"><Label htmlFor="rr-dur">Requested duration (months)</Label><Input id="rr-dur" type="number" min={1} max={60} value={duration} onChange={(e) => setDuration(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="rr-notes">Notes for platform team</Label><Textarea id="rr-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
          <div><Button disabled={submit.isPending} onClick={() => submit.mutate()}>Submit renewal request</Button></div>
        </div>
      </Panel>
      {requests.length > 0 && (
        <Panel title="Submitted renewal requests">
          <Table>
            <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Duration</TableHead><TableHead>Notes</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
            <TableBody>
              {requests.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="tabular-nums">{r.createdAt.slice(0, 10)}</TableCell>
                  <TableCell>{r.requestedDurationM} mo</TableCell>
                  <TableCell>{r.notes ?? '—'}</TableCell>
                  <TableCell><StatusBadge tone={r.status === 'APPROVED' || r.status === 'COMPLETED' ? 'good' : r.status === 'REJECTED' ? 'alert' : 'waiting'}>{labelize(r.status)}</StatusBadge></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      )}
    </div>
  )
}

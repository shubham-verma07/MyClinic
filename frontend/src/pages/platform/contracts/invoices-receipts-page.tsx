import { useMutation, useQuery } from '@tanstack/react-query'
import { Download, Plus } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Empty, Loaded, PageHeader, Panel } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/api'
import {
  downloadAuthedFile,
  formatPaise,
  labelize,
  type ClinicContract,
  type InvoiceRecord,
  type ReceiptRecord,
} from '@/lib/contracts'
import { queryClient } from '@/lib/session'

export function InvoicesReceiptsPage({ defaultTab = 'invoices' }: { defaultTab?: 'invoices' | 'receipts' }) {
  const [tab, setTab] = useState<'invoices' | 'receipts'>(defaultTab)
  const [issuing, setIssuing] = useState(false)
  const [creditFor, setCreditFor] = useState<InvoiceRecord | null>(null)

  const invoices = useQuery({
    queryKey: ['platform', 'invoices'],
    queryFn: () => api<InvoiceRecord[]>('/platform/invoices'),
  })
  const receipts = useQuery({
    queryKey: ['platform', 'receipts'],
    queryFn: () => api<ReceiptRecord[]>('/platform/receipts'),
  })

  return (
    <>
      <PageHeader
        title="Invoices & receipts"
        note="Issued invoices and verified payment receipts are immutable. Tax presentation requires CA review before filing."
      >
        <Button onClick={() => setIssuing(true)}>
          <Plus aria-hidden className="size-4" />
          Issue invoice
        </Button>
      </PageHeader>

      <div className="grid gap-4">
        <Tabs
          value={tab}
          onChange={(v) => setTab(v as typeof tab)}
          label="Invoices and receipts"
          items={[
            { value: 'invoices', label: 'Invoices' },
            { value: 'receipts', label: 'Payment receipts' },
          ]}
        />

        {tab === 'invoices' && (<div>
          <Panel title="Immutable GST-capable invoices">
            <Loaded query={invoices}>
              {(rows) => rows.length === 0 ? (
                <Empty>No invoices issued yet.</Empty>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Invoice #</TableHead>
                        <TableHead>Contract</TableHead>
                        <TableHead>Clinic</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead>GST</TableHead>
                        <TableHead>Total</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((inv) => (
                        <TableRow key={inv.id}>
                          <TableCell className="font-mono text-sm font-medium">{inv.invoiceNumber}</TableCell>
                          <TableCell className="font-mono text-xs">{inv.contractNumber}</TableCell>
                          <TableCell>{inv.clinicName ?? inv.clinicLegalName}</TableCell>
                          <TableCell className="tabular-nums">{inv.invoiceDate}</TableCell>
                          <TableCell className="tabular-nums text-xs">
                            {formatPaise(inv.taxAmountPaise)}
                            {inv.igstPaise > 0 ? ' (IGST)' : inv.taxAmountPaise > 0 ? ' (CGST+SGST)' : ''}
                          </TableCell>
                          <TableCell className="font-medium tabular-nums">{formatPaise(inv.totalPayablePaise)}</TableCell>
                          <TableCell className="text-right">
                            <div className="flex justify-end gap-1.5">
                              <Button size="sm" variant="outline" onClick={() => setCreditFor(inv)}>Credit note</Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={`Download ${inv.invoiceNumber}`}
                                onClick={() => downloadAuthedFile(`/platform/invoices/${inv.id}/pdf`, `${inv.invoiceNumber}.pdf`).catch((e: Error) => toast.error(e.message))}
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
        </div>)}

        {tab === 'receipts' && (<div>
          <Panel title="Verified payment receipts">
            <Loaded query={receipts}>
              {(rows) => rows.length === 0 ? (
                <Empty>No verified payment receipts generated yet.</Empty>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Receipt #</TableHead>
                        <TableHead>Contract</TableHead>
                        <TableHead>Clinic</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead>Method</TableHead>
                        <TableHead>Received</TableHead>
                        <TableHead>Balance left</TableHead>
                        <TableHead className="text-right">PDF</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((r) => (
                        <TableRow key={r.id}>
                          <TableCell className="font-mono text-sm font-medium">{r.receiptNumber}</TableCell>
                          <TableCell className="font-mono text-xs">{r.contractNumber}</TableCell>
                          <TableCell>{r.clinicName ?? r.clinicLegalName}</TableCell>
                          <TableCell className="tabular-nums">{r.paymentDate}</TableCell>
                          <TableCell>{labelize(r.paymentMethod)}</TableCell>
                          <TableCell className="font-medium tabular-nums">{formatPaise(r.amountReceivedPaise)}</TableCell>
                          <TableCell className="tabular-nums">{formatPaise(r.remainingBalancePaise)}</TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Download ${r.receiptNumber}`}
                              onClick={() => downloadAuthedFile(`/platform/receipts/${r.id}/pdf`, `${r.receiptNumber}.pdf`).catch((e: Error) => toast.error(e.message))}
                            >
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
        </div>)}
      </div>

      <IssueInvoiceDialog open={issuing} onClose={() => setIssuing(false)} />
      <CreditNoteDialog invoice={creditFor} onClose={() => setCreditFor(null)} />
    </>
  )
}

function IssueInvoiceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const contracts = useQuery({
    queryKey: ['platform', 'contracts', 'picker'],
    enabled: open,
    queryFn: () => api<ClinicContract[]>('/platform/contracts'),
  })
  const [contractId, setContractId] = useState('')
  const [kind, setKind] = useState('ANNUAL_SERVICE')

  const issue = useMutation({
    mutationFn: () => api('/platform/invoices', { method: 'POST', body: { contractId, kind } }),
    onSuccess: async () => {
      toast.success('Immutable invoice issued.')
      onClose()
      await queryClient.invalidateQueries({ queryKey: ['platform', 'invoices'] })
      await queryClient.invalidateQueries({ queryKey: ['platform', 'reports'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Issue invoice</DialogTitle>
          <DialogDescription>Snapshots contract items, GST configuration, and billing details permanently.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="iv-con">Contract</Label>
            <Select value={contractId} onValueChange={setContractId}>
              <SelectTrigger id="iv-con"><SelectValue placeholder="Select contract" /></SelectTrigger>
              <SelectContent>
                {(contracts.data ?? []).map((c) => <SelectItem key={c.id} value={c.id}>{c.contractNumber} — {c.clinicLegalName}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="iv-kind">Invoice type</Label>
            <Select value={kind} onValueChange={setKind}>
              <SelectTrigger id="iv-kind"><SelectValue /></SelectTrigger>
              <SelectContent>
                {['ANNUAL_SERVICE', 'CONTRACT', 'ADDITIONAL_SERVICE', 'RENEWAL'].map((k) => <SelectItem key={k} value={k}>{labelize(k)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!contractId || issue.isPending} onClick={() => issue.mutate()}>Issue invoice</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function CreditNoteDialog({ invoice, onClose }: { invoice: InvoiceRecord | null; onClose: () => void }) {
  const [amountRupees, setAmountRupees] = useState('')
  const [reason, setReason] = useState('')

  const issue = useMutation({
    mutationFn: () => api('/platform/credit-notes', {
      method: 'POST',
      body: {
        contractId: invoice!.contractId,
        invoiceId: invoice!.id,
        amountPaise: Math.round((Number(amountRupees) || 0) * 100),
        reason: reason.trim(),
      },
    }),
    onSuccess: async () => {
      toast.success('Credit note issued.')
      setAmountRupees('')
      setReason('')
      onClose()
      await queryClient.invalidateQueries({ queryKey: ['platform', 'invoices'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open={Boolean(invoice)} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Credit note for {invoice?.invoiceNumber}</DialogTitle>
          <DialogDescription>Cannot exceed invoice total ({invoice ? formatPaise(invoice.totalPayablePaise) : ''}).</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5"><Label htmlFor="cn-amt">Amount (INR)</Label><Input id="cn-amt" type="number" min={1} value={amountRupees} onChange={(e) => setAmountRupees(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="cn-reason">Reason</Label><Textarea id="cn-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={Number(amountRupees) <= 0 || reason.trim().length < 2 || issue.isPending} onClick={() => issue.mutate()}>Issue credit note</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

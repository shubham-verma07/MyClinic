import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckCircle2, Plus, Undo2, XCircle } from 'lucide-react'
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
  MANUAL_PAYMENT_METHODS,
  formatPaise,
  labelize,
  paymentTone,
  type ClinicContract,
  type PaymentRecord,
} from '@/lib/contracts'
import { queryClient } from '@/lib/session'

export function PaymentsPage() {
  const [recording, setRecording] = useState(false)
  const [modal, setModal] = useState<{ payment: PaymentRecord; kind: 'verify' | 'reject' | 'refund' } | null>(null)

  const payments = useQuery({
    queryKey: ['platform', 'payments'],
    queryFn: () => api<PaymentRecord[]>('/platform/payments'),
  })

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['platform', 'payments'] })
    await queryClient.invalidateQueries({ queryKey: ['platform', 'contracts'] })
    await queryClient.invalidateQueries({ queryKey: ['platform', 'receipts'] })
    await queryClient.invalidateQueries({ queryKey: ['platform', 'reports'] })
  }

  return (
    <>
      <PageHeader
        title="Payments & verification"
        note="Verify manual proofs, review Razorpay orders, issue verified receipts, and process refunds. Verification never auto-activates contracts."
      >
        <Button onClick={() => setRecording(true)}>
          <Plus aria-hidden className="size-4" />
          Record manual payment
        </Button>
      </PageHeader>

      <Panel title="Payment ledger">
        <Loaded query={payments}>
          {(rows) => rows.length === 0 ? (
            <Empty>No payments recorded yet.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Contract</TableHead>
                    <TableHead>Clinic</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Method</TableHead>
                    <TableHead>Ref / UTR</TableHead>
                    <TableHead>Amount</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="font-mono text-sm">{p.contract?.contractNumber ?? '—'}</TableCell>
                      <TableCell>{p.contract?.clinicLegalName ?? '—'}</TableCell>
                      <TableCell className="tabular-nums">{p.paymentDate}</TableCell>
                      <TableCell>{labelize(p.method)}</TableCell>
                      <TableCell className="font-mono text-xs">{p.utrNumber ?? p.transactionReference ?? p.razorpayPaymentId ?? '—'}</TableCell>
                      <TableCell className="font-medium tabular-nums">{formatPaise(p.amountPaise)}</TableCell>
                      <TableCell>
                        <StatusBadge tone={paymentTone(p.status)}>{labelize(p.status)}</StatusBadge>
                        {p.receipt && <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">{p.receipt.receiptNumber}</p>}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1.5">
                          {(p.status === 'SUBMITTED' || p.status === 'PENDING_VERIFICATION') && (
                            <>
                              <Button size="sm" onClick={() => setModal({ payment: p, kind: 'verify' })}>
                                <CheckCircle2 aria-hidden className="size-3.5" />
                                Verify
                              </Button>
                              <Button size="sm" variant="outline" onClick={() => setModal({ payment: p, kind: 'reject' })}>
                                <XCircle aria-hidden className="size-3.5" />
                                Reject
                              </Button>
                            </>
                          )}
                          {(p.status === 'VERIFIED' || p.status === 'PARTIALLY_REFUNDED') && (
                            <Button size="sm" variant="outline" onClick={() => setModal({ payment: p, kind: 'refund' })}>
                              <Undo2 aria-hidden className="size-3.5" />
                              Refund
                            </Button>
                          )}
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

      <RecordManualPaymentDialog open={recording} onClose={() => setRecording(false)} onDone={refresh} />
      <PaymentActionDialog target={modal} onClose={() => setModal(null)} onDone={refresh} />
    </>
  )
}

function RecordManualPaymentDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const contracts = useQuery({
    queryKey: ['platform', 'contracts', 'picker'],
    enabled: open,
    queryFn: () => api<ClinicContract[]>('/platform/contracts'),
  })
  const [contractId, setContractId] = useState('')
  const [amountRupees, setAmountRupees] = useState('')
  const [method, setMethod] = useState<string>('UPI')
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().slice(0, 10))
  const [utr, setUtr] = useState('')
  const [notes, setNotes] = useState('')

  const save = useMutation({
    mutationFn: () => api('/platform/payments/manual', {
      method: 'POST',
      body: {
        contractId,
        amountPaise: Math.round((Number(amountRupees) || 0) * 100),
        method,
        paymentDate,
        utrNumber: utr.trim() || undefined,
        notes: notes.trim() || undefined,
      },
    }),
    onSuccess: async () => {
      toast.success('Manual payment recorded as pending verification.')
      onClose()
      await onDone()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Record manual payment</DialogTitle>
          <DialogDescription>Saved as PENDING_VERIFICATION until authorized verification issues a receipt.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="pm-con">Contract</Label>
            <Select value={contractId} onValueChange={setContractId}>
              <SelectTrigger id="pm-con"><SelectValue placeholder="Select contract" /></SelectTrigger>
              <SelectContent>
                {(contracts.data ?? []).map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.contractNumber} — {c.clinicLegalName}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="pm-amt">Amount (INR)</Label><Input id="pm-amt" type="number" min={1} value={amountRupees} onChange={(e) => setAmountRupees(e.target.value)} /></div>
            <div className="grid gap-1.5">
              <Label htmlFor="pm-method">Method</Label>
              <Select value={method} onValueChange={setMethod}>
                <SelectTrigger id="pm-method"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {MANUAL_PAYMENT_METHODS.map((m) => <SelectItem key={m} value={m}>{labelize(m)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="pm-date">Payment date</Label><Input id="pm-date" type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="pm-utr">UTR / Transaction ref</Label><Input id="pm-utr" value={utr} onChange={(e) => setUtr(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="pm-notes">Notes</Label><Textarea id="pm-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!contractId || Number(amountRupees) <= 0 || save.isPending} onClick={() => save.mutate()}>Save payment</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function PaymentActionDialog({
  target,
  onClose,
  onDone,
}: {
  target: { payment: PaymentRecord; kind: 'verify' | 'reject' | 'refund' } | null
  onClose: () => void
  onDone: () => void
}) {
  const [notes, setNotes] = useState('')
  const [refundRupees, setRefundRupees] = useState('')

  const run = useMutation({
    mutationFn: () => {
      if (!target) return Promise.resolve()
      if (target.kind === 'verify') return api(`/platform/payments/${target.payment.id}/verify`, { method: 'POST', body: { notes: notes.trim() || undefined } })
      if (target.kind === 'reject') return api(`/platform/payments/${target.payment.id}/reject`, { method: 'POST', body: { notes: notes.trim() } })
      return api(`/platform/payments/${target.payment.id}/refund`, {
        method: 'POST',
        body: { amountPaise: Math.round((Number(refundRupees) || 0) * 100), reason: notes.trim() },
      })
    },
    onSuccess: async () => {
      toast.success(
        target?.kind === 'verify'
          ? 'Payment verified and immutable receipt generated.'
          : target?.kind === 'reject'
            ? 'Payment rejected.'
            : 'Refund recorded.',
      )
      setNotes('')
      setRefundRupees('')
      onClose()
      await onDone()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open={Boolean(target)} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="capitalize">{target?.kind} payment ({target ? formatPaise(target.payment.amountPaise) : ''})</DialogTitle>
          <DialogDescription>
            {target?.kind === 'verify'
              ? 'Issues a verified payment receipt and updates contract balance. Does NOT auto-activate the contract.'
              : target?.kind === 'reject'
                ? 'Requires a written explanation.'
                : 'Partial or full refund validated against verified payment total.'}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {target?.kind === 'refund' && (
            <div className="grid gap-1.5">
              <Label htmlFor="rf-amt">Refund amount (INR)</Label>
              <Input id="rf-amt" type="number" min={1} value={refundRupees} onChange={(e) => setRefundRupees(e.target.value)} />
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="pa-notes">{target?.kind === 'refund' ? 'Refund reason' : 'Notes'}</Label>
            <Textarea id="pa-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={run.isPending || (target?.kind !== 'verify' && notes.trim().length < 2) || (target?.kind === 'refund' && Number(refundRupees) <= 0)}
            onClick={() => run.mutate()}
          >
            Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

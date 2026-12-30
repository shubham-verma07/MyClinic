import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowRightLeft, Plus } from 'lucide-react'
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
import { formatPaise, labelize, quotationTone, type Quotation } from '@/lib/contracts'
import { queryClient } from '@/lib/session'

interface ClinicOption { id: string; name: string }

export function QuotationsPage() {
  const [creating, setCreating] = useState(false)
  const [converting, setConverting] = useState<Quotation | null>(null)

  const quotes = useQuery({
    queryKey: ['platform', 'quotations'],
    queryFn: () => api<Quotation[]>('/platform/quotations'),
  })

  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'SENT' | 'ACCEPTED' | 'REJECTED' }) =>
      api(`/platform/quotations/${id}/status`, { method: 'PATCH', body: { status } }),
    onSuccess: async () => {
      toast.success('Quotation status updated.')
      await queryClient.invalidateQueries({ queryKey: ['platform', 'quotations'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <>
      <PageHeader title="Quotations" note="Create immutable pricing quotes and convert accepted quotations into draft contracts.">
        <Button onClick={() => setCreating(true)}>
          <Plus aria-hidden className="size-4" />
          New quotation
        </Button>
      </PageHeader>

      <Panel title="Service quotations">
        <Loaded query={quotes}>
          {(rows) => rows.length === 0 ? (
            <Empty>No quotations created yet.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Quote #</TableHead>
                    <TableHead>Clinic</TableHead>
                    <TableHead>Duration</TableHead>
                    <TableHead>Total (incl. tax)</TableHead>
                    <TableHead>Valid until</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((q) => (
                    <TableRow key={q.id}>
                      <TableCell className="font-mono text-sm font-medium">{q.quotationNumber}</TableCell>
                      <TableCell>{q.clinicLegalName}</TableCell>
                      <TableCell className="tabular-nums">{q.durationMonths} mo</TableCell>
                      <TableCell className="tabular-nums">{formatPaise(q.totalPaise)}</TableCell>
                      <TableCell className="tabular-nums">{q.validUntil}</TableCell>
                      <TableCell><StatusBadge tone={quotationTone(q.status)}>{labelize(q.status)}</StatusBadge></TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1.5">
                          {q.status === 'DRAFT' && (
                            <Button size="sm" variant="outline" onClick={() => setStatus.mutate({ id: q.id, status: 'SENT' })}>Mark sent</Button>
                          )}
                          {q.status === 'SENT' && (
                            <>
                              <Button size="sm" onClick={() => setStatus.mutate({ id: q.id, status: 'ACCEPTED' })}>Mark accepted</Button>
                              <Button size="sm" variant="outline" onClick={() => setStatus.mutate({ id: q.id, status: 'REJECTED' })}>Reject</Button>
                            </>
                          )}
                          {q.status === 'ACCEPTED' && (
                            <Button size="sm" onClick={() => setConverting(q)}>
                              <ArrowRightLeft aria-hidden className="size-3.5" />
                              Convert to contract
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

      <CreateQuotationDialog open={creating} onClose={() => setCreating(false)} />
      <ConvertQuotationDialog quotation={converting} onClose={() => setConverting(null)} />
    </>
  )
}

function CreateQuotationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const clinics = useQuery({
    queryKey: ['platform', 'clinics', 'picker'],
    enabled: open,
    queryFn: async () => {
      const res = await api<{ items: ClinicOption[] } | ClinicOption[]>('/platform/clinics?pageSize=100')
      return Array.isArray(res) ? res : (res.items ?? [])
    },
  })
  const [tenantId, setTenantId] = useState('')
  const [durationMonths, setDurationMonths] = useState('12')
  const [validUntil, setValidUntil] = useState('2027-06-30')
  const [stateCode, setStateCode] = useState('27')
  const [amountRupees, setAmountRupees] = useState('30000')
  const [discountRupees, setDiscountRupees] = useState('0')
  const [terms, setTerms] = useState('Annual software service quotation. Manual approval required before activation.')

  const create = useMutation({
    mutationFn: () => api('/platform/quotations', {
      method: 'POST',
      body: {
        tenantId,
        durationMonths: Number(durationMonths) || 12,
        validUntil,
        placeOfSupplyStateCode: stateCode.trim(),
        discountPaise: Math.round((Number(discountRupees) || 0) * 100),
        terms: terms.trim() || undefined,
        items: [{ description: 'Annual Service Package', itemKind: 'BASE_SERVICE', quantity: 1, unitPricePaise: Math.round((Number(amountRupees) || 0) * 100) }],
      },
    }),
    onSuccess: async () => {
      toast.success('Quotation draft created.')
      onClose()
      await queryClient.invalidateQueries({ queryKey: ['platform', 'quotations'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New quotation</DialogTitle>
          <DialogDescription>Quotations never activate a contract or license automatically.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="q-clinic">Clinic</Label>
            <Select value={tenantId} onValueChange={setTenantId}>
              <SelectTrigger id="q-clinic"><SelectValue placeholder="Select clinic" /></SelectTrigger>
              <SelectContent>
                {(clinics.data ?? []).map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="q-amt">Annual price (INR)</Label><Input id="q-amt" type="number" value={amountRupees} onChange={(e) => setAmountRupees(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="q-disc">Discount (INR)</Label><Input id="q-disc" type="number" value={discountRupees} onChange={(e) => setDiscountRupees(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="q-dur">Duration (months)</Label><Input id="q-dur" type="number" value={durationMonths} onChange={(e) => setDurationMonths(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="q-valid">Valid until</Label><Input id="q-valid" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></div>
          <div className="grid gap-1.5 sm:col-span-2"><Label htmlFor="q-state">Place of supply state code</Label><Input id="q-state" maxLength={2} value={stateCode} onChange={(e) => setStateCode(e.target.value)} /></div>
          <div className="grid gap-1.5 sm:col-span-2"><Label htmlFor="q-terms">Terms</Label><Textarea id="q-terms" rows={2} value={terms} onChange={(e) => setTerms(e.target.value)} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!tenantId || create.isPending} onClick={() => create.mutate()}>Create quotation</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ConvertQuotationDialog({ quotation, onClose }: { quotation: Quotation | null; onClose: () => void }) {
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10))
  const [rep, setRep] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [address, setAddress] = useState('')

  const convert = useMutation({
    mutationFn: () => api(`/platform/quotations/${quotation!.id}/convert`, {
      method: 'POST',
      body: { startDate, authorizedRepresentative: rep.trim(), contactEmail: email.trim(), contactPhone: phone.trim(), clinicAddress: address.trim() || undefined },
    }),
    onSuccess: async () => {
      toast.success('Converted to draft contract.')
      onClose()
      await queryClient.invalidateQueries({ queryKey: ['platform', 'quotations'] })
      await queryClient.invalidateQueries({ queryKey: ['platform', 'contracts'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open={Boolean(quotation)} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Convert {quotation?.quotationNumber}</DialogTitle>
          <DialogDescription>Creates a DRAFT contract preserving the accepted quote pricing snapshot.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5"><Label htmlFor="cv-start">Start date</Label><Input id="cv-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="cv-rep">Authorized representative</Label><Input id="cv-rep" value={rep} onChange={(e) => setRep(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="cv-email">Contact email</Label><Input id="cv-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="cv-phone">Contact phone</Label><Input id="cv-phone" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="cv-addr">Clinic address</Label><Input id="cv-addr" value={address} onChange={(e) => setAddress(e.target.value)} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!rep || !email || !phone || convert.isPending} onClick={() => convert.mutate()}>Create draft contract</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

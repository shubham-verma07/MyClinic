import { useMutation, useQuery } from '@tanstack/react-query'
import { ShieldAlert, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Empty, Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/api'
import { formatPaise, labelize, licenseTone, type ClinicLicense } from '@/lib/contracts'
import { queryClient } from '@/lib/session'

export function LicensesPage() {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [modal, setModal] = useState<{ lic: ClinicLicense; action: 'suspend' | 'reactivate' | 'extend' } | null>(null)

  const licenses = useQuery({
    queryKey: ['platform', 'licenses'],
    queryFn: () => api<ClinicLicense[]>('/platform/licenses'),
  })

  return (
    <>
      <PageHeader
        title="Clinic licenses"
        note="Resource limits and validity tracking. Expired licenses are NEVER automatically suspended — manual Super Admin action is required."
      />

      <Panel title="Issued licenses">
        <Loaded query={licenses}>
          {(rows) => rows.length === 0 ? (
            <Empty>Licenses are created automatically when a Super Admin activates a contract.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>License #</TableHead>
                    <TableHead>Clinic</TableHead>
                    <TableHead>Contract</TableHead>
                    <TableHead>Validity</TableHead>
                    <TableHead>Limits (Doc / Br / Staff)</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((l) => (
                    <TableRow key={l.id}>
                      <TableCell>
                        <button type="button" onClick={() => setSelectedId(l.id)} className="font-mono text-sm font-medium text-primary hover:underline">
                          {l.licenseReference}
                        </button>
                      </TableCell>
                      <TableCell>{l.clinicName}</TableCell>
                      <TableCell className="font-mono text-xs">{l.contractNumber}</TableCell>
                      <TableCell className="text-sm tabular-nums">{l.validFrom} → {l.validUntil}</TableCell>
                      <TableCell className="text-sm tabular-nums">
                        {l.doctorLimit ?? '∞'} / {l.branchLimit ?? '∞'} / {l.staffLimit ?? '∞'}
                      </TableCell>
                      <TableCell><StatusBadge tone={licenseTone(l.status)}>{labelize(l.status)}</StatusBadge></TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1.5">
                          <Button size="sm" variant="outline" onClick={() => setModal({ lic: l, action: 'extend' })}>Extend</Button>
                          {l.status === 'SUSPENDED' ? (
                            <Button size="sm" onClick={() => setModal({ lic: l, action: 'reactivate' })}>
                              <ShieldCheck aria-hidden className="size-3.5" />
                              Reactivate
                            </Button>
                          ) : l.status !== 'REVOKED' && (
                            <Button size="sm" variant="destructive" onClick={() => setModal({ lic: l, action: 'suspend' })}>
                              <ShieldAlert aria-hidden className="size-3.5" />
                              Suspend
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

      <LicenseDetailDialog id={selectedId} onClose={() => setSelectedId(null)} />
      <LicenseActionDialog target={modal} onClose={() => setModal(null)} />
    </>
  )
}

function LicenseDetailDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const detail = useQuery({
    queryKey: ['platform', 'license', id],
    enabled: Boolean(id),
    queryFn: () => api<ClinicLicense>(`/platform/licenses/${id}`),
  })

  return (
    <Dialog open={Boolean(id)} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <Loaded query={detail}>
          {(l) => (
            <>
              <DialogHeader>
                <DialogTitle className="font-mono">{l.licenseReference}</DialogTitle>
                <DialogDescription>{l.clinicName} · {l.contractNumber}</DialogDescription>
              </DialogHeader>
              {l.preSuspensionSummary && (
                <div className="grid gap-3 rounded-lg border bg-muted/30 p-3 text-sm">
                  <p className="font-medium">Pre-suspension & usage summary</p>
                  <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                    <span>Doctors: {l.preSuspensionSummary.activeCounts.doctors} / {l.doctorLimit ?? '∞'}</span>
                    <span>Branches: {l.preSuspensionSummary.activeCounts.branches} / {l.branchLimit ?? '∞'}</span>
                    <span>Staff: {l.preSuspensionSummary.activeCounts.staff} / {l.staffLimit ?? '∞'}</span>
                    <span>Appointments: {l.preSuspensionSummary.activeCounts.appointments}</span>
                    <span>Outstanding: {formatPaise(l.preSuspensionSummary.outstandingPaise)}</span>
                    <span>Contract: {labelize(l.preSuspensionSummary.contractStatus)}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">{l.preSuspensionSummary.notice}</p>
                </div>
              )}
              <DialogFooter>
                <Button variant="outline" onClick={onClose}>Close</Button>
              </DialogFooter>
            </>
          )}
        </Loaded>
      </DialogContent>
    </Dialog>
  )
}

function LicenseActionDialog({
  target,
  onClose,
}: {
  target: { lic: ClinicLicense; action: 'suspend' | 'reactivate' | 'extend' } | null
  onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const [validUntil, setValidUntil] = useState(target?.lic.validUntil ?? '')

  const run = useMutation({
    mutationFn: () => api(`/platform/licenses/${target!.lic.id}/${target!.action}`, {
      method: 'POST',
      body: {
        ...(target?.action === 'extend' ? { validUntil } : {}),
        reason: reason.trim() || undefined,
      },
    }),
    onSuccess: async () => {
      toast.success(`License ${target?.action} completed.`)
      setReason('')
      onClose()
      await queryClient.invalidateQueries({ queryKey: ['platform', 'licenses'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Dialog open={Boolean(target)} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="capitalize">{target?.action} {target?.lic.licenseReference}</DialogTitle>
          <DialogDescription>
            {target?.action === 'suspend'
              ? 'Manual suspension requires a written audit reason.'
              : target?.action === 'reactivate'
                ? 'Restores license to ACTIVE status.'
                : 'Extends validity date manually.'}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {target?.action === 'extend' && (
            <div className="grid gap-1.5">
              <Label htmlFor="lic-until">New valid until date</Label>
              <Input id="lic-until" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="lic-reason">Reason</Label>
            <Textarea id="lic-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            variant={target?.action === 'suspend' ? 'destructive' : 'default'}
            disabled={run.isPending || (target?.action === 'suspend' && reason.trim().length < 2)}
            onClick={() => run.mutate()}
          >
            Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

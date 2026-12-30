import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import { appointmentErrorMessage } from '@/components/appointment-dialogs'
import { Chip, EmptyState, Loaded, PageHeader, Panel, StatusBadge } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api } from '@/lib/api'
import { useClinic } from '@/lib/session'

interface FeedbackRow {
  id: string
  appointmentNumber: string
  branchName: string
  doctorName: string
  patientName: string
  status: string
  overallRating: number | null
  sentiment: string | null
  comment: string | null
  followUpStatus: 'NONE' | 'OPEN' | 'REVIEWED' | 'RESOLVED'
  internalNote: string | null
  submittedAt: string | null
}

interface FeedbackAnalytics {
  totalRequests: number
  responsesReceived: number
  responseRatePercent: number
  averageRating: number | null
  averageWaitTimeRating: number | null
  openNegativeFollowUps: number
  distribution: Record<string, number>
  byBranch: { id: string; name: string; sampleSize: number; averageRating: number | null }[]
  byDoctor: { id: string; displayName: string; sampleSize: number; averageRating: number | null; lowSample: boolean }[]
}

export function FeedbackPage() {
  const clinic = useClinic()
  const [followUpTarget, setFollowUpTarget] = useState<FeedbackRow | null>(null)
  const [note, setNote] = useState('')

  const list = useQuery({
    queryKey: ['clinic', clinic.id, 'feedback'],
    queryFn: () => api<FeedbackRow[]>('/feedback', { clinicId: clinic.id }),
  })
  const analytics = useQuery({
    queryKey: ['clinic', clinic.id, 'feedback-analytics'],
    queryFn: () => api<FeedbackAnalytics>('/feedback/analytics', { clinicId: clinic.id }),
  })

  const resolve = useMutation({
    mutationFn: (status: 'REVIEWED' | 'RESOLVED') => api(`/feedback/${followUpTarget!.id}/follow-up`, {
      method: 'POST',
      clinicId: clinic.id,
      body: { status, internalNote: note.trim() || undefined },
    }),
    onSuccess: async () => {
      toast.success('Feedback follow-up updated')
      setFollowUpTarget(null)
      setNote('')
      await Promise.all([list.refetch(), analytics.refetch()])
    },
    onError: (e) => toast.error(appointmentErrorMessage(e)),
  })

  return (
    <div className="space-y-5">
      <PageHeader
        title="Patient feedback"
        note="Private post-appointment ratings, wait-time insights, and negative feedback follow-up."
      />

      <Loaded query={analytics}>
        {(a) => (
          <div className="space-y-4">
            <Panel className="overflow-hidden">
              <dl className="grid grid-cols-2 gap-px bg-border sm:grid-cols-5">
                <div className="bg-card p-4"><dt className="text-xs text-muted-foreground">Requests sent</dt><dd className="mt-1 font-heading text-2xl font-bold tabular-nums">{a.totalRequests}</dd></div>
                <div className="bg-card p-4"><dt className="text-xs text-muted-foreground">Responses</dt><dd className="mt-1 font-heading text-2xl font-bold tabular-nums">{a.responsesReceived}</dd></div>
                <div className="bg-card p-4"><dt className="text-xs text-muted-foreground">Response rate</dt><dd className="mt-1 font-heading text-2xl font-bold tabular-nums">{a.responseRatePercent}%</dd></div>
                <div className="bg-card p-4"><dt className="text-xs text-muted-foreground">Average rating</dt><dd className="mt-1 font-heading text-2xl font-bold tabular-nums">{a.averageRating ?? '—'}</dd></div>
                <div className="bg-card p-4"><dt className="text-xs text-muted-foreground">Open follow-ups</dt><dd className="mt-1 font-heading text-2xl font-bold tabular-nums">{a.openNegativeFollowUps}</dd></div>
              </dl>
            </Panel>

            <div className="grid gap-4 lg:grid-cols-2">
              <Panel title="By branch">
                <Table>
                  <TableHeader><TableRow><TableHead>Branch</TableHead><TableHead>Responses</TableHead><TableHead>Avg</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {a.byBranch.map((b) => (
                      <TableRow key={b.id}><TableCell>{b.name}</TableCell><TableCell className="tabular-nums">{b.sampleSize}</TableCell><TableCell className="tabular-nums">{b.averageRating ?? '—'}</TableCell></TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Panel>
              <Panel title="By doctor">
                <Table>
                  <TableHeader><TableRow><TableHead>Doctor</TableHead><TableHead>Responses</TableHead><TableHead>Avg</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {a.byDoctor.map((d) => (
                      <TableRow key={d.id}>
                        <TableCell>
                          {d.displayName}
                          {d.lowSample && <Chip tone="bg-muted text-muted-foreground ml-2">Small sample</Chip>}
                        </TableCell>
                        <TableCell className="tabular-nums">{d.sampleSize}</TableCell>
                        <TableCell className="tabular-nums">{d.averageRating ?? '—'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Panel>
            </div>
          </div>
        )}
      </Loaded>

      <Loaded query={list}>
        {(rows) => rows.length === 0 ? (
          <EmptyState art="allClear" title="No feedback entries yet">
            Feedback requests are scheduled automatically after appointments are marked completed.
          </EmptyState>
        ) : (
          <Panel title="Recent feedback">
            <Table>
              <TableHeader><TableRow><TableHead>Appointment</TableHead><TableHead>Patient</TableHead><TableHead>Doctor &amp; branch</TableHead><TableHead>Rating</TableHead><TableHead>Follow-up</TableHead><TableHead className="text-right">Action</TableHead></TableRow></TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>{r.appointmentNumber}</TableCell>
                    <TableCell>{r.patientName}</TableCell>
                    <TableCell>{r.doctorName}<div className="text-xs text-muted-foreground">{r.branchName}</div></TableCell>
                    <TableCell className="tabular-nums">
                      {r.overallRating ? `${r.overallRating}/5 (${r.sentiment})` : r.status}
                      {r.comment && <div className="max-w-xs truncate text-xs text-muted-foreground">{r.comment}</div>}
                    </TableCell>
                    <TableCell>
                      {r.followUpStatus !== 'NONE' && (
                        <StatusBadge tone={r.followUpStatus === 'OPEN' ? 'alert' : 'good'}>{r.followUpStatus}</StatusBadge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {r.followUpStatus === 'OPEN' && (
                        <Button size="sm" variant="outline" onClick={() => { setNote(''); setFollowUpTarget(r) }}>Review</Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
        )}
      </Loaded>

      <Dialog open={Boolean(followUpTarget)} onOpenChange={() => setFollowUpTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Review negative feedback</DialogTitle>
            <DialogDescription>Internal notes are private and never shown to the patient.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 py-2">
            <Label htmlFor="fb-note">Internal follow-up note</Label>
            <Input id="fb-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => resolve.mutate('REVIEWED')}>Mark reviewed</Button>
            <Button onClick={() => resolve.mutate('RESOLVED')}>Mark resolved</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { AnimatePresence } from 'motion/react'
import * as m from 'motion/react-m'
import { useId, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'
import { Chip, ConfirmButton, Empty, Loaded, Panel, StatusBadge } from '@/components/common'
import { FormError, SelectField, SubmitButton, TextField } from '@/components/form'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { optionalText, showApiError } from '@/lib/forms'
import { listItem } from '@/lib/motion'
import {
  CATEGORY_LABELS, DURATION_LABELS, formatDays, formatTimes, REASON_LABELS, REQUEST_LABELS, REQUEST_TONES, scheduleChanged, todayIn, useDoctorNames,
} from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import type { Conflict, Leave } from '@/lib/types'

export const describeLeave = (l: Pick<Leave, 'duration' | 'half' | 'startDate' | 'endDate' | 'start' | 'end'>) =>
  formatDays(l.startDate, l.endDate) + (l.duration === 'FULL_DAY' ? '' : l.duration === 'HALF_DAY' ? `, ${l.half === 'FIRST' ? 'first' : 'second'} half` : `, ${formatTimes(l)}`)

const schema = z.object({
  doctorId: z.string().min(1, 'Choose a doctor.'),
  duration: z.enum(['FULL_DAY', 'HALF_DAY', 'CUSTOM']), category: z.enum(['PERSONAL', 'MEDICAL', 'EMERGENCY', 'OTHER']),
  startDate: z.string().min(1, 'Choose a date.'), endDate: z.string(), half: z.enum(['FIRST', 'SECOND']), start: z.string(), end: z.string(), note: optionalText(500),
}).superRefine((v, ctx) => {
  const fail = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message })
  if (v.duration === 'FULL_DAY' && v.endDate && v.endDate < v.startDate) fail('endDate', 'Must not be before the first day.')
  if (v.duration === 'CUSTOM') {
    if (!v.start) fail('start', 'Enter a time.')
    if (!v.end) fail('end', 'Enter a time.')
    else if (v.end !== '00:00' && v.end <= v.start) fail('end', 'Must be after the start.')
  }
})

/** Add or edit. `asks`: the result waits for an admin. Without `doctorId` the person chooses the doctor. */
export function LeaveDialog({ open, leave, doctorId, asks, onClose }: { open: boolean; leave?: Leave; doctorId?: string; asks: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto">{open && <LeaveForm leave={leave} doctorId={doctorId} asks={asks} onDone={onClose} />}</DialogContent>
    </Dialog>
  )
}

function LeaveForm({ leave, doctorId, asks, onDone }: { leave?: Leave; doctorId?: string; asks: boolean; onDone: () => void }) {
  const clinic = useClinic()
  const names = useDoctorNames(clinic.id, !doctorId && !leave)
  // Admins may also record leave that is already over
  const min = clinic.can('schedule:manage') ? undefined : todayIn(clinic.timezone)
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      doctorId: leave?.doctorId ?? doctorId ?? '', duration: leave?.duration ?? 'FULL_DAY', category: leave?.category ?? 'PERSONAL', startDate: leave?.startDate ?? '',
      endDate: leave && leave.endDate !== leave.startDate ? leave.endDate : '', half: leave?.half ?? 'FIRST',
      start: leave?.duration === 'CUSTOM' ? leave.start : '', end: leave?.duration === 'CUSTOM' ? leave.end.replace('24:00', '00:00') : '', note: leave?.note ?? '',
    },
  })
  const duration = form.watch('duration')
  const submit = form.handleSubmit(async (v) => {
    const body = {
      duration: v.duration, category: v.category, startDate: v.startDate, note: v.note || null,
      ...(v.duration === 'FULL_DAY' ? { endDate: v.endDate || v.startDate } : { endDate: v.startDate }),
      ...(v.duration === 'HALF_DAY' && { half: v.half }), ...(v.duration === 'CUSTOM' && { start: v.start, end: v.end === '00:00' ? '24:00' : v.end }),
    }
    try {
      const { conflicts } = await api<{ conflicts: Conflict[] }>(`/doctors/${v.doctorId}/leaves${leave ? `/${leave.id}` : ''}`, { method: leave ? 'PATCH' : 'POST', clinicId: clinic.id, body })
      await scheduleChanged(clinic.id)
      announce(asks ? 'Leave request sent' : 'Leave saved', conflicts)
      onDone()
    } catch (error) { showApiError(form, error) }
  })
  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{leave ? 'Change leave' : asks ? 'Request leave' : 'Add leave'}</DialogTitle>
        <DialogDescription>{asks ? 'It counts once a clinic admin approves it.' : 'Existing appointments are not cancelled. You see which ones are affected.'}</DialogDescription>
      </DialogHeader>
      <FormError form={form} />
      {!doctorId && !leave && <SelectField form={form} name="doctorId" label="Doctor" options={names} placeholder="Choose a doctor" />}
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField form={form} name="duration" label="How long?" options={DURATION_LABELS} />
        <SelectField form={form} name="category" label="Reason" options={CATEGORY_LABELS} />
        <TextField form={form} name="startDate" label={duration === 'FULL_DAY' ? 'First day' : 'Date'} type="date" min={min} />
        {duration === 'FULL_DAY' && <TextField form={form} name="endDate" label="Last day (optional)" type="date" min={min} hint="Empty: one day." />}
        {duration === 'HALF_DAY' && <SelectField form={form} name="half" label="Which half?" options={{ FIRST: 'First half', SECOND: 'Second half' }} />}
      </div>
      {duration === 'CUSTOM' && (
        <div className="grid grid-cols-2 gap-4">
          <TextField form={form} name="start" label="From" type="time" />
          <TextField form={form} name="end" label="To" type="time" />
        </div>
      )}
      <TextField form={form} name="note" label="Note (optional)" hint="Seen by the doctor and people who manage schedules." autoComplete="off" />
      <DialogFooter><SubmitButton form={form} busy="Saving…">{leave ? 'Save leave' : asks ? 'Send request' : 'Add leave'}</SubmitButton></DialogFooter>
    </form>
  )
}

function announce(done: string, conflicts: Conflict[]) {
  if (conflicts.length === 0) toast.success(done)
  else toast.warning(`${done}. ${conflicts.length === 1 ? '1 appointment is' : `${conflicts.length} appointments are`} affected and must be moved.`)
}

/** Approve or refuse, with an optional answer. For leave and for working hours. */
export function DecisionButtons({ path, about, done }: { path: string; about: string; done: { approve: string; reject: string } }) {
  const clinic = useClinic()
  const id = useId()
  const [choice, setChoice] = useState<'approve' | 'reject' | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  async function decide() {
    setBusy(true)
    try {
      const { conflicts } = await api<{ conflicts?: Conflict[] }>(`${path}/${choice}`, { method: 'POST', clinicId: clinic.id, body: { note: note.trim() || null } })
      announce(done[choice!], conflicts ?? [])
      setChoice(null)
      await scheduleChanged(clinic.id)
    } catch (error) { toast.error((error as Error).message) }
    setBusy(false)
  }
  return (
    <>
      <Button aria-label={`Approve: ${about}`} onClick={() => setChoice('approve')}>Approve</Button>
      <Button variant="outline" aria-label={`Refuse: ${about}`} onClick={() => setChoice('reject')}>Refuse</Button>
      <Dialog open={choice !== null} onOpenChange={(open) => { if (!open) setChoice(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{choice === 'approve' ? 'Approve this request?' : 'Refuse this request?'}</DialogTitle>
            <DialogDescription>{about}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor={id}>Answer to the doctor (optional)</Label>
            <Input id={id} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} autoComplete="off" />
          </div>
          <DialogFooter>
            <Button variant={choice === 'reject' ? 'destructive' : 'default'} disabled={busy} onClick={decide}>
              {busy ? 'Saving…' : choice === 'approve' ? 'Approve request' : 'Refuse request'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export function LeaveList({ leaves, showDoctor, canChange, asks }: { leaves: Leave[]; showDoctor?: boolean; canChange: boolean; asks: boolean }) {
  const clinic = useClinic()
  const [editing, setEditing] = useState<Leave | null>(null)
  const today = todayIn(clinic.timezone)
  return (
    <>
      <ul className="divide-y">
        {leaves.map((l) => {
          const isOpen = (l.status === 'PENDING' || l.status === 'APPROVED') && l.endDate >= today
          const about = `${l.doctor.displayName}, ${describeLeave(l)}`
          return (
            <li key={l.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
              <div className="min-w-0 basis-60 grow">
                <h3 className="flex flex-wrap items-center gap-2 font-semibold">
                  {showDoctor ? l.doctor.displayName : describeLeave(l)} <Chip tone={REQUEST_TONES[l.status]}>{REQUEST_LABELS[l.status]}</Chip>
                </h3>
                {showDoctor && <p>{describeLeave(l)}</p>}
                {(l.category || l.note) && <p className="break-words text-muted-foreground">{[l.category && CATEGORY_LABELS[l.category], l.note].filter(Boolean).join(': ')}</p>}
                {l.decisionNote && <p className="break-words text-muted-foreground">Answer: {l.decisionNote}</p>}
              </div>
              {isOpen && (
                <div className="flex flex-wrap gap-2">
                  {l.status === 'PENDING' && clinic.can('schedule:approve') && (
                    <DecisionButtons path={`/leaves/${l.id}`} about={about} done={{ approve: 'Leave approved', reject: 'Leave refused' }} />
                  )}
                  {/* Approved leave can only be changed by somebody who could also approve it */}
                  {canChange && (l.status === 'PENDING' || !asks) && <Button variant="outline" aria-label={`Change leave: ${about}`} onClick={() => setEditing(l)}>Change</Button>}
                  {canChange && (
                    <ConfirmButton
                      destructive label="Cancel leave" confirm="Cancel leave" done="Leave cancelled" title="Cancel this leave?"
                      description={`${about}. Normal working hours apply again. The entry stays in the history.`}
                      action={async () => { await api(`/doctors/${l.doctorId}/leaves/${l.id}`, { method: 'DELETE', clinicId: clinic.id }); await scheduleChanged(clinic.id) }}
                    />
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      <LeaveDialog open={editing !== null} leave={editing ?? undefined} asks={asks} onClose={() => setEditing(null)} />
    </>
  )
}

export const conflictsQuery = (clinicId: string) => ({
  queryKey: ['clinic', clinicId, 'conflicts'], queryFn: () => api<{ items: Conflict[]; total: number }>('/schedule-conflicts', { clinicId }),
})

/** Appointments that no longer fit. Shown only while there are any, unless `always`. */
export function ConflictsPanel({ always, limit = Infinity }: { always?: boolean; limit?: number }) {
  const clinic = useClinic()
  const conflicts = useQuery({ ...conflictsQuery(clinic.id), enabled: clinic.can('doctor:read-all') })
  if (!clinic.can('doctor:read-all') || (!always && !conflicts.isError && !conflicts.data?.total)) return null
  return (
    <Panel title="Appointments to move">
      <Loaded query={conflicts}>
        {({ items, total }) => items.length === 0 ? <Empty>Every upcoming appointment fits the doctors' hours.</Empty> : (
          <>
            <ul className="divide-y">
              <AnimatePresence initial={false}>
                {items.slice(0, limit).map((c) => (
                  <m.li key={c.appointmentId} {...listItem} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3">
                    <span>
                      <span className="block font-medium">{formatDateTime(c.startsAt, clinic.timezone)}</span>
                      <span className="block text-muted-foreground">{c.doctor.displayName}, {c.branch.name}</span>
                    </span>
                    <span className="flex flex-wrap items-center gap-3">
                      <StatusBadge tone="alert">{REASON_LABELS[c.reason]}</StatusBadge>
                      <Button asChild variant="outline"><Link to={`/c/${clinic.id}/doctors/${c.doctor.id}`} aria-label={`Open doctor: ${c.doctor.displayName}`}>Open doctor</Link></Button>
                    </span>
                  </m.li>
                ))}
              </AnimatePresence>
            </ul>
            {total > limit && <p className="border-t px-5 py-3"><Link className="font-medium text-primary underline underline-offset-4" to={`/c/${clinic.id}/leave`}>See all {total}</Link></p>}
          </>
        )}
      </Loaded>
    </Panel>
  )
}

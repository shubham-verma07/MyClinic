import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { useFieldArray, useForm, type UseFormReturn } from 'react-hook-form'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'
import { Loaded, PageHeader, Panel } from '@/components/common'
import { optionalMinutes } from '@/components/doctor-form'
import { FormError, SelectField, SubmitButton, TextField } from '@/components/form'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { api } from '@/lib/api'
import { optionalText, showApiError } from '@/lib/forms'
import { BREAK_LABELS, minutesOf, scheduleChanged, WEEKDAYS } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import type { BreakKind, Doctor, DoctorSchedule, Schedule } from '@/lib/types'
import { doctorQuery, scheduleQuery, useRights } from './doctor'

/** A time field ends its day at 00:00, the API at 24:00. */
const toEnd = (time: string) => (time === '00:00' ? '24:00' : time)
const fromEnd = (time: string) => (time === '24:00' ? '00:00' : time)

const time = z.string().regex(/^\d\d:\d\d$/, 'Enter a time.')
const KINDS = ['LUNCH', 'TEA', 'PERSONAL', 'CUSTOM'] as const satisfies BreakKind[]
const breakSchema = z.object({ start: time, end: time, kind: z.enum(KINDS), label: optionalText(80) })
const sessionSchema = z.object({ weekday: z.number(), branchId: z.string().min(1, 'Choose a branch.'), start: time, end: time, breaks: z.array(breakSchema) })
export const hoursSchema = z.object({
  effectiveFrom: z.string().min(1, 'Choose a date.'), effectiveTo: z.string(), note: optionalText(500),
  consultationMinutes: optionalMinutes(5, 240), bufferMinutes: optionalMinutes(0, 120), slotIntervalMinutes: optionalMinutes(5, 480),
  sessions: z.array(sessionSchema),
}).superRefine((v, ctx) => {
  const fail = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message })
  if (v.effectiveTo && v.effectiveTo < v.effectiveFrom) fail(['effectiveTo'], 'Must not be before the first day.')
  const range = (r: { start: string; end: string }) => ({ start: minutesOf(r.start), end: minutesOf(toEnd(r.end)) })
  v.sessions.forEach((s, i) => {
    const own = range(s)
    if (own.end <= own.start) return fail(['sessions', i, 'end'], 'Must be after the start.')
    v.sessions.slice(0, i).forEach((other) => {
      const o = range(other)
      if (other.weekday === s.weekday && own.start < o.end && o.start < own.end) fail(['sessions', i, 'start'], 'Overlaps other hours of this day.')
    })
    s.breaks.forEach((b, j) => {
      const pause = range(b)
      const at = (field: string) => ['sessions', i, 'breaks', j, field]
      if (pause.end <= pause.start) fail(at('end'), 'Must be after the start.')
      else if (pause.start < own.start || pause.end > own.end) fail(at('start'), 'Must be within the working hours.')
      else if (s.breaks.slice(0, j).map(range).some((o) => pause.start < o.end && o.start < pause.end)) fail(at('start'), 'Overlaps another break.')
    })
  })
})
type Hours = z.infer<typeof hoursSchema>
type HoursForm = UseFormReturn<Hours>

/** The whole week from a date on, or with ?one=day the hours of a single date. */
export function HoursPage() {
  const clinic = useClinic()
  const { doctorId = '' } = useParams()
  const isDay = useSearchParams()[0].get('one') === 'day'
  const doctor = useQuery(doctorQuery(clinic.id, doctorId))
  // Fresh, or the form would start from hours that somebody else has just replaced
  const schedule = useQuery({ ...scheduleQuery(clinic.id, doctorId), staleTime: 0, refetchOnWindowFocus: false })
  const right = useRights().hours
  const title = isDay ? 'Change one day' : 'Weekly hours'
  return (
    <>
      <PageHeader title={doctor.data ? `${title}: ${doctor.data.displayName}` : title} />
      <Loaded query={doctor}>
        {(d) => (
          <Loaded query={schedule}>
            {(s) => right === 'NONE'
              ? <Panel><p className="p-5">Your clinic admin sets the hours. Ask them for changes.</p></Panel>
              : <Editor key={String(isDay)} doctor={d} schedule={s} isDay={isDay} asks={right === 'APPROVAL'} />}
          </Loaded>
        )}
      </Loaded>
    </>
  )
}

const text = (n: number | null | undefined) => (n == null ? '' : String(n))
const toForm = (schedule: DoctorSchedule, base: Schedule | null): Hours => ({
  effectiveFrom: schedule.today, effectiveTo: '', note: '',
  consultationMinutes: text(base?.consultationMinutes), bufferMinutes: text(base?.bufferMinutes), slotIntervalMinutes: text(base?.slotIntervalMinutes),
  sessions: (base?.sessions ?? []).map((s) => ({
    weekday: s.weekday, branchId: s.branch.id, start: s.start, end: fromEnd(s.end),
    breaks: s.breaks.map((b) => ({ start: b.start, end: fromEnd(b.end), kind: b.kind, label: b.label ?? '' })),
  })),
})

function Editor({ doctor, schedule, isDay, asks }: { doctor: Doctor; schedule: DoctorSchedule; isDay: boolean; asks: boolean }) {
  const clinic = useClinic()
  const navigate = useNavigate()
  const back = `/c/${clinic.id}/doctors/${doctor.id}`
  const branches = Object.fromEntries(doctor.branches.filter((b) => b.isActive).map((b) => [b.id, b.name]))
  const form = useForm<Hours>({
    resolver: zodResolver(hoursSchema), defaultValues: toForm(schedule, isDay ? null : schedule.current ?? schedule.upcoming[0] ?? null),
  })
  const sessions = useFieldArray({ control: form.control, name: 'sessions' })
  const usual = schedule.defaults

  const submit = form.handleSubmit(async ({ effectiveFrom, effectiveTo, note, sessions: rows, ...sizes }) => {
    const size = (v: string) => (v === '' ? null : Number(v))
    const list = rows.map(({ weekday, ...s }) => ({
      ...s, end: toEnd(s.end), ...(isDay ? {} : { weekday }), breaks: s.breaks.map((b) => ({ ...b, end: toEnd(b.end), label: b.label || null })),
    }))
    try {
      if (isDay) {
        await api(`/doctors/${doctor.id}/schedule-overrides`, { method: 'POST', clinicId: clinic.id, body: { date: effectiveFrom, sessions: list, note: note || null } })
      } else {
        await api(`/doctors/${doctor.id}/schedule`, {
          method: 'PUT', clinicId: clinic.id,
          body: {
            sessions: list, effectiveFrom, effectiveTo: effectiveTo || undefined, note: note || null, consultationMinutes: size(sizes.consultationMinutes),
            bufferMinutes: size(sizes.bufferMinutes), slotIntervalMinutes: size(sizes.slotIntervalMinutes),
          },
        })
      }
      await scheduleChanged(clinic.id)
      toast.success(asks ? 'Request sent to your clinic admin' : 'Hours saved')
      await navigate(back)
    } catch (error) { showApiError(form, error) }
  })

  const rowsOf = (weekday: number) => sessions.fields.map((f, index) => ({ ...f, index })).filter((f) => f.weekday === weekday)
  function add(weekday: number) {
    const last = form.getValues('sessions').filter((s) => s.weekday === weekday).at(-1)
    sessions.append({ weekday, branchId: last?.branchId ?? Object.keys(branches)[0] ?? '', start: last ? '17:00' : '09:00', end: last ? '20:00' : '13:00', breaks: [] })
  }
  function copy(from: number, to: number[]) {
    const all = form.getValues('sessions')
    const source = all.filter((s) => s.weekday === from)
    form.setValue('sessions', [...all.filter((s) => !to.includes(s.weekday)), ...to.flatMap((weekday) => source.map((s) => ({ ...structuredClone(s), weekday })))], { shouldDirty: true })
    toast.success(`${WEEKDAYS[from]} copied`)
  }

  if (Object.keys(branches).length === 0) {
    return <Panel><p className="p-5">{doctor.displayName} has no open branch. Assign one first: working hours belong to a branch.</p></Panel>
  }
  return (
    <form onSubmit={submit} noValidate className="grid gap-6">
      <Panel title={isDay ? 'Which day?' : 'From when?'}>
        <div className="grid gap-4 p-5 sm:grid-cols-2">
          <TextField form={form} name="effectiveFrom" label={isDay ? 'Date' : 'First day'} type="date" min={schedule.today} />
          {!isDay && <TextField form={form} name="effectiveTo" label="Last day (optional)" type="date" min={schedule.today} hint="Afterwards the earlier hours apply again. Empty: until further notice." />}
          <TextField form={form} name="note" label={asks ? 'Message to your admin (optional)' : 'Note (optional)'} className="sm:col-span-2" autoComplete="off" />
        </div>
      </Panel>

      <Panel title={isDay ? 'Hours on this day' : 'Hours'}>
        <ul className="divide-y">
          {(isDay ? [0] : [1, 2, 3, 4, 5, 6, 7]).map((weekday) => {
            const rows = rowsOf(weekday)
            const name = isDay ? 'this day' : WEEKDAYS[weekday]
            return (
              <li key={weekday} className="grid gap-3 px-5 py-4 lg:grid-cols-[8rem_minmax(0,1fr)]">
                {!isDay && <h3 className="text-lg font-semibold lg:pt-6">{name}</h3>}
                <div className="grid gap-4 lg:col-start-2">
                  {rows.length === 0 && <p className="text-muted-foreground lg:pt-6">Day off</p>}
                  {rows.map((r, n) => (
                    <SessionRow key={r.id} form={form} index={r.index} label={rows.length > 1 ? `${name}, part ${n + 1}` : name} branches={branches} onRemove={() => sessions.remove(r.index)} />
                  ))}
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" aria-label={`Add hours on ${name}`} onClick={() => add(weekday)}><Plus />Add hours</Button>
                    {!isDay && rows.length > 0 && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild><Button type="button" variant="outline" aria-label={`Copy ${name} to other days`}>Copy</Button></DropdownMenuTrigger>
                        <DropdownMenuContent align="start">
                          <DropdownMenuItem onSelect={() => copy(weekday, [1, 2, 3, 4, 5].filter((d) => d !== weekday))}>Monday to Friday</DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => copy(weekday, [1, 2, 3, 4, 5, 6].filter((d) => d !== weekday))}>Monday to Saturday</DropdownMenuItem>
                          {[1, 2, 3, 4, 5, 6, 7].filter((d) => d !== weekday).map((d) => <DropdownMenuItem key={d} onSelect={() => copy(weekday, [d])}>Only {WEEKDAYS[d]}</DropdownMenuItem>)}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      </Panel>

      {!isDay && (
        <Panel title="Appointment length">
          <div className="grid gap-4 p-5 sm:grid-cols-3">
            <TextField form={form} name="consultationMinutes" label="Minutes per consultation" inputMode="numeric" placeholder={`${usual.consultationMinutes}`} hint={`Empty: ${usual.consultationMinutes}, as in the profile.`} />
            <TextField form={form} name="bufferMinutes" label="Minutes free afterwards" inputMode="numeric" placeholder={`${usual.bufferMinutes}`} hint={`Empty: ${usual.bufferMinutes}.`} />
            <TextField form={form} name="slotIntervalMinutes" label="New start every" inputMode="numeric" placeholder={text(usual.slotIntervalMinutes)} hint={usual.slotIntervalMinutes ? `In minutes. Empty: ${usual.slotIntervalMinutes}.` : 'In minutes. Empty: one after the other.'} />
          </div>
        </Panel>
      )}

      <FormError form={form} />
      <div className="flex flex-wrap gap-3">
        <SubmitButton form={form} busy="Saving…">{asks ? 'Send request' : isDay ? 'Save day' : 'Save hours'}</SubmitButton>
        <Button asChild variant="outline"><Link to={back}>Cancel</Link></Button>
      </div>
    </form>
  )
}

function SessionRow({ form, index, label, branches, onRemove }: { form: HoursForm; index: number; label: string; branches: Record<string, string>; onRemove: () => void }) {
  const breaks = useFieldArray({ control: form.control, name: `sessions.${index}.breaks` })
  return (
    <fieldset className="grid gap-3">
      <legend className="sr-only">{label}</legend>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-[8.5rem_8.5rem_minmax(0,1fr)_auto]">
        <TextField form={form} name={`sessions.${index}.start`} label="From" type="time" />
        <TextField form={form} name={`sessions.${index}.end`} label="To" type="time" />
        <SelectField form={form} name={`sessions.${index}.branchId`} label="Branch" options={branches} className="col-span-2 sm:col-span-1" />
        <Button type="button" variant="outline" size="icon" className="sm:mt-5" aria-label={`Remove hours: ${label}`} onClick={onRemove}><Trash2 /></Button>
      </div>
      {breaks.fields.map((b, j) => (
        <div key={b.id} className="grid grid-cols-2 gap-3 rounded-md bg-muted p-3 sm:grid-cols-[7.75rem_8.5rem_9rem_minmax(0,1fr)_auto]">
          <TextField form={form} name={`sessions.${index}.breaks.${j}.start`} label="Break from" type="time" />
          <TextField form={form} name={`sessions.${index}.breaks.${j}.end`} label="Break to" type="time" />
          <SelectField form={form} name={`sessions.${index}.breaks.${j}.kind`} label="Kind" options={BREAK_LABELS} />
          <TextField form={form} name={`sessions.${index}.breaks.${j}.label`} label="Name (optional)" autoComplete="off" />
          <Button type="button" variant="outline" size="icon" className="sm:mt-5" aria-label={`Remove break ${j + 1}: ${label}`} onClick={() => breaks.remove(j)}><Trash2 /></Button>
        </div>
      ))}
      <Button type="button" variant="ghost" className="justify-self-start" aria-label={`Add break: ${label}`} onClick={() => breaks.append({ start: '13:00', end: '13:30', kind: 'LUNCH', label: '' })}><Plus />Add break</Button>
    </fieldset>
  )
}

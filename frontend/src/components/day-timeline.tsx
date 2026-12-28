import * as m from 'motion/react-m'
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { growX, TIMING } from '@/lib/motion'
import { DAY_LABELS, describeDay, describeMoment, formatTime, formatTimes, minutesOf, momentAt } from '@/lib/schedule'
import type { CalendarAppointment, CalendarDay, CalendarDoctor, Time } from '@/lib/types'
import { cn } from '@/lib/utils'

const APPOINTMENT_TONES: Record<CalendarAppointment['status'], string> = {
  PENDING_APPROVAL: 'bg-waiting ring-1 ring-inset ring-highlight-foreground/60',
  RESCHEDULE_REQUESTED: 'bg-waiting ring-1 ring-inset ring-highlight-foreground/60',
  CONFIRMED: 'bg-primary',
  COMPLETED: 'bg-primary/50',
  NO_SHOW: 'bg-muted-foreground/60',
  CANCELLED: 'bg-muted-foreground/40',
  REJECTED: 'bg-destructive/50',
  EXPIRED: 'bg-muted-foreground/30',
}
const CONFLICT_TONE = 'bg-destructive'

const timeAt = (minute: number): Time => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
const hourLabel = (hour: number) => formatTime(timeAt(hour * 60)).replace(':00', '')

interface Row { doctor: CalendarDoctor; day: CalendarDay }
interface Tip extends Row { minute: number; touch: boolean; at: DOMRect }

/**
 * One day at the clinic, one row per doctor, on a common hour scale. Pointing at a row tells what happens at that
 * minute; a click opens the doctor. On touch screens the first tap tells, and the box has the link.
 */
export function DayTimeline({ doctors, now, conflicts, hrefOf, avatar }: {
  doctors: CalendarDoctor[]
  /** Minute of the day at the clinic */
  now: number
  /** Appointments that no longer fit the doctor's day */
  conflicts: ReadonlySet<string>
  hrefOf: (doctor: CalendarDoctor) => string
  avatar?: (doctor: CalendarDoctor) => ReactNode
}) {
  const navigate = useNavigate()
  const scroller = useRef<HTMLDivElement>(null)
  const [tip, setTip] = useState<Tip | null>(null)
  const rows: Row[] = doctors.map((doctor) => ({ doctor, day: doctor.days[0] }))

  const times = rows.flatMap(({ day }) => [...day.sessions, ...day.appointments])
  const first = Math.max(0, Math.floor(Math.min(...times.map((t) => minutesOf(t.start)), times.length ? Infinity : 540) / 60))
  const last = Math.min(24, Math.max(first + 8, Math.ceil(Math.max(...times.map((t) => minutesOf(t.end)), times.length ? 0 : 1080) / 60)))
  const share = (minute: number) => ((Math.min(Math.max(minute, first * 60), last * 60) - first * 60) / ((last - first) * 60)) * 100
  const place = (r: { start: Time; end: Time }) => ({ left: `${share(minutesOf(r.start))}%`, width: `${share(minutesOf(r.end)) - share(minutesOf(r.start))}%` })
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i)
  const isOpen = now >= first * 60 && now <= last * 60

  // Small screens scroll sideways: begin at the present, not in the early morning
  useEffect(() => {
    const el = scroller.current
    if (el && isOpen) el.scrollLeft = (el.scrollWidth * share(now)) / 100 - el.clientWidth / 3
    // Only once: later it would take the view away from the reader
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function point(e: PointerEvent, row: Row) {
    const track = e.currentTarget.getBoundingClientRect()
    const minute = Math.round(((e.clientX - track.left) / track.width) * (last - first) * 60) + first * 60
    setTip({ ...row, minute: Math.min(Math.max(minute, first * 60), last * 60 - 1), touch: e.pointerType === 'touch', at: new DOMRect(e.clientX, track.top, 0, track.height) })
  }

  return (
    <div ref={scroller} role="region" aria-label="Timeline of the day" tabIndex={0} className="overflow-x-auto outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
      <div style={{ minWidth: `${(last - first) * 3.75}rem` }} className="relative pb-3 [--names:0rem] md:[--names:15rem]">
        <div aria-hidden className="relative mr-5 ml-[calc(var(--names)+1.25rem)] h-14">
          {hours.map((h, i) => (
            <span key={h} style={{ left: `${share(h * 60)}%` }} className={cn('absolute bottom-1.5 text-sm whitespace-nowrap text-muted-foreground tabular-nums', i === hours.length - 1 ? '-translate-x-full' : i > 0 && '-translate-x-1/2')}>{hourLabel(h)}</span>
          ))}
        </div>
        <ul>
          {rows.map(({ doctor, day }, i) => (
            <li key={doctor.id} className="border-t py-2.5 md:grid md:grid-cols-[calc(var(--names)+1.25rem)_minmax(0,1fr)] md:items-center">
              <div className="sticky left-0 z-10 mb-1.5 flex w-fit max-w-[80vw] items-center gap-2.5 bg-card px-5 md:mb-0 md:max-w-full md:pr-3">
                {avatar?.(doctor)}
                <span className="min-w-0 leading-tight">
                  <span className="block truncate font-medium">{doctor.displayName}</span>
                  <span className="block truncate text-sm text-muted-foreground">{describeMoment(momentAt(day, now))}</span>
                </span>
              </div>
              <Link
                to={hrefOf(doctor)} aria-label={`${doctor.displayName}: ${describeDay(day)}. Open schedule`}
                onPointerMove={(e) => { if (e.pointerType !== 'touch') point(e, { doctor, day }) }}
                onPointerLeave={() => setTip((t) => (t?.touch ? t : null))}
                onPointerUp={(e) => { if (e.pointerType === 'touch') point(e, { doctor, day }) }}
                onClick={(e) => { if ((e.nativeEvent as globalThis.PointerEvent).pointerType === 'touch') e.preventDefault() }}
                className="relative mx-5 block h-12 rounded-md bg-muted outline-none hover:ring-2 hover:ring-primary/40 focus-visible:ring-3 focus-visible:ring-ring md:mx-0 md:mr-5"
              >
                <span className="absolute inset-0 overflow-hidden rounded-md">
                  {hours.slice(1, -1).map((h) => <span key={h} style={{ left: `${share(h * 60)}%` }} className="absolute inset-y-0 border-l" />)}
                  {day.sessions.map((s) => (
                    <span key={s.start} style={place(s)} className="absolute inset-y-0">
                      <m.span {...growX(i)} className={cn('absolute inset-0 rounded-sm', s.holiday || day.status === 'INACTIVE' ? 'bg-secondary' : 'bg-shift')} />
                    </span>
                  ))}
                  {day.sessions.flatMap((s) => s.breaks).map((b) => <span key={b.start} style={place(b)} className="stripes absolute inset-y-0" />)}
                  {day.leaves.map((l) => <span key={l.start} style={place(l)} className="hatched absolute inset-y-0" />)}
                  {day.appointments.map((a) => (
                    <m.span
                      key={a.id} style={place(a)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ ...TIMING.ui, delay: 0.25 }}
                      className="absolute inset-y-2 px-px"
                    >
                      <span className={cn('block h-full rounded-[3px]', conflicts.has(a.id) ? CONFLICT_TONE : APPOINTMENT_TONES[a.status])} />
                    </m.span>
                  ))}
                  {day.status !== 'WORKING' && <span className="absolute inset-0 grid place-content-center text-sm font-medium text-foreground"><span className="rounded bg-card px-2">{DAY_LABELS[day.status]}</span></span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {isOpen && (
          <div aria-hidden className="pointer-events-none absolute inset-y-0 right-5 left-[calc(var(--names)+1.25rem)]">
            <div style={{ left: `${share(now)}%` }} className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-highlight transition-[left] duration-500">
              <span className="absolute top-1 left-1/2 -translate-x-1/2 rounded-full bg-highlight px-2.5 text-sm font-semibold whitespace-nowrap text-highlight-foreground tabular-nums">{formatTime(timeAt(now))}</span>
            </div>
          </div>
        )}
      </div>
      <Popover open={tip !== null} onOpenChange={(open) => { if (!open) setTip(null) }}>
        {tip && <>
          <PopoverAnchor virtualRef={{ current: { getBoundingClientRect: () => tip.at } }} />
          <PopoverContent
            side="top" aria-label={`${tip.doctor.displayName}, details`} onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()}
            className={cn('w-64 gap-1 p-3 text-base', !tip.touch && 'pointer-events-none')}
          >
            <p className="font-medium">{tip.doctor.displayName}</p>
            <p><span className="font-semibold tabular-nums">{formatTime(timeAt(tip.minute))}</span> {describeMoment(momentAt(tip.day, tip.minute))}</p>
            <p className="text-sm text-muted-foreground">{details(tip, conflicts)}</p>
            {tip.touch && <Button size="sm" className="mt-1" onClick={() => navigate(hrefOf(tip.doctor))}>Open schedule</Button>}
          </PopoverContent>
        </>}
      </Popover>
    </div>
  )
}

function details({ day, minute }: Tip, conflicts: ReadonlySet<string>): string {
  const appointment = day.appointments.find((a) => minutesOf(a.start) <= minute && minute < minutesOf(a.end))
  if (appointment) {
    const text: Record<CalendarAppointment['status'], string> = {
      PENDING_APPROVAL: 'waiting for approval',
      RESCHEDULE_REQUESTED: 'reschedule requested',
      CONFIRMED: 'booked',
      COMPLETED: 'done',
      NO_SHOW: 'did not come',
      CANCELLED: 'cancelled',
      REJECTED: 'rejected',
      EXPIRED: 'expired',
    }
    return `${formatTimes(appointment)}, ${text[appointment.status]}${conflicts.has(appointment.id) ? '. Does not fit the doctor’s day any more.' : ''}`
  }
  const session = day.sessions.find((s) => minutesOf(s.start) <= minute && minute < minutesOf(s.end))
  return session ? `${formatTimes(session)} at ${session.branch.name}` : describeDay(day)
}

export function TimelineLegend() {
  const items = [['bg-shift', 'Working'], ['stripes', 'Break'], ['hatched', 'Leave'], [APPOINTMENT_TONES.CONFIRMED, 'Booked'], [APPOINTMENT_TONES.PENDING_APPROVAL, 'Waiting for approval'], [CONFLICT_TONE, 'Needs moving']]
  return (
    <ul aria-label="Colours" className="flex flex-wrap gap-x-4 gap-y-1 border-t px-5 py-3 text-sm text-muted-foreground">
      {items.map(([tone, label]) => <li key={label} className="flex items-center gap-1.5"><span aria-hidden className={cn('size-3.5 rounded-[3px]', tone)} />{label}</li>)}
    </ul>
  )
}

import {
  CalendarCheck2,
  CalendarSync,
  Check,
  CheckCheck,
  Clock,
  MessageSquareText,
  ShieldCheck,
  Stethoscope,
  TriangleAlert,
  UserRound,
  Wifi,
} from 'lucide-react'
import * as m from 'motion/react-m'
import { useState } from 'react'
import { staggerContainer, staggerItem, TIMING } from '@/lib/motion'
import { cn } from '@/lib/utils'

const SAMPLE_DOCTORS = [
  {
    id: 'asha',
    name: 'Dr. Asha Kulkarni',
    initials: 'AK',
    specialty: 'Family medicine',
    branch: 'Kothrud',
    status: 'At work now',
    tone: 'bg-primary',
    nextSlot: '11:30 am',
    bars: [
      { left: 6, width: 34, cls: 'bg-shift' },
      { left: 40, width: 6, cls: 'stripes' },
      { left: 46, width: 22, cls: 'bg-shift' },
      { left: 12, width: 8, cls: 'bg-primary' },
      { left: 23, width: 8, cls: 'bg-primary' },
      { left: 33, width: 6, cls: 'bg-waiting' },
      { left: 52, width: 8, cls: 'bg-primary' },
    ],
  },
  {
    id: 'vikram',
    name: 'Dr. Vikram Rao',
    initials: 'VR',
    specialty: 'General physician',
    branch: 'Baner',
    status: 'On a break',
    tone: 'bg-waiting',
    nextSlot: '1:45 pm',
    bars: [
      { left: 14, width: 28, cls: 'bg-shift' },
      { left: 42, width: 8, cls: 'stripes' },
      { left: 58, width: 32, cls: 'bg-shift' },
      { left: 20, width: 9, cls: 'bg-primary' },
      { left: 64, width: 8, cls: 'bg-primary' },
      { left: 74, width: 10, cls: 'hatched border border-dashed border-foreground/45' },
    ],
  },
] as const

const SAMPLE_PATIENTS = [
  { name: 'Meera Deshmukh', phone: '••••4821', source: 'WhatsApp', verified: true },
  { name: 'Rohan Joshi', phone: '••••1094', source: 'Manual', verified: false },
] as const

/**
 * Interactive 6-module "Living Bento Diagnostics" preview representing actual DocDin workflows.
 * All names and numbers are explicitly fictional demo data.
 */
export function LivingBentoHero() {
  const [activeDoc, setActiveDoc] = useState<'asha' | 'vikram'>('asha')
  const selected = SAMPLE_DOCTORS.find((d) => d.id === activeDoc) ?? SAMPLE_DOCTORS[0]

  return (
    <m.div
      variants={staggerContainer}
      initial="initial"
      animate="animate"
      className="relative grid gap-3 rounded-2xl border border-border bg-card/90 p-3 shadow-[var(--shadow-float)] sm:p-4"
      aria-label="Interactive preview of DocDin workspace using fictional sample data"
    >
      {/* Top disclaimer bar so visitors know preview records are fictional */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-1 pb-2.5">
        <div className="flex items-center gap-2">
          <span className="size-2 rounded-full bg-primary" aria-hidden />
          <span className="font-heading text-xs font-bold text-foreground">Sunrise Family Clinic</span>
          <span className="text-xs text-muted-foreground max-sm:hidden">· Sample preview</span>
        </div>
        <span className="rounded-full border border-border bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
          Fictional demo data
        </span>
      </div>

      {/* Row 1: Appointment Overview + Doctor Availability */}
      <div className="grid gap-3 sm:grid-cols-[1.2fr_1fr]">
        {/* Module 1: Appointment overview */}
        <m.article variants={staggerItem} className="rounded-xl border border-border bg-background/70 p-3.5">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <CalendarCheck2 aria-hidden className="size-3.5 text-primary" />
              Today&apos;s appointments
            </span>
            <span className="text-[11px] text-muted-foreground tabular-nums">en-IN · IST</span>
          </div>
          <dl className="grid grid-cols-3 gap-2">
            {[
              { label: 'Confirmed', value: '12', tone: 'text-foreground' },
              { label: 'Pending', value: '3', tone: 'text-pending-foreground' },
              { label: 'Completed', value: '7', tone: 'text-primary' },
            ].map((stat) => (
              <div key={stat.label} className="rounded-lg border border-border/80 bg-card px-2.5 py-2">
                <dd className={cn('font-heading text-xl leading-none font-bold tabular-nums', stat.tone)}>
                  {stat.value}
                </dd>
                <dt className="mt-1 text-[11px] text-muted-foreground">{stat.label}</dt>
              </div>
            ))}
          </dl>
        </m.article>

        {/* Module 2: Doctor availability selector */}
        <m.article variants={staggerItem} className="rounded-xl border border-border bg-background/70 p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Stethoscope aria-hidden className="size-3.5 text-primary" />
              Doctor availability
            </span>
          </div>
          <div className="grid gap-1.5" role="group" aria-label="Select sample doctor">
            {SAMPLE_DOCTORS.map((doc) => {
              const active = doc.id === activeDoc
              return (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => setActiveDoc(doc.id)}
                  aria-pressed={active}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                    active ? 'border-primary/40 bg-ok/65' : 'border-transparent bg-card hover:bg-muted',
                  )}
                >
                  <span className="relative grid size-7 shrink-0 place-content-center rounded-full bg-navy text-[10px] font-bold text-white">
                    {doc.initials}
                    <span aria-hidden className={cn('absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-card', doc.tone)} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold text-foreground">{doc.name}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">{doc.status} · {doc.branch}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </m.article>
      </div>

      {/* Module 3: Zero-PII Appointment Timeline (updates when doctor clicked!) */}
      <m.article variants={staggerItem} className="rounded-xl border border-border bg-card p-3.5">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock aria-hidden className="size-3.5 text-primary" />
            <span className="text-xs font-semibold text-foreground">Zero-PII schedule · {selected.name}</span>
          </div>
          <span className="text-[11px] font-medium text-primary tabular-nums">Next free: {selected.nextSlot}</span>
        </div>
        <div className="relative h-10 overflow-hidden rounded-lg border border-border bg-muted/70">
          {[20, 40, 60, 80].map((pct) => (
            <span key={pct} style={{ left: `${pct}%` }} className="absolute inset-y-0 border-l border-border/80" aria-hidden />
          ))}
          {selected.bars.map((bar, i) => (
            <m.span
              key={`${selected.id}-${i}`}
              initial={{ opacity: 0, scaleX: 0.7 }}
              animate={{ opacity: 1, scaleX: 1 }}
              transition={{ ...TIMING.ui, delay: i * 0.03 }}
              style={{ left: `${bar.left}%`, width: `${bar.width}%`, transformOrigin: 'left' }}
              className={cn(
                'absolute rounded-sm',
                bar.cls === 'bg-shift' || bar.cls === 'stripes' ? 'inset-y-0' : 'inset-y-2',
                bar.cls,
              )}
              aria-hidden
            />
          ))}
          {/* Current time marker */}
          <span style={{ left: '38%' }} className="absolute inset-y-0 w-0.5 bg-highlight" aria-hidden />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="tabular-nums">9 am – 7 pm · no patient names on calendar</span>
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-xs bg-primary" />Booked</span>
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-xs bg-waiting" />Pending</span>
            <span className="inline-flex items-center gap-1"><span className="hatched size-2 rounded-xs border border-foreground/30" />Busy</span>
          </div>
        </div>
      </m.article>

      {/* Row 3: Patient Registry + WhatsApp + Google Calendar Sync */}
      <div className="grid gap-3 sm:grid-cols-3">
        {/* Module 4: Patient management preview */}
        <m.article variants={staggerItem} className="rounded-xl border border-border bg-background/70 p-3">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <UserRound aria-hidden className="size-3.5 text-primary" />
            Patients
          </div>
          <ul className="grid gap-1.5">
            {SAMPLE_PATIENTS.map((p) => (
              <li key={p.phone} className="flex items-center justify-between gap-1.5 rounded-lg bg-card px-2 py-1.5">
                <div className="min-w-0">
                  <p className="truncate text-[11px] font-semibold text-foreground">{p.name}</p>
                  <p className="font-mono text-[10px] text-muted-foreground tabular-nums">{p.phone} · {p.source}</p>
                </div>
                {p.verified
                  ? <ShieldCheck aria-hidden className="size-3.5 shrink-0 text-primary" />
                  : <Clock aria-hidden className="size-3.5 shrink-0 text-waiting" />}
              </li>
            ))}
          </ul>
        </m.article>

        {/* Module 5: WhatsApp status (explicit gateway vs delivery distinction) */}
        <m.article variants={staggerItem} className="rounded-xl border border-border bg-navy p-3 text-navy-foreground">
          <div className="mb-2 flex items-center justify-between gap-1">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
              <MessageSquareText aria-hidden className="size-3.5 text-[#7fd1ca]" />
              WhatsApp
            </span>
            <Wifi aria-hidden className="size-3 text-emerald-400" />
          </div>
          <div className="grid gap-1.5 text-[11px]">
            <div className="flex items-center justify-between rounded-md bg-white/8 px-2 py-1">
              <span className="text-navy-muted">Session</span>
              <span className="font-medium text-emerald-300">Connected</span>
            </div>
            <div className="flex items-center justify-between rounded-md bg-white/8 px-2 py-1">
              <span className="text-navy-muted">Reminder</span>
              <span className="inline-flex items-center gap-1 text-white"><CheckCheck aria-hidden className="size-3 text-[#7fd1ca]" />Read</span>
            </div>
            <div className="flex items-center justify-between rounded-md bg-white/8 px-2 py-1">
              <span className="text-navy-muted">Opt-out</span>
              <span className="inline-flex items-center gap-1 text-amber-200"><Check aria-hidden className="size-3" />Skipped</span>
            </div>
          </div>
        </m.article>

        {/* Module 6: Calendar sync preview */}
        <m.article variants={staggerItem} className="rounded-xl border border-border bg-background/70 p-3">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <CalendarSync aria-hidden className="size-3.5 text-primary" />
            Google sync
          </div>
          <div className="grid gap-1.5 text-[11px]">
            <div className="rounded-lg bg-card px-2 py-1.5">
              <p className="font-medium text-foreground">Two-way overlay</p>
              <p className="text-[10px] text-muted-foreground tabular-nums">Last sync · 2 min ago</p>
            </div>
            <div className="flex items-center gap-1.5 rounded-lg border border-destructive/25 bg-alert/70 px-2 py-1.5 text-alert-foreground">
              <TriangleAlert aria-hidden className="size-3 shrink-0" />
              <span className="truncate font-medium">1 overlap flagged</span>
            </div>
          </div>
        </m.article>
      </div>
    </m.div>
  )
}

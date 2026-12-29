import { ArrowRight, CalendarCheck2, CheckCircle2, MessageSquareText, Send, Stethoscope } from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import * as m from 'motion/react-m'
import { useState } from 'react'
import { TIMING } from '@/lib/motion'
import { cn } from '@/lib/utils'

interface CareStage {
  id: string
  step: string
  label: string
  title: string
  summary: string
  details: string[]
  icon: typeof MessageSquareText
  preview: {
    heading: string
    badge: string
    rows: { key: string; value: string; note?: string }[]
  }
}

const STAGES: CareStage[] = [
  {
    id: 'intake',
    step: '01',
    label: 'Patient Intake',
    title: 'Capture requests from the desk or WhatsApp with privacy built in',
    summary: 'Whether a patient walks in or messages your clinic number, DocDin records registration source, checks for duplicate phone numbers, and marks identity verification explicitly until staff confirm details.',
    details: [
      'Automatic WhatsApp self-service intake via provider adapter',
      'Encrypted phone storage with masked list display (••••4821)',
      'Unverified identity warnings for self-service profiles',
    ],
    icon: MessageSquareText,
    preview: {
      heading: 'Intake record · Demo',
      badge: 'Unverified until desk check',
      rows: [
        { key: 'Patient', value: 'Ananya Nair' },
        { key: 'Phone (masked)', value: '••••7312' },
        { key: 'Source', value: 'WhatsApp self-service' },
        { key: 'Notice consent', value: 'Tracked separately' },
      ],
    },
  },
  {
    id: 'scheduling',
    step: '02',
    label: 'Appointment Scheduling',
    title: 'Hold slots safely across branches, breaks, leave, and Google Calendar',
    summary: 'DocDin combines weekly doctor hours, single-day overrides, breaks, clinic holidays, and synced external busy blocks inside one deterministic availability engine—preventing double bookings.',
    details: [
      'Temporary slot holds and idempotent booking requests',
      'Approval queue ordered by soonest expiry deadline',
      'Zero-PII clinic calendar keeps patient identities private',
    ],
    icon: CalendarCheck2,
    preview: {
      heading: 'Slot check · Demo',
      badge: 'Pending approval',
      rows: [
        { key: 'Doctor', value: 'Dr. Asha Kulkarni' },
        { key: 'Branch', value: 'Kothrud Clinic' },
        { key: 'Window', value: 'Thu · 11:30 am – 11:45 am' },
        { key: 'Conflict check', value: 'No overlaps detected' },
      ],
    },
  },
  {
    id: 'consultation',
    step: '03',
    label: 'Doctor Consultation',
    title: 'Give every doctor a clear view of their own day—and nothing extra',
    summary: 'Doctors see only their permitted appointments and personal schedule across clinics they belong to. Receptionists manage desk flow without seeing private calendar event titles.',
    details: [
      'Role-scoped visibility for Clinic Admin, Doctor, and Receptionist',
      'Multi-clinic switcher for doctors practicing at multiple locations',
      'One-click complete, no-show, reschedule, or alternative slot suggestions',
    ],
    icon: Stethoscope,
    preview: {
      heading: 'Doctor workspace · Demo',
      badge: 'Confirmed',
      rows: [
        { key: 'Reference', value: 'DD-2026-0148' },
        { key: 'Appointment type', value: 'Follow-up · 15 min' },
        { key: 'External sync', value: 'Pushed to Google Calendar' },
        { key: 'Actions', value: 'Complete · Reschedule · Cancel' },
      ],
    },
  },
  {
    id: 'followup',
    step: '04',
    label: 'Follow-up',
    title: 'Deliver reminders and updates only when consent and channel rules allow',
    summary: 'Automation rules handle confirmations and reminders across WhatsApp, Email, and SMS while respecting quiet hours, STOP opt-outs, and published privacy notices before every outbound send.',
    details: [
      'Full delivery ledger showing Queued, Sent, Delivered, Read, or Skipped',
      'STOP opt-out enforcement and manual staff inbox handover',
      'Immutable status and patient record access audit trail',
    ],
    icon: Send,
    preview: {
      heading: 'Notification ledger · Demo',
      badge: 'Consent-gated',
      rows: [
        { key: 'Rule', value: 'Appointment confirmed' },
        { key: 'Quiet hours', value: '21:00 – 08:00' },
        { key: 'Consent gate', value: 'APPOINTMENT_MESSAGES checked' },
        { key: 'Provider state', value: 'Tracked separately from delivery' },
      ],
    },
  },
]

/** Interactive 4-node Care-Flow pipeline connected by restrained animated rails. */
export function CareFlowVisualization() {
  const [activeId, setActiveId] = useState(STAGES[0].id)
  const active = STAGES.find((s) => s.id === activeId) ?? STAGES[0]

  return (
    <div className="grid gap-8">
      {/* Connected node stepper */}
      <div
        role="tablist"
        aria-label="DocDin care workflow stages"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        {STAGES.map((stage, index) => {
          const Icon = stage.icon
          const selected = stage.id === active.id
          return (
            <div key={stage.id} className="relative flex items-center gap-3">
              <button
                type="button"
                role="tab"
                id={`careflow-tab-${stage.id}`}
                aria-selected={selected}
                aria-controls={`careflow-panel-${stage.id}`}
                onClick={() => setActiveId(stage.id)}
                className={cn(
                  'group relative flex w-full items-start gap-3 rounded-xl border p-4 text-left transition-[border-color,background-color] duration-150 outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                  selected
                    ? 'border-primary bg-card shadow-[var(--shadow-card)]'
                    : 'border-border bg-muted/45 hover:border-primary/35 hover:bg-card',
                )}
              >
                {selected && (
                  <m.span
                    layoutId="careflow-active-rail"
                    transition={TIMING.ui}
                    className="absolute inset-x-3 -top-px h-0.5 rounded-full bg-primary"
                  />
                )}
                <span className={cn(
                  'grid size-9 shrink-0 place-content-center rounded-lg transition-colors',
                  selected ? 'bg-navy text-white' : 'bg-ok/70 text-primary',
                )}>
                  <Icon aria-hidden className="size-4.5" strokeWidth={1.75} />
                </span>
                <span className="min-w-0">
                  <span className="block font-mono text-[11px] font-semibold text-muted-foreground tabular-nums">
                    Stage {stage.step}
                  </span>
                  <span className="mt-0.5 block font-heading text-sm font-bold text-foreground">
                    {stage.label}
                  </span>
                </span>
              </button>
              {index < STAGES.length - 1 && (
                <ArrowRight
                  aria-hidden
                  className="hidden size-4 shrink-0 text-muted-foreground/60 lg:block"
                />
              )}
            </div>
          )
        })}
      </div>

      {/* Stage detail view */}
      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-[var(--shadow-card)]">
        <AnimatePresence mode="wait">
          <m.div
            key={active.id}
            id={`careflow-panel-${active.id}`}
            role="tabpanel"
            aria-labelledby={`careflow-tab-${active.id}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={TIMING.panel}
            className="grid gap-8 p-6 sm:p-8 lg:grid-cols-[1.25fr_1fr] lg:items-center"
          >
            <div>
              <p className="font-mono text-xs font-semibold text-primary tabular-nums">
                Step {active.step} · {active.label}
              </p>
              <h3 className="mt-2 font-editorial text-2xl leading-snug font-medium text-foreground sm:text-[1.75rem]">
                {active.title}
              </h3>
              <p className="mt-3 max-w-prose text-sm leading-relaxed text-muted-foreground sm:text-base">
                {active.summary}
              </p>
              <ul className="mt-5 grid gap-2.5">
                {active.details.map((line) => (
                  <li key={line} className="flex items-start gap-2.5 text-sm text-foreground">
                    <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" strokeWidth={1.85} />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-xl border border-border bg-background p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                <span className="font-heading text-sm font-bold text-foreground">{active.preview.heading}</span>
                <span className="rounded-full bg-ok px-2.5 py-0.5 text-[11px] font-medium text-ok-foreground">
                  {active.preview.badge}
                </span>
              </div>
              <dl className="divide-y divide-border">
                {active.preview.rows.map((row) => (
                  <div key={row.key} className="flex items-baseline justify-between gap-4 py-2.5 text-sm">
                    <dt className="text-muted-foreground">{row.key}</dt>
                    <dd className="text-right font-medium text-foreground tabular-nums">{row.value}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-3 text-[11px] text-muted-foreground">
                Illustrative preview using fictional sample data.
              </p>
            </div>
          </m.div>
        </AnimatePresence>
      </div>
    </div>
  )
}

import {
  ArrowRight,
  Building2,
  CalendarCheck2,
  CalendarDays,
  CalendarSync,
  CheckCircle2,
  ChevronDown,
  Clock3,
  EyeOff,
  FileCheck2,
  GitBranch,
  KeyRound,
  Lock,
  Menu,
  MessageSquareText,
  Moon,
  ShieldCheck,
  Stethoscope,
  Sun,
  UserRound,
  Users,
  X,
} from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import * as m from 'motion/react-m'
import { useState } from 'react'
import { Link } from 'react-router'
import { CareFlowVisualization } from '@/components/landing/care-flow'
import { LivingBentoHero } from '@/components/landing/living-bento'
import { Wordmark } from '@/components/logo'
import { Button } from '@/components/ui/button'
import { BRAND, pageTitle } from '@/lib/brand'
import { TIMING } from '@/lib/motion'
import { useTheme } from '@/lib/theme'
import { cn } from '@/lib/utils'

const NAV_LINKS = [
  { href: '#capabilities', label: 'Platform' },
  { href: '#appointments', label: 'Scheduling' },
  { href: '#whatsapp', label: 'WhatsApp' },
  { href: '#privacy', label: 'Security' },
  { href: '#faq', label: 'FAQ' },
] as const

const TRUST_CAPABILITIES = [
  { icon: Building2, label: 'Multi-clinic management' },
  { icon: CalendarCheck2, label: 'Appointment scheduling' },
  { icon: Stethoscope, label: 'Doctor coordination' },
  { icon: UserRound, label: 'Patient management' },
  { icon: MessageSquareText, label: 'Communication workflows' },
] as const

const FAQS = [
  {
    q: 'How does DocDin handle multiple clinics and branches?',
    a: 'Every clinic runs in its own isolated tenant with Row-Level Security enforced at the database layer. Within a clinic, you can configure multiple branches, assign doctors and receptionists per branch, and switch clinics seamlessly from the top header.',
  },
  {
    q: 'Which roles are supported out of the box?',
    a: 'DocDin supports Clinic Admin, Doctor, and Receptionist roles—plus a separate Super Admin console for managing the platform clinic registry without accessing inside a clinic unless invited. Receptionists can also be granted individual schedule or approval permissions.',
  },
  {
    q: 'How does the WhatsApp booking and inbox integration work?',
    a: 'DocDin uses a provider-agnostic WhatsApp architecture. Today it ships with self-hosted OpenWA gateway integration featuring QR device pairing, HMAC-signed webhooks, automated booking state handling, STOP opt-out suppression, and a live staff inbox with manual handover. Official Meta Cloud API configuration stays ready for future activation without rewriting scheduling logic.',
  },
  {
    q: 'Does DocDin keep patient details off the main calendar?',
    a: 'Yes. The Day, Week, Month, and List calendar endpoints never return patient names or phone numbers—busy blocks and appointment slots remain zero-PII. Full patient phone numbers are encrypted at rest, masked in list views, and every full-record view or export is recorded in an immutable access log.',
  },
  {
    q: 'How does Google Calendar sync affect confirmed appointments?',
    a: 'Each doctor can connect their personal Google Calendar via OAuth. External busy events block future booking slots and flag overlaps against existing bookings for staff review. External events never cancel confirmed appointments automatically.',
  },
  {
    q: 'Are regulatory certifications or compliance claimed?',
    a: 'No. DocDin provides technical controls designed with India’s DPDP Act 2023 workflows in mind—including versioned privacy notices, append-only consent logs, retention policies, data export, and erasure requests—but legal review and compliance decisions remain the responsibility of each clinic operator.',
  },
] as const

export function LandingPage() {
  const { dark, toggleTheme } = useTheme()
  const [mobileMenu, setMobileMenu] = useState(false)
  const [openFaq, setOpenFaq] = useState<number | null>(0)

  return (
    <div className="min-h-svh bg-background text-foreground">
      <title>{pageTitle('Healthcare Appointments, Thoughtfully Connected')}</title>
      <a
        href="#landing-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:shadow-lg"
      >
        Skip to content
      </a>

      {/* 1. Sticky Editorial Navigation */}
      <header className="sticky top-0 z-40 border-b border-border/80 bg-background/92 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-5 lg:px-8">
          <Link to="/" className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            <Wordmark />
          </Link>

          <nav aria-label="Primary" className="hidden items-center gap-6 lg:flex">
            {NAV_LINKS.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleTheme}
              aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
              className="max-sm:hidden"
            >
              {dark ? <Sun className="size-4.5" /> : <Moon className="size-4.5" />}
            </Button>
            <Button asChild variant="outline" size="sm" className="max-lg:hidden">
              <Link to="/login">Sign in</Link>
            </Button>
            <Button asChild size="sm" variant="navy">
              <Link to="/login">
                Open workspace
                <ArrowRight aria-hidden className="size-3.5" />
              </Link>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              aria-label={mobileMenu ? 'Close menu' : 'Open menu'}
              aria-expanded={mobileMenu}
              onClick={() => setMobileMenu((v) => !v)}
            >
              {mobileMenu ? <X className="size-5" /> : <Menu className="size-5" />}
            </Button>
          </div>
        </div>

        <AnimatePresence>
          {mobileMenu && (
            <m.nav
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={TIMING.quick}
              aria-label="Mobile navigation"
              className="border-t border-border bg-card px-5 py-4 lg:hidden"
            >
              <div className="grid gap-1">
                {NAV_LINKS.map((item) => (
                  <a
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileMenu(false)}
                    className="rounded-lg px-3 py-2.5 text-sm font-medium text-foreground hover:bg-accent"
                  >
                    {item.label}
                  </a>
                ))}
                <div className="mt-2 flex items-center gap-2 border-t border-border pt-3">
                  <Button asChild variant="outline" className="flex-1">
                    <Link to="/login" onClick={() => setMobileMenu(false)}>Sign in</Link>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={toggleTheme}
                    aria-label={dark ? 'Light theme' : 'Dark theme'}
                  >
                    {dark ? <Sun className="size-4.5" /> : <Moon className="size-4.5" />}
                  </Button>
                </div>
              </div>
            </m.nav>
          )}
        </AnimatePresence>
      </header>

      <main id="landing-main">
        {/* 2. Hero — Living Bento Diagnostics */}
        <section className="clinical-grid-light relative overflow-hidden border-b border-border/70">
          <div className="mx-auto grid max-w-7xl gap-12 px-5 pt-14 pb-16 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.08fr)] lg:items-center lg:gap-14 lg:px-8 lg:pt-20 lg:pb-24">
            <div className="max-w-xl">
              <p className="inline-flex items-center gap-2 rounded-full border border-primary/20 bg-sage/80 px-3 py-1 text-xs font-medium text-ok-foreground">
                <span className="size-1.5 rounded-full bg-primary" aria-hidden />
                Multi-clinic scheduling &amp; care operations
              </p>

              <h1 className="mt-6 font-editorial text-[2.6rem] leading-[1.06] font-medium text-foreground sm:text-[3.4rem] lg:text-[3.75rem]">
                Healthcare appointments, thoughtfully connected.
              </h1>

              <p className="mt-5 max-w-lg text-base leading-relaxed text-muted-foreground sm:text-lg">
                One intelligent workspace for clinics, doctors and patients to manage appointments,
                communication and everyday care.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Button asChild size="lg" variant="default">
                  <Link to="/login">
                    Get started
                    <ArrowRight aria-hidden className="size-4" />
                  </Link>
                </Button>
                <Button asChild size="lg" variant="outline">
                  <a href="#capabilities">Explore platform</a>
                </Button>
              </div>

              <p className="mt-6 text-xs text-muted-foreground">
                Built for multi-branch clinics in India with <span className="font-medium text-foreground">en-IN</span> dates, clinic time zones, and role-based access control.
                <span className="block pt-1" lang="hi-Latn">{BRAND.tagline}</span>
              </p>
            </div>

            <div className="min-w-0">
              <LivingBentoHero />
            </div>
          </div>
        </section>

        {/* 3. Trust Strip — Real Platform Capabilities */}
        <section aria-label="Platform capabilities" className="border-b border-border bg-card">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-8 gap-y-4 px-5 py-5 lg:px-8">
            {TRUST_CAPABILITIES.map(({ icon: Icon, label }) => (
              <div key={label} className="inline-flex items-center gap-2.5 text-sm font-medium text-foreground/85">
                <Icon aria-hidden className="size-4 text-primary" strokeWidth={1.75} />
                <span>{label}</span>
              </div>
            ))}
          </div>
        </section>

        {/* 4. Interactive Care-Flow & Product Capability Overview */}
        <section id="capabilities" className="mx-auto max-w-7xl px-5 py-20 lg:px-8 lg:py-24">
          <div className="mb-10 max-w-2xl">
            <h2 className="font-editorial text-[2rem] leading-[1.15] font-medium text-foreground sm:text-[2.5rem]">
              From patient intake to follow-up, every handoff stays visible.
            </h2>
            <p className="mt-3 text-base text-muted-foreground">
              Select a stage to inspect how DocDin connects reception desks, doctors, scheduling rules, and consent-checked messaging.
            </p>
          </div>
          <CareFlowVisualization />
        </section>

        {/* 5. Appointment Management Showcase */}
        <section id="appointments" className="border-y border-border bg-sage/35">
          <div className="mx-auto grid max-w-7xl gap-12 px-5 py-20 lg:grid-cols-2 lg:items-center lg:px-8 lg:py-24">
            <div>
              <p className="text-xs font-semibold text-primary">Appointment management</p>
              <h2 className="mt-2 font-editorial text-[2rem] leading-[1.15] font-medium text-foreground sm:text-[2.35rem]">
                Structured bookings, SLA-aware approvals, zero silent conflicts.
              </h2>
              <p className="mt-4 max-w-prose text-base leading-relaxed text-muted-foreground">
                Every booking respects working hours, breaks, leave, holidays, and slot holds. Incoming requests surface in an approval queue ordered by expiry deadline—with one-click approve, alternative slot suggestion, or documented rejection.
              </p>
              <ul className="mt-6 grid gap-3 text-sm text-foreground">
                {[
                  'Day, Week, Month, and List views powered by a deterministic availability engine',
                  'Appointment lifecycle audit trail from hold to confirmation, reschedule, or outcome',
                  'Alternative slot suggestions and mandatory cancellation reason records',
                ].map((point) => (
                  <li key={point} className="flex items-start gap-2.5">
                    <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-2xl border border-border bg-card p-5 shadow-[var(--shadow-card)] sm:p-6">
              <div className="mb-4 flex items-center justify-between border-b border-border pb-3">
                <span className="font-heading text-sm font-bold text-foreground">Approval queue · Sample</span>
                <span className="rounded-full bg-pending px-2.5 py-0.5 text-[11px] font-semibold text-pending-foreground tabular-nums">
                  Expires in 11m
                </span>
              </div>
              <div className="grid gap-3">
                {[
                  { id: 'DD-2026-0142', who: 'Priya Menon', slot: 'Today · 4:30 pm', doc: 'Dr. Asha Kulkarni', state: 'Pending approval', tone: 'bg-pending text-pending-foreground' },
                  { id: 'DD-2026-0145', who: 'Siddharth Rao', slot: 'Tomorrow · 10:15 am', doc: 'Dr. Vikram Rao', state: 'Reschedule requested', tone: 'bg-ok text-ok-foreground' },
                  { id: 'DD-2026-0139', who: 'Kavita Verma', slot: 'Today · 6:00 pm', doc: 'Dr. Asha Kulkarni', state: 'Conflict flagged', tone: 'bg-alert text-alert-foreground' },
                ].map((row) => (
                  <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-background/60 p-3.5">
                    <div className="min-w-0">
                      <p className="font-mono text-[11px] text-muted-foreground tabular-nums">{row.id}</p>
                      <p className="font-heading text-sm font-bold text-foreground">{row.who}</p>
                      <p className="text-xs text-muted-foreground tabular-nums">{row.slot} · {row.doc}</p>
                    </div>
                    <span className={cn('rounded-full px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap', row.tone)}>
                      {row.state}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* 6 & 7. Doctor & Clinic Management + Patient Experience */}
        <section className="mx-auto max-w-7xl px-5 py-20 lg:px-8 lg:py-24">
          <div className="grid gap-8 lg:grid-cols-2">
            {/* 6. Doctor & Clinic Management */}
            <article className="flex flex-col justify-between rounded-2xl border border-border bg-card p-6 shadow-[var(--shadow-card)] sm:p-8">
              <div>
                <span className="inline-flex size-10 items-center justify-center rounded-xl bg-sage text-primary">
                  <GitBranch aria-hidden className="size-5" strokeWidth={1.75} />
                </span>
                <h2 className="mt-5 font-editorial text-[1.8rem] leading-tight font-medium text-foreground">
                  Doctor &amp; multi-branch coordination
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
                  Configure recurring weekly schedules, breaks, single-day overrides, doctor leave, and branch-specific holidays. Let doctors request changes while admins decide—or enable direct self-service per clinic.
                </p>
              </div>
              <div className="mt-7 grid gap-2.5 border-t border-border pt-5 sm:grid-cols-2">
                {[
                  { icon: Users, title: 'Branch-scoped staff', desc: 'Assign roles and approval rights per team member.' },
                  { icon: Clock3, title: 'Versioned schedules', desc: 'Future changes take effect cleanly by date.' },
                ].map(({ icon: Icon, title, desc }) => (
                  <div key={title} className="rounded-xl bg-muted/60 p-3.5">
                    <Icon aria-hidden className="size-4 text-primary" />
                    <p className="mt-2 font-heading text-sm font-bold text-foreground">{title}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{desc}</p>
                  </div>
                ))}
              </div>
            </article>

            {/* 7. Patient Experience */}
            <article className="flex flex-col justify-between rounded-2xl border border-border bg-card p-6 shadow-[var(--shadow-card)] sm:p-8">
              <div>
                <span className="inline-flex size-10 items-center justify-center rounded-xl bg-sage text-primary">
                  <UserRound aria-hidden className="size-5" strokeWidth={1.75} />
                </span>
                <h2 className="mt-5 font-editorial text-[1.8rem] leading-tight font-medium text-foreground">
                  Patient 360 built for calm front-desk privacy
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
                  Review appointment buckets, registration source, verification state, communication history, and append-only consent decisions from one Patient 360 view—while keeping phone numbers encrypted at rest and masked in lists.
                </p>
              </div>
              <div className="mt-7 grid gap-2.5 border-t border-border pt-5 sm:grid-cols-2">
                {[
                  { icon: EyeOff, title: 'Masked list views', desc: 'Only the last 4 digits appear in search tables.' },
                  { icon: FileCheck2, title: 'Duplicate merge & export', desc: 'Safely consolidate records and export on demand.' },
                ].map(({ icon: Icon, title, desc }) => (
                  <div key={title} className="rounded-xl bg-muted/60 p-3.5">
                    <Icon aria-hidden className="size-4 text-primary" />
                    <p className="mt-2 font-heading text-sm font-bold text-foreground">{title}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{desc}</p>
                  </div>
                ))}
              </div>
            </article>
          </div>
        </section>

        {/* 8. WhatsApp Workflow Showcase */}
        <section id="whatsapp" className="border-y border-border bg-navy text-navy-foreground">
          <div className="clinical-grid mx-auto grid max-w-7xl gap-12 px-5 py-20 lg:grid-cols-[1.05fr_1fr] lg:items-center lg:px-8 lg:py-24">
            <div>
              <p className="text-xs font-semibold text-[#7fd1ca]">WhatsApp workflow</p>
              <h2 className="mt-2 font-editorial text-[2rem] leading-[1.15] font-medium text-white sm:text-[2.4rem]">
                Structured booking conversations with manual staff handover.
              </h2>
              <p className="mt-4 max-w-prose text-base leading-relaxed text-navy-muted">
                Patients book over WhatsApp through DocDin&apos;s provider-agnostic gateway—currently supporting self-hosted OpenWA pairing with QR setup and HMAC-signed webhooks, while keeping Meta Cloud API configuration ready for future activation.
              </p>
              <ul className="mt-6 grid gap-3 text-sm text-navy-foreground/90">
                {[
                  'Provider session health is displayed separately from individual message delivery status',
                  'Pause automated replies anytime to take over a conversation from the shared inbox',
                  'STOP opt-out keywords suppress future messages automatically',
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2.5">
                    <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-[#7fd1ca]" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-2xl border border-white/12 bg-navy-surface p-5 shadow-[var(--shadow-float)]">
              <div className="mb-4 flex items-center justify-between gap-2 border-b border-white/10 pb-3">
                <div>
                  <p className="font-heading text-sm font-bold text-white">Staff inbox · Sample thread</p>
                  <p className="font-mono text-[11px] text-navy-muted tabular-nums">••••6028 · Booking: CONFIRMED</p>
                </div>
                <span className="rounded-full border border-emerald-400/30 bg-emerald-400/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-200">
                  Gateway connected
                </span>
              </div>
              <div className="grid gap-3 text-sm">
                <div className="max-w-[85%] rounded-xl border border-white/10 bg-white/8 px-3.5 py-2.5 text-white">
                  <p className="text-[11px] font-medium text-navy-muted">Patient · 10:12 am</p>
                  <p className="mt-0.5">Hello, I would like to book Dr. Asha Kulkarni for Friday morning.</p>
                </div>
                <div className="ml-auto max-w-[85%] rounded-xl border border-[#7fd1ca]/25 bg-[#156e80]/45 px-3.5 py-2.5 text-white">
                  <p className="text-[11px] font-medium text-[#b9e8e3]">DocDin Bot · Read</p>
                  <p className="mt-0.5">Available Friday slots: 10:00 am, 10:30 am, or 11:15 am. Reply with a slot number to hold it.</p>
                </div>
                <div className="rounded-lg border border-amber-300/25 bg-amber-400/10 px-3 py-2 text-xs text-amber-100">
                  Manual handover pauses bot replies until staff resume automation.
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 9. Calendar Integration Showcase */}
        <section className="mx-auto max-w-7xl px-5 py-20 lg:px-8 lg:py-24">
          <div className="grid gap-10 lg:grid-cols-[1fr_1.15fr] lg:items-center">
            <div className="rounded-2xl border border-border bg-card p-6 shadow-[var(--shadow-card)]">
              <div className="mb-4 flex items-center justify-between gap-2 border-b border-border pb-3">
                <span className="inline-flex items-center gap-2 font-heading text-sm font-bold text-foreground">
                  <CalendarSync aria-hidden className="size-4 text-primary" />
                  Doctor calendar sync health
                </span>
                <span className="text-xs text-muted-foreground">OAuth · encrypted</span>
              </div>
              <div className="divide-y divide-border text-sm">
                {[
                  { doctor: 'Dr. Asha Kulkarni', state: 'Connected', note: 'External busy blocks applied', tone: 'bg-ok text-ok-foreground' },
                  { doctor: 'Dr. Vikram Rao', state: 'Sync stale', note: 'Fallback policy shown on slots', tone: 'bg-pending text-pending-foreground' },
                  { doctor: 'Dr. Meena Iyer', state: 'Not connected', note: 'Using DocDin schedule only', tone: 'bg-secondary text-secondary-foreground' },
                ].map((row) => (
                  <div key={row.doctor} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div>
                      <p className="font-semibold text-foreground">{row.doctor}</p>
                      <p className="text-xs text-muted-foreground">{row.note}</p>
                    </div>
                    <span className={cn('rounded-full px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap', row.tone)}>
                      {row.state}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <p className="text-xs font-semibold text-primary">Calendar integration</p>
              <h2 className="mt-2 font-editorial text-[2rem] leading-[1.15] font-medium text-foreground sm:text-[2.35rem]">
                Two-way Google Calendar sync that respects doctor privacy.
              </h2>
              <p className="mt-4 max-w-prose text-base leading-relaxed text-muted-foreground">
                Doctors link their personal Google Calendar via OAuth so external commitments block new clinic slots automatically. Clinic admins monitor connection health, failed sync jobs, and schedule conflicts without seeing private event contents.
              </p>
              <div className="mt-6 flex flex-wrap gap-3 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5">
                  <CalendarDays aria-hidden className="size-3.5 text-primary" />Configurable privacy mode
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5">
                  <Lock aria-hidden className="size-3.5 text-primary" />Encrypted refresh tokens
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* 10. Security & Privacy Approach */}
        <section id="privacy" className="border-y border-border bg-card">
          <div className="mx-auto max-w-7xl px-5 py-20 lg:px-8 lg:py-24">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold text-primary">Security &amp; privacy architecture</p>
              <h2 className="mt-2 font-editorial text-[2rem] leading-[1.15] font-medium text-foreground sm:text-[2.4rem]">
                Engineered for careful tenant isolation and data minimization.
              </h2>
              <p className="mt-3 text-base text-muted-foreground">
                We describe what is built in code—without claiming third-party certifications or legal compliance status that have not been formally audited.
              </p>
            </div>

            <div className="mt-10 grid gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
              {[
                {
                  icon: ShieldCheck,
                  title: 'Row-Level Security',
                  desc: 'Every clinic query runs inside a tenant-scoped database transaction with PostgreSQL RLS policies.',
                },
                {
                  icon: Lock,
                  title: 'Envelope encryption',
                  desc: 'Patient phone numbers and provider tokens are encrypted per tenant and never returned to list views.',
                },
                {
                  icon: KeyRound,
                  title: 'Session & MFA controls',
                  desc: 'In-memory access tokens, HttpOnly SameSite=Strict refresh cookies, and TOTP two-step sign-in.',
                },
                {
                  icon: FileCheck2,
                  title: 'DPDP-mindful workflows',
                  desc: 'Versioned privacy notices, append-only consent logs, retention rules, exports, and erasure requests.',
                },
              ].map(({ icon: Icon, title, desc }) => (
                <div key={title} className="bg-background p-6">
                  <Icon aria-hidden className="size-5 text-primary" strokeWidth={1.75} />
                  <h3 className="mt-4 font-heading text-base font-bold text-foreground">{title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 11. Workflow Explanation */}
        <section className="mx-auto max-w-7xl px-5 py-20 lg:px-8 lg:py-24">
          <div className="mb-10 max-w-2xl">
            <p className="text-xs font-semibold text-primary">How it works</p>
            <h2 className="mt-2 font-editorial text-[2rem] leading-[1.15] font-medium text-foreground sm:text-[2.35rem]">
              Three clear steps to bring a clinic onto DocDin.
            </h2>
          </div>
          <ol className="grid gap-6 md:grid-cols-3">
            {[
              {
                num: '01',
                title: 'Configure clinic & branches',
                desc: 'Set time zone, clinic profile, branches, holidays, and invite admins, doctors, and reception staff with tailored permissions.',
              },
              {
                num: '02',
                title: 'Publish schedules & rules',
                desc: 'Define weekly hours, breaks, appointment types, approval expiry windows, reschedule rules, and optional Google Calendar links.',
              },
              {
                num: '03',
                title: 'Run daily desk & messaging',
                desc: 'Book and approve appointments from the zero-PII calendar, track patients in Patient 360, and pair WhatsApp when ready.',
              },
            ].map((step) => (
              <li key={step.num} className="border-t-2 border-primary/35 pt-5">
                <span className="font-mono text-xs font-semibold text-primary tabular-nums">{step.num}</span>
                <h3 className="mt-2 font-heading text-lg font-bold text-foreground">{step.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{step.desc}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* 12. FAQ */}
        <section id="faq" className="border-t border-border bg-sage/25">
          <div className="mx-auto max-w-4xl px-5 py-20 lg:px-8 lg:py-24">
            <h2 className="text-center font-editorial text-[2rem] leading-[1.15] font-medium text-foreground sm:text-[2.4rem]">
              Frequently asked questions
            </h2>
            <div className="mt-10 divide-y divide-border rounded-2xl border border-border bg-card shadow-[var(--shadow-card)]">
              {FAQS.map((item, idx) => {
                const open = openFaq === idx
                return (
                  <div key={item.q}>
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-controls={`faq-answer-${idx}`}
                      onClick={() => setOpenFaq(open ? null : idx)}
                      className="flex w-full items-center justify-between gap-4 px-6 py-4.5 text-left font-heading text-[0.9375rem] font-semibold text-foreground transition-colors outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
                    >
                      <span>{item.q}</span>
                      <ChevronDown
                        aria-hidden
                        className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-200', open && 'rotate-180')}
                      />
                    </button>
                    <AnimatePresence initial={false}>
                      {open && (
                        <m.div
                          id={`faq-answer-${idx}`}
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: 'auto' }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={TIMING.ui}
                          className="overflow-hidden"
                        >
                          <p className="px-6 pb-5 text-sm leading-relaxed text-muted-foreground">{item.a}</p>
                        </m.div>
                      )}
                    </AnimatePresence>
                  </div>
                )
              })}
            </div>
          </div>
        </section>

        {/* 13. Final CTA */}
        <section className="mx-auto max-w-7xl px-5 py-20 lg:px-8 lg:py-24">
          <div className="clinical-grid overflow-hidden rounded-3xl border border-navy/15 bg-navy px-6 py-14 text-center text-navy-foreground shadow-[var(--shadow-float)] sm:px-12 sm:py-16">
            <h2 className="mx-auto max-w-2xl font-editorial text-[2.15rem] leading-[1.1] font-medium text-white sm:text-[2.85rem]">
              Bring calm precision to every clinic day.
            </h2>
            <p className="mx-auto mt-4 max-w-xl text-base text-navy-muted">
              Sign in with your clinic account to manage doctors, appointments, Patient 360 records, and WhatsApp communication from one workspace.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Button asChild size="lg" className="bg-white text-navy hover:bg-sage">
                <Link to="/login">
                  Sign in to workspace
                  <ArrowRight aria-hidden className="size-4" />
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline" className="border-white/25 bg-transparent text-white hover:bg-white/10 hover:text-white">
                <Link to="/forgot-password">Reset password</Link>
              </Button>
            </div>
          </div>
        </section>
      </main>

      {/* 14. Professional Footer */}
      <footer className="border-t border-border bg-card">
        <div className="mx-auto max-w-7xl px-5 py-12 lg:px-8">
          <div className="grid gap-10 md:grid-cols-[1.5fr_1fr_1fr]">
            <div>
              <Wordmark />
              <p className="mt-3 max-w-sm text-sm leading-relaxed text-muted-foreground">
                Multi-clinic healthcare appointment management built for reception desks, doctors, and clinic administrators.
              </p>
              <p className="mt-2 text-xs text-muted-foreground" lang="hi-Latn">{BRAND.tagline}</p>
            </div>
            <div>
              <h3 className="font-heading text-sm font-bold text-foreground">Platform</h3>
              <ul className="mt-3 grid gap-2 text-sm text-muted-foreground">
                <li><a href="#capabilities" className="hover:text-foreground">Care workflow</a></li>
                <li><a href="#appointments" className="hover:text-foreground">Appointments</a></li>
                <li><a href="#whatsapp" className="hover:text-foreground">WhatsApp inbox</a></li>
                <li><a href="#privacy" className="hover:text-foreground">Security &amp; privacy</a></li>
              </ul>
            </div>
            <div>
              <h3 className="font-heading text-sm font-bold text-foreground">Access</h3>
              <ul className="mt-3 grid gap-2 text-sm text-muted-foreground">
                <li><Link to="/login" className="hover:text-foreground">Sign in</Link></li>
                <li><Link to="/forgot-password" className="hover:text-foreground">Forgot password</Link></li>
                <li><a href="#faq" className="hover:text-foreground">FAQ</a></li>
              </ul>
            </div>
          </div>
          <div className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-6 text-xs text-muted-foreground">
            <span>{BRAND.name} · Multi-clinic appointment workspace</span>
            <span>Interactive previews on this page use fictional sample data only.</span>
          </div>
        </div>
      </footer>
    </div>
  )
}

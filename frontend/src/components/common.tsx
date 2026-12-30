import type { UseQueryResult } from '@tanstack/react-query'
import {
  Building2, CalendarClock, CalendarDays, CalendarOff, Check, CircleAlert, CircleCheck, CircleSlash, Clock3, Copy,
  GitBranch, History, KeyRound, MapPin, PartyPopper, Plane, Plus, Search, ShieldCheck, Stethoscope, TriangleAlert,
  UserRound, Users, type LucideIcon,
} from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import * as m from 'motion/react-m'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { type Art } from '@/components/illustration'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { pageTitle } from '@/lib/brand'
import { describeAudit, formatClock, formatDate, formatDateTime, STATUS_LABELS } from '@/lib/format'
import { AnimatedNumber } from '@/components/motion-primitives'
import { listItem, staggerItemProps, staggerProps } from '@/lib/motion'
import type { AuditEntry, ClinicStatus, OneTimeLink, Page, StaffStatus } from '@/lib/types'
import { cn } from '@/lib/utils'

const ART_ICONS: Record<Art, LucideIcon> = {
  reception: Building2,
  clinicNetwork: Building2,
  dashboardClinic: CalendarDays,
  allClear: CircleCheck,
  dayOff: CalendarOff,
  noClinics: Building2,
  noPatients: UserRound,
  notFound: CircleAlert,
  branch: GitBranch,
  calendar: CalendarDays,
  clinic: Building2,
  doctor: Stethoscope,
  patient: UserRound,
  staff: Users,
}

export function AddButton({
  label,
  onClick,
  to,
  variant = 'default',
  size = 'icon',
  disabled,
  className,
}: {
  label: string
  onClick?: () => void
  to?: string
  variant?: 'default' | 'outline' | 'secondary' | 'ghost'
  size?: 'icon' | 'icon-sm' | 'icon-lg'
  disabled?: boolean
  className?: string
}) {
  const trigger = to ? (
    <Button asChild variant={variant} size={size} className={className}>
      <Link to={to} aria-label={label}>
        <Plus aria-hidden className="size-4.5" />
      </Link>
    </Button>
  ) : (
    <Button type="button" variant={variant} size={size} disabled={disabled} aria-label={label} onClick={onClick} className={className}>
      <Plus aria-hidden className="size-4.5" />
    </Button>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function PageHeader({ title, note, art, eyebrow, children }: {
  title: string
  note?: ReactNode
  art?: Art
  eyebrow?: string
  children?: ReactNode
}) {
  const Icon = art ? ART_ICONS[art] : null
  return (
    <div className="mb-7 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <title>{pageTitle(title)}</title>
      <div className="flex min-w-0 items-start gap-3.5">
        {Icon && (
          <span
            aria-hidden
            className="mt-0.5 grid size-11 shrink-0 place-content-center rounded-xl border border-primary/15 bg-ok/75 text-primary max-sm:hidden"
          >
            <Icon className="size-5" strokeWidth={1.75} />
          </span>
        )}
        <div className="min-w-0">
          {eyebrow && <p className="mb-1 text-xs font-medium text-primary">{eyebrow}</p>}
          <h1 className="font-editorial text-[1.95rem] leading-[1.15] font-semibold text-foreground break-words sm:text-[2.15rem]">
            {title}
          </h1>
          {note && <div className="mt-1 text-sm text-muted-foreground sm:text-[0.9375rem]">{note}</div>}
        </div>
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}

/** Editorial Deep Clinical Navy hero banner for Clinic Today & Platform Home. */
export function Welcome({ title, note, art: _art, figures, aside, children }: {
  title: string
  note: ReactNode
  art?: Art
  figures?: ReactNode
  aside?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="mb-8 overflow-hidden rounded-2xl border border-navy/15 bg-navy text-navy-foreground shadow-[var(--shadow-card)] dark:border-border">
      <title>{pageTitle(title)}</title>
      <div className="clinical-grid relative px-5 pt-6 pb-6 sm:px-8 sm:pt-8 sm:pb-7">
        <div className="pointer-events-none absolute -top-20 -right-16 size-64 rounded-full bg-teal/20" aria-hidden />
        <div className="relative flex flex-wrap items-end justify-between gap-6">
          <div className="min-w-0 grow basis-72">
            <h1 className="font-editorial text-[2.25rem] leading-[1.08] font-medium text-white sm:text-[2.75rem]">
              {title}
            </h1>
            <p className="mt-1.5 text-sm text-navy-muted sm:text-base">{note}</p>
            {children && <div className="mt-5 flex flex-wrap items-center gap-2">{children}</div>}
          </div>
          {aside && <div className="w-full shrink-0 md:w-auto">{aside}</div>}
        </div>
      </div>
      {figures && (
        <div className="border-t border-border bg-card text-card-foreground">
          {figures}
        </div>
      )}
    </div>
  )
}

export interface Figure { label: string; value: number; note?: string; to?: string }
/** Tabular KPI summary row with hairline dividers — never loose boxes. */
export function Figures({ items }: { items: Figure[] }) {
  return (
    <m.dl {...staggerProps} className="grid grid-cols-2 gap-px bg-border sm:flex sm:flex-wrap">
      {items.map(({ label, value, note, to }) => (
        <m.div
          key={label}
          {...staggerItemProps}
          className="relative flex grow basis-36 flex-col-reverse justify-end bg-card px-5 py-4 transition-colors sm:px-6 has-[a:hover]:bg-accent/60 max-sm:last:odd:col-span-2"
        >
          <dt className="mt-1 text-xs font-medium text-muted-foreground sm:text-[0.8125rem]">
            {to ? (
              <Link
                to={to}
                className="underline-offset-4 outline-none after:absolute after:inset-0 hover:text-primary hover:underline focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
              >
                {label}
              </Link>
            ) : label}
            {note && <span className="mt-0.5 block text-xs font-normal text-muted-foreground/85">{note}</span>}
          </dt>
          <dd className="font-heading text-[1.75rem] leading-none font-bold tracking-tight text-foreground tabular-nums sm:text-[1.9rem]">
            <AnimatedNumber value={value} />
          </dd>
        </m.div>
      ))}
    </m.dl>
  )
}

/** Open editorial section separated by a quiet hairline rule instead of another card border. */
export function Section({ title, action, className, children }: {
  title: string
  action?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={className}>
      <div className="mb-1 flex min-h-10 flex-wrap items-center justify-between gap-2 border-b border-foreground/15 pb-2">
        <h2 className="font-heading text-base font-bold tracking-tight text-foreground sm:text-[1.0625rem]">{title}</h2>
        {action && <div className="flex flex-wrap items-center gap-2 text-sm">{action}</div>}
      </div>
      {children}
    </section>
  )
}

/** Bounded surface container for dense tables, forms, timelines, and drawers. */
export function Panel({ title, description, action, className, children }: {
  title?: string
  description?: string
  action?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={cn('min-w-0 rounded-xl border border-border bg-card shadow-[var(--shadow-card)]', className)}>
      {title && (
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
          <div className="min-w-0">
            <h2 className="font-heading text-base font-bold tracking-tight text-card-foreground">{title}</h2>
            {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
          </div>
          {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
        </div>
      )}
      {children}
    </section>
  )
}

export function ErrorState({ title = 'Could not load this data', message, onRetry }: {
  title?: string
  message: string
  onRetry?: () => void
}) {
  return (
    <div role="alert" className="grid justify-items-start gap-3 p-6">
      <div className="flex items-start gap-3">
        <span aria-hidden className="grid size-9 shrink-0 place-content-center rounded-lg bg-alert text-alert-foreground">
          <TriangleAlert className="size-4.5" strokeWidth={1.75} />
        </span>
        <div>
          <p className="font-heading text-sm font-semibold text-foreground">{title}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">{message}</p>
        </div>
      </div>
      {onRetry && <Button variant="outline" size="sm" onClick={onRetry}>Try again</Button>}
    </div>
  )
}

/** Loading, failure and data wrapper for React Query results. */
export function Loaded<T>({ query, skeleton, children }: {
  query: UseQueryResult<T>
  skeleton?: ReactNode
  children: (data: T) => ReactNode
}) {
  if (query.data !== undefined) return children(query.data)
  if (query.isError) {
    return <ErrorState message={query.error.message} onRetry={() => query.refetch()} />
  }
  return skeleton ?? (
    <div className="grid gap-3 p-5" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-5 w-2/3" />
      <Skeleton className="h-5 w-1/2" />
      <Skeleton className="h-5 w-3/5" />
    </div>
  )
}

/** Calm, icon-led empty state inviting the next meaningful action. */
export function EmptyState({ art, title, children, action }: {
  art: Art
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  const Icon = ART_ICONS[art]
  return (
    <div className="grid justify-items-center gap-1.5 px-6 py-12 text-center">
      <span
        aria-hidden
        className="mb-2 grid size-14 place-content-center rounded-2xl border border-primary/15 bg-sage/75 text-primary"
      >
        <Icon className="size-6.5" strokeWidth={1.6} />
      </span>
      <p className="font-heading text-base font-bold text-foreground">{title}</p>
      {children && <p className="max-w-md text-sm text-muted-foreground">{children}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}

export const Empty = ({ children }: { children: ReactNode }) => (
  <div className="px-6 py-10 text-center text-sm text-muted-foreground">{children}</div>
)

export const Chip = ({ tone, children }: { tone: string; children: ReactNode }) => (
  <span className={cn('inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap', tone)}>
    {children}
  </span>
)

/** Status conveyed by both icon shape and color token for WCAG accessibility. */
const STATUS_TONES = {
  good: { chip: 'bg-ok text-ok-foreground border border-primary/15', icon: CircleCheck },
  waiting: { chip: 'bg-pending text-pending-foreground border border-waiting/20', icon: Clock3 },
  off: { chip: 'bg-secondary text-secondary-foreground border border-border', icon: CircleSlash },
  alert: { chip: 'bg-alert text-alert-foreground border border-destructive/20', icon: TriangleAlert },
}
export function StatusBadge({ tone, children }: { tone: keyof typeof STATUS_TONES; children: ReactNode }) {
  const { chip, icon: Icon } = STATUS_TONES[tone]
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-1.5 text-xs font-medium whitespace-nowrap', chip)}>
      <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={2} />
      {children}
    </span>
  )
}

const VALUE_TONES = { ACTIVE: 'good', INVITED: 'waiting', DISABLED: 'off', SUSPENDED: 'off' } as const
export const Status = ({ value }: { value: StaffStatus | ClinicStatus }) => (
  <StatusBadge tone={VALUE_TONES[value]}>{value === 'SUSPENDED' ? 'Paused' : STATUS_LABELS[value]}</StatusBadge>
)

/** Compact tabular metric row inside a `<dl>`. */
export function StatCard({ label, value, note }: { label: string; value: number; note?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-5 py-3">
      <dt className="text-sm">
        {label}
        {note && <span className="block text-xs text-muted-foreground">{note}</span>}
      </dt>
      <dd className="font-heading text-xl font-bold tabular-nums">{value.toLocaleString('en-IN')}</dd>
    </div>
  )
}

/** Chart wrapper with primary accessible headline value. */
export function ChartCard({ title, figure, summary, action, children, className }: {
  title: string
  figure: string
  summary: string
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn('rounded-xl border border-border bg-card p-5 shadow-[var(--shadow-card)]', className)}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="font-heading text-base font-bold text-foreground">{title}</h2>
        {action}
      </div>
      <p className="mt-1.5 flex flex-wrap items-baseline gap-x-2">
        <span className="font-heading text-3xl font-bold tracking-tight text-foreground tabular-nums">{figure}</span>
        <span className="text-sm text-muted-foreground">{summary}</span>
      </p>
      <div className="mt-4">{children}</div>
    </section>
  )
}

export function Pager({ data, onPage }: { data: Page<unknown>; onPage: (page: number) => void }) {
  const pages = Math.ceil(data.total / data.pageSize)
  if (pages <= 1) return null
  const start = (data.page - 1) * data.pageSize + 1
  const end = Math.min(data.total, data.page * data.pageSize)
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3">
      <span className="text-xs text-muted-foreground tabular-nums">
        Showing {start.toLocaleString('en-IN')}–{end.toLocaleString('en-IN')} of {data.total.toLocaleString('en-IN')}
      </span>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>Previous</Button>
        <span className="text-xs font-medium text-muted-foreground tabular-nums">Page {data.page} of {pages}</span>
        <Button variant="outline" size="sm" disabled={data.page >= pages} onClick={() => onPage(data.page + 1)}>Next</Button>
      </div>
    </nav>
  )
}

/** Debounced search box with leading search icon. */
export function SearchBox({ label, value, onSearch, className }: {
  label: string
  value?: string
  onSearch: (text: string) => void
  className?: string
}) {
  const [text, setText] = useState(value ?? '')
  const prevValueRef = useRef(value)
  const lastReportedRef = useRef((value ?? '').trim())
  const dirtyRef = useRef(false)

  useEffect(() => {
    if (value === prevValueRef.current) return
    prevValueRef.current = value
    const next = value ?? ''
    if (next.trim() === lastReportedRef.current) return
    setText(next)
    lastReportedRef.current = next.trim()
    dirtyRef.current = false
  }, [value])

  useEffect(() => {
    if (!dirtyRef.current) return
    const trimmed = text.trim()
    if (trimmed === lastReportedRef.current) return
    const timer = setTimeout(() => {
      lastReportedRef.current = trimmed
      dirtyRef.current = false
      onSearch(trimmed)
    }, 300)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text])

  return (
    <div className={cn('relative sm:w-72', className)}>
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        aria-label={label}
        placeholder={label}
        maxLength={100}
        value={text}
        onChange={(e) => {
          dirtyRef.current = true
          setText(e.target.value)
        }}
        className="h-10 bg-card pl-9"
      />
    </div>
  )
}

export function Filter({ label, all, options, value, onChange }: {
  label: string; all: string; options: Record<string, string>; value: string; onChange: (value: string) => void
}) {
  return (
    <Select value={value || 'ALL'} onValueChange={(v) => onChange(v === 'ALL' ? '' : v)}>
      <SelectTrigger aria-label={label} className="h-10 min-w-36 bg-card"><SelectValue /></SelectTrigger>
      <SelectContent position="popper">
        <SelectItem value="ALL">{all}</SelectItem>
        {Object.entries(options).map(([v, text]) => <SelectItem key={v} value={v}>{text}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

/** Confirmation trigger dialog for irreversible or high-impact actions. */
export function ConfirmButton({ label, title, description, confirm, done, destructive, action }: {
  label: string; title: string; description: string; confirm: string; done: string; destructive?: boolean; action: () => Promise<unknown>
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild><Button variant="outline">{label}</Button></AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant={destructive ? 'destructive' : 'default'}
            onClick={() => { action().then(() => toast.success(done), (e: Error) => toast.error(e.message)) }}
          >
            {confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export interface IssuedLink {
  kind: 'invitation' | 'reset'
  person: string
  link: OneTimeLink
}

/** One-time hashed link reveal modal (clipboard + manual fallback). */
export function LinkDialog({ issued, onClose }: { issued: IssuedLink | null; onClose: () => void }) {
  const id = useId()
  const [copied, setCopied] = useState(false)
  const close = () => { setCopied(false); onClose() }

  async function copy() {
    try {
      await navigator.clipboard.writeText(issued!.link.url!)
      setCopied(true)
    } catch {
      const input = document.getElementById(id) as HTMLInputElement
      input.select()
      toast.info('Press Ctrl+C or Cmd+C to copy the selected link.')
    }
  }

  return (
    <Dialog open={issued !== null} onOpenChange={(open) => { if (!open) close() }}>
      {issued && (
        <DialogContent onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{issued.kind === 'invitation' ? `Invitation for ${issued.person}` : `Password reset for ${issued.person}`}</DialogTitle>
            <DialogDescription>
              {issued.link.url ? <>
                Send this link to {issued.person} yourself, privately. Anyone who has it can use it. It works once, until{' '}
                {formatDateTime(issued.link.expiresAt)}, and is not shown again.
              </> : issued.link.emailedTo ? <>
                We sent a link to {issued.link.emailedTo}. It works once, until {formatDateTime(issued.link.expiresAt)}.
              </> : <>
                The email could not be sent. Check the address, then {issued.kind === 'invitation' ? 'make a new invitation link' : 'try the reset again'} in a few minutes.
              </>}
            </DialogDescription>
          </DialogHeader>
          {issued.link.url && <>
            <Label htmlFor={id} className="sr-only">One-time link</Label>
            <Input id={id} readOnly value={issued.link.url} onFocus={(e) => e.target.select()} />
          </>}
          <DialogFooter>
            <Button variant="outline" onClick={close}>Done</Button>
            {issued.link.url && <Button onClick={copy}>{copied ? <Check /> : <Copy />}{copied ? 'Copied' : 'Copy link'}</Button>}
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}

const AUDIT_ICONS: Record<string, LucideIcon> = {
  clinic: Building2, branch: MapPin, staff: Users, auth: KeyRound, privacy: ShieldCheck, patient: ShieldCheck, doctor: Stethoscope,
  schedule: CalendarClock, scheduling: CalendarClock, leave: Plane, holiday: PartyPopper,
}

/** Audit feed styled as a connected vertical activity timeline (inspired by Patient Portal Dashboard). */
export function AuditList({ entries, timeZone, showClinic }: { entries: AuditEntry[]; timeZone?: string; showClinic?: boolean }) {
  if (entries.length === 0) return <Empty>Nothing recorded yet.</Empty>
  const dayOf = (e: AuditEntry) => formatDate(e.createdAt, timeZone)
  const today = formatDate(new Date().toISOString(), timeZone)
  const yesterday = formatDate(new Date(Date.now() - 86_400_000).toISOString(), timeZone)
  const days = [...new Set(entries.map(dayOf))]
  return days.map((day) => (
    <section key={day} className="border-b border-border last:border-b-0">
      <h3 className="px-5 pt-4 pb-1 text-xs font-semibold text-muted-foreground">
        {day === today ? 'Today' : day === yesterday ? 'Yesterday' : day}
      </h3>
      <ul className="relative px-5 pb-3">
        <span aria-hidden className="absolute top-2 bottom-4 left-[2.05rem] w-px bg-border" />
        <AnimatePresence initial={false}>
          {entries.filter((e) => dayOf(e) === day).map((e) => {
            const Icon = AUDIT_ICONS[e.action.split('.')[0]] ?? History
            return (
              <m.li key={e.id} {...listItem} className="group relative flex items-start gap-3 py-2 text-sm">
                <span
                  aria-hidden
                  className="relative z-10 mt-0.5 grid size-7 shrink-0 place-content-center rounded-full border border-border bg-card text-primary ring-4 ring-card transition-transform duration-150 group-hover:scale-105 group-hover:border-primary/40"
                >
                  <Icon className="size-3.5" strokeWidth={1.8} />
                </span>
                <div className="min-w-0 flex-1 rounded-lg px-2.5 py-1 transition-colors group-hover:bg-accent/45">
                  <span className="break-words leading-relaxed">
                    <span className="font-semibold text-foreground">{e.actorName ?? 'System'}</span>{' '}
                    <span className="text-muted-foreground">
                      {showClinic && e.clinic && e.action.startsWith('clinic.') ? describeAudit(e).replace('the clinic', e.clinic.name) : describeAudit(e)}
                      {showClinic && e.clinic && !e.action.startsWith('clinic.') && ` at ${e.clinic.name}`}
                    </span>
                  </span>
                </div>
                <time dateTime={e.createdAt} className="shrink-0 pt-1.5 text-xs text-muted-foreground tabular-nums">
                  {formatClock(e.createdAt, timeZone)}
                </time>
              </m.li>
            )
          })}
        </AnimatePresence>
      </ul>
    </section>
  ))
}

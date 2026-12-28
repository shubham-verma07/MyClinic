import type { UseQueryResult } from '@tanstack/react-query'
import {
  Building2, CalendarClock, Check, CircleCheck, CircleSlash, Clock3, Copy, History, KeyRound, MapPin, PartyPopper, Plane, ShieldCheck, Stethoscope, TriangleAlert, Users,
  type LucideIcon,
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
import { Illustration, type Art } from '@/components/illustration'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { pageTitle } from '@/lib/brand'
import { describeAudit, formatClock, formatDate, formatDateTime, STATUS_LABELS } from '@/lib/format'
import { listItem } from '@/lib/motion'
import type { AuditEntry, ClinicStatus, OneTimeLink, Page, StaffStatus } from '@/lib/types'
import { cn } from '@/lib/utils'

export function PageHeader({ title, note, art, children }: { title: string; note?: ReactNode; art?: Art; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
      <title>{pageTitle(title)}</title>
      <div className="flex min-w-0 items-center gap-4">
        {art && <Illustration art={art} className="-ml-2 w-14 max-sm:hidden dark:ml-0" />}
        <div className="min-w-0">
          <h1 className="text-[1.75rem] leading-tight font-bold break-words">{title}</h1>
          {note && <div className="text-muted-foreground">{note}</div>}
        </div>
      </div>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </div>
  )
}

/** The top of a home page: where one is, what stands today, and a drawing that belongs to the place. */
export function Welcome({ title, note, art, figures, children }: { title: string; note: ReactNode; art: Art; figures?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-10 overflow-hidden rounded-2xl bg-scene">
      <title>{pageTitle(title)}</title>
      <div className="flex items-end justify-between gap-6 px-5 pt-6 sm:px-8 sm:pt-8">
        <div className="min-w-0 grow pb-6">
          <h1 className="text-3xl leading-tight font-extrabold sm:text-4xl">{title}</h1>
          <p className="mt-1 text-lg">{note}</p>
          {children && <div className="mt-5 flex flex-wrap gap-2">{children}</div>}
        </div>
        <Illustration art={art} className="-my-4 w-56 self-center max-md:hidden lg:w-64 dark:my-0 dark:mb-6 dark:w-44" />
      </div>
      {figures}
    </div>
  )
}

export interface Figure { label: string; value: number; note?: string; to?: string }
/** Counts side by side with lines between them, not as loose boxes. */
export function Figures({ items }: { items: Figure[] }) {
  return (
    <dl className="grid grid-cols-2 gap-px border-t border-primary/15 bg-primary/15 sm:flex sm:flex-wrap">
      {items.map(({ label, value, note, to }) => (
        <div key={label} className="relative flex grow basis-38 flex-col-reverse justify-end bg-scene px-5 py-4 sm:px-8 has-[a:hover]:bg-accent max-sm:last:odd:col-span-2">
          <dt>{to ? <Link to={to} className="underline-offset-4 outline-none after:absolute after:inset-0 hover:underline focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset">{label}</Link> : label}{note && <span className="block text-sm text-muted-foreground">{note}</span>}</dt>
          <dd className="font-heading text-3xl font-bold tabular-nums">{value.toLocaleString('en-IN')}</dd>
        </div>
      ))}
    </dl>
  )
}

/** A block of a page without a box around it. `Panel` is for tables, forms and timelines, which need an edge. */
export function Section({ title, action, className, children }: { title: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={className}>
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b-2 border-foreground/80 pb-1"><h2 className="text-lg font-bold">{title}</h2>{action}</div>
      {children}
    </section>
  )
}

export function Panel({ title, action, className, children }: {
  title?: string; action?: ReactNode; className?: string; children: ReactNode
}) {
  return (
    <section className={cn('rounded-xl border bg-card', className)}>
      {title && (
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-b px-5 py-2">
          <h2 className="text-lg font-bold">{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

/** Loading, failure and data for one query, so that no page forgets a state. */
export function Loaded<T>({ query, skeleton, children }: { query: UseQueryResult<T>; skeleton?: ReactNode; children: (data: T) => ReactNode }) {
  if (query.data !== undefined) return children(query.data)
  if (query.isError) {
    return (
      <div role="alert" className="grid justify-items-start gap-3 p-5">
        <p>{query.error.message}</p>
        <Button variant="outline" onClick={() => query.refetch()}>Try again</Button>
      </div>
    )
  }
  return skeleton ?? (
    <div className="grid gap-3 p-5" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-6 w-2/3" /><Skeleton className="h-6 w-1/2" /><Skeleton className="h-6 w-3/5" />
    </div>
  )
}

/** Nothing to show: a drawing from the set, what it means, and the next step. */
export function EmptyState({ art, title, children, action }: { art: Art; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-1 px-6 py-10 text-center">
      <Illustration art={art} className="mb-3 w-40" />
      <p className="font-heading text-lg font-semibold">{title}</p>
      {children && <p className="max-w-prose text-muted-foreground">{children}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}

export const Empty = ({ children }: { children: ReactNode }) => <div className="p-8 text-center text-muted-foreground">{children}</div>

export const Chip = ({ tone, children }: { tone: string; children: ReactNode }) =>
  <span className={cn('inline-block rounded px-2 py-0.5 text-sm font-medium whitespace-nowrap', tone)}>{children}</span>

/** Meaning of a status, told by shape as well as colour. */
const STATUS_TONES = {
  good: { chip: 'bg-ok text-ok-foreground', icon: CircleCheck },
  waiting: { chip: 'bg-pending text-pending-foreground', icon: Clock3 },
  off: { chip: 'bg-secondary text-secondary-foreground', icon: CircleSlash },
  alert: { chip: 'bg-alert text-alert-foreground', icon: TriangleAlert },
}
export function StatusBadge({ tone, children }: { tone: keyof typeof STATUS_TONES; children: ReactNode }) {
  const { chip, icon: Icon } = STATUS_TONES[tone]
  return <span className={cn('inline-flex items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-1.5 text-sm font-medium whitespace-nowrap', chip)}><Icon aria-hidden className="size-4" />{children}</span>
}

const VALUE_TONES = { ACTIVE: 'good', INVITED: 'waiting', DISABLED: 'off', SUSPENDED: 'off' } as const
export const Status = ({ value }: { value: StaffStatus | ClinicStatus }) =>
  <StatusBadge tone={VALUE_TONES[value]}>{value === 'SUSPENDED' ? 'Paused' : STATUS_LABELS[value]}</StatusBadge>

/** One number and what it counts. Several stand in one <dl> with lines between them, not as loose boxes. */
export function StatCard({ label, value, note }: { label: string; value: number; note?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-5 py-3">
      <dt>{label}{note && <span className="block text-sm text-muted-foreground">{note}</span>}</dt>
      <dd className="font-heading text-2xl font-semibold tabular-nums">{value.toLocaleString('en-IN')}</dd>
    </div>
  )
}

/** A chart with its main number in words, for those who cannot see the drawing. */
export function ChartCard({ title, figure, summary, children, className }: { title: string; figure: string; summary: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-xl border bg-card p-5', className)}>
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mt-1 flex flex-wrap items-baseline gap-x-2"><span className="font-heading text-4xl font-semibold tabular-nums">{figure}</span><span className="text-muted-foreground">{summary}</span></p>
      <div className="mt-4">{children}</div>
    </section>
  )
}

export function Pager({ data, onPage }: { data: Page<unknown>; onPage: (page: number) => void }) {
  const pages = Math.ceil(data.total / data.pageSize)
  if (pages <= 1) return null
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3 border-t px-5 py-3">
      <Button variant="outline" disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>Previous</Button>
      <span className="text-sm text-muted-foreground">Page {data.page} of {pages}</span>
      <Button variant="outline" disabled={data.page >= pages} onClick={() => onPage(data.page + 1)}>Next</Button>
    </nav>
  )
}

/** Search box that reports the text after typing pauses. */
export function SearchBox({ label, value, onSearch }: { label: string; value?: string; onSearch: (text: string) => void }) {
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
    // onSearch is a state setter wrapper; only the text should restart the timer
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text])

  return (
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
      className="sm:w-72"
    />
  )
}

export function Filter({ label, all, options, value, onChange }: {
  label: string; all: string; options: Record<string, string>; value: string; onChange: (value: string) => void
}) {
  return (
    <Select value={value || 'ALL'} onValueChange={(v) => onChange(v === 'ALL' ? '' : v)}>
      <SelectTrigger aria-label={label} className="min-w-40"><SelectValue /></SelectTrigger>
      <SelectContent position="popper">
        <SelectItem value="ALL">{all}</SelectItem>
        {Object.entries(options).map(([v, text]) => <SelectItem key={v} value={v}>{text}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

/**
 * Button that asks first. Failures stay visible as a toast. Two of these in one ternary
 * need different keys, or the closing dialog turns into its opposite under the pointer.
 */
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

/** The API stores only a hash of the link, so this dialog is the one chance to copy it. */
export function LinkDialog({ issued, onClose }: { issued: IssuedLink | null; onClose: () => void }) {
  const id = useId()
  const [copied, setCopied] = useState(false)
  const close = () => { setCopied(false); onClose() }

  async function copy() {
    try {
      await navigator.clipboard.writeText(issued!.link.url!)
      setCopied(true)
    } catch {
      // Clipboard access needs HTTPS; select the text for a manual copy instead.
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

/** Who did what, newest first, under one heading per day. */
export function AuditList({ entries, timeZone, showClinic }: { entries: AuditEntry[]; timeZone?: string; showClinic?: boolean }) {
  if (entries.length === 0) return <Empty>Nothing recorded yet.</Empty>
  const dayOf = (e: AuditEntry) => formatDate(e.createdAt, timeZone)
  const today = formatDate(new Date().toISOString(), timeZone)
  const yesterday = formatDate(new Date(Date.now() - 86_400_000).toISOString(), timeZone)
  const days = [...new Set(entries.map(dayOf))]
  return days.map((day) => (
    <section key={day} className="border-b last:border-b-0">
      <h3 className="px-5 pt-4 pb-1 text-sm font-semibold text-muted-foreground">{day === today ? 'Today' : day === yesterday ? 'Yesterday' : day}</h3>
      <ul className="pb-2">
        <AnimatePresence initial={false}>
          {entries.filter((e) => dayOf(e) === day).map((e) => {
            const Icon = AUDIT_ICONS[e.action.split('.')[0]] ?? History
            return (
              <m.li key={e.id} {...listItem} className="flex gap-3 px-5 py-2">
                <Icon aria-hidden className="mt-1 size-4 shrink-0 text-primary" />
                <span className="min-w-0 flex-1 break-words">
                  <span className="font-medium">{e.actorName ?? 'System'}</span>{' '}
                  {showClinic && e.clinic && e.action.startsWith('clinic.') ? describeAudit(e).replace('the clinic', e.clinic.name) : describeAudit(e)}
                  {showClinic && e.clinic && !e.action.startsWith('clinic.') && <span className="text-muted-foreground"> at {e.clinic.name}</span>}
                </span>
                <time dateTime={e.createdAt} className="shrink-0 pt-0.5 text-sm text-muted-foreground tabular-nums">{formatClock(e.createdAt, timeZone)}</time>
              </m.li>
            )
          })}
        </AnimatePresence>
      </ul>
    </section>
  ))
}

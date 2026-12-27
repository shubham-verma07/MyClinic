import type { UseQueryResult } from '@tanstack/react-query'
import { Check, Copy } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { describeAudit, formatDateTime, STATUS_LABELS } from '@/lib/format'
import type { AuditEntry, ClinicStatus, OneTimeLink, Page, StaffStatus } from '@/lib/types'
import { cn } from '@/lib/utils'

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <title>{`${title} | Clinic Automation`}</title>
      <h1 className="text-3xl leading-tight font-semibold">{title}</h1>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </div>
  )
}

export function Panel({ title, action, className, children }: {
  title?: string; action?: ReactNode; className?: string; children: ReactNode
}) {
  return (
    <section className={cn('rounded-lg border bg-card', className)}>
      {title && (
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-b px-5 py-2">
          <h2 className="text-lg font-semibold">{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

/** Loading, failure and data for one query, so that no page forgets a state. */
export function Loaded<T>({ query, children }: { query: UseQueryResult<T>; children: (data: T) => ReactNode }) {
  if (query.data !== undefined) return children(query.data)
  if (query.isError) {
    return (
      <div role="alert" className="grid justify-items-start gap-3 p-5">
        <p>{query.error.message}</p>
        <Button variant="outline" onClick={() => query.refetch()}>Try again</Button>
      </div>
    )
  }
  return (
    <div className="grid gap-3 p-5" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-6 w-2/3" /><Skeleton className="h-6 w-1/2" /><Skeleton className="h-6 w-3/5" />
    </div>
  )
}

export const Empty = ({ children }: { children: ReactNode }) => <div className="p-8 text-center text-muted-foreground">{children}</div>

const TONES = { ACTIVE: 'bg-ok text-ok-foreground', INVITED: 'bg-pending text-pending-foreground', DISABLED: 'bg-secondary', SUSPENDED: 'bg-destructive/10 text-destructive' }

export const Chip = ({ tone, children }: { tone: string; children: ReactNode }) =>
  <span className={cn('inline-block rounded px-2 py-0.5 text-sm font-medium whitespace-nowrap', tone)}>{children}</span>

export const Status = ({ value }: { value: StaffStatus | ClinicStatus }) =>
  <Chip tone={TONES[value]}>{value === 'SUSPENDED' ? 'Suspended' : STATUS_LABELS[value]}</Chip>

/** Key counts in one strip: read together, not as separate cards. */
export function Figures({ items }: { items: { label: string; value: number }[] }) {
  return (
    <dl className="mb-6 grid grid-cols-2 rounded-lg border bg-card sm:grid-cols-4">
      {items.map(({ label, value }) => (
        <div key={label} className="flex flex-col-reverse justify-end px-5 py-4 sm:not-first:border-l">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-3xl font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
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
export function SearchBox({ label, onSearch }: { label: string; onSearch: (text: string) => void }) {
  const [text, setText] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => onSearch(text.trim()), 300)
    return () => clearTimeout(timer)
    // onSearch is a state setter wrapper; only the text should restart the timer
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text])
  return <Input type="search" aria-label={label} placeholder={label} maxLength={100} value={text} onChange={(e) => setText(e.target.value)} className="sm:w-72" />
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
      <AlertDialogTrigger asChild><Button variant={destructive ? 'destructive' : 'outline'}>{label}</Button></AlertDialogTrigger>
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

export function AuditList({ entries, timeZone, showClinic }: { entries: AuditEntry[]; timeZone?: string; showClinic?: boolean }) {
  if (entries.length === 0) return <Empty>Nothing recorded yet.</Empty>
  return (
    <ul className="divide-y">
      {entries.map((e) => (
        <li key={e.id} className="flex flex-col gap-x-6 px-5 py-3 sm:flex-row sm:justify-between">
          <span className="min-w-0 break-words">
            <span className="font-medium">{e.actorName ?? 'System'}</span> {describeAudit(e)}
            {showClinic && e.clinic && <span className="text-muted-foreground"> at {e.clinic.name}</span>}
          </span>
          <time dateTime={e.createdAt} className="shrink-0 text-sm text-muted-foreground">{formatDateTime(e.createdAt, timeZone)}</time>
        </li>
      ))}
    </ul>
  )
}

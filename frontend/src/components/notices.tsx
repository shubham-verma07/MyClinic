import { AnimatePresence } from 'motion/react'
import * as m from 'motion/react-m'
import { Link } from 'react-router'
import { EmptyState, Section } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import type { Notices } from '@/lib/dashboard'
import { listItem } from '@/lib/motion'

/** Decisions and loose ends, each with the way to its solution. */
export function NoticeList({ title, notices, nothing, limit = 6 }: { title: string; notices: Notices; nothing: string; limit?: number }) {
  const { items, total, more, isPending, error, refetch } = notices
  return (
    <Section title={title} action={total > 0 && <span className="text-muted-foreground tabular-nums">{total}{more && ' or more'}</span>}>
      {error ? <div role="alert" className="grid justify-items-start gap-3 py-4"><p>{error.message}</p><Button variant="outline" onClick={refetch}>Try again</Button></div>
        : isPending ? <div className="grid gap-3 py-4" aria-busy="true" aria-label="Loading"><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
          : items.length === 0 ? <EmptyState art="allClear" title="Nothing needs you now">{nothing}</EmptyState> : (
            <ul className="divide-y">
              <AnimatePresence initial={false}>
                {items.slice(0, limit).map((n) => (
                  <m.li key={n.id} {...listItem} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                    <span className="min-w-0 flex-1 basis-52"><span className="block font-semibold break-words">{n.title}</span>{n.text && <span className="block text-muted-foreground">{n.text}</span>}</span>
                    <Button asChild variant="outline"><Link to={n.to}>{n.action}{n.text && <span className="sr-only">: {n.title}</span>}</Link></Button>
                  </m.li>
                ))}
              </AnimatePresence>
            </ul>
          )}
    </Section>
  )
}

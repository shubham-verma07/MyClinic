import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { cn } from '@/lib/utils'

export interface Column<T> {
  key: string
  header: string
  cell: (row: T) => ReactNode
  /** Sorts the provided rows client-side. */
  sort?: (row: T) => string | number
  className?: string
}

export function DataTable<T>({ label, columns, rows, rowKey }: {
  label: string
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
}) {
  const [order, setOrder] = useState<{ key: string; down: boolean } | null>(null)
  const by = columns.find((c) => c.key === order?.key)?.sort
  const sorted = by ? rows.toSorted((a, b) => {
    const [x, y] = [by(a), by(b)]
    return (typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y)) * (order!.down ? -1 : 1)
  }) : rows

  return (
    <div className="overflow-x-auto">
      <Table aria-label={label} className="text-sm">
        <TableHeader>
          <TableRow className="bg-muted/45 hover:bg-muted/45">
            {columns.map((c) => {
              const active = order?.key === c.key ? order : null
              const Arrow = !active ? ChevronsUpDown : active.down ? ArrowDown : ArrowUp
              return (
                <TableHead
                  key={c.key}
                  aria-sort={active ? (active.down ? 'descending' : 'ascending') : undefined}
                  className={cn('h-10 text-xs font-semibold text-muted-foreground first:pl-5 last:pr-5', c.className)}
                >
                  {!c.sort ? c.header : (
                    <button
                      type="button"
                      onClick={() => setOrder({ key: c.key, down: active ? !active.down : false })}
                      className={cn(
                        '-mx-1.5 inline-flex min-h-8 items-center gap-1 rounded-md px-1.5 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50',
                        active && 'text-foreground',
                      )}
                    >
                      {c.header}
                      <Arrow aria-hidden className="size-3.5" />
                    </button>
                  )}
                </TableHead>
              )
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((row) => (
            <TableRow key={rowKey(row)} className="transition-colors hover:bg-accent/45">
              {columns.map((c) => (
                <TableCell key={c.key} className={cn('py-3.5 whitespace-normal first:pl-5 last:pr-5', c.className)}>
                  {c.cell(row)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

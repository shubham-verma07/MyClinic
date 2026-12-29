import * as m from 'motion/react-m'
import type { KeyboardEvent, ReactNode } from 'react'
import { TIMING } from '@/lib/motion'
import { cn } from '@/lib/utils'

export interface TabOption<T extends string> {
  value: T
  label: string
  count?: number
  icon?: ReactNode
}

/**
 * Accessible horizontal tab bar with keyboard arrow navigation and smooth motion highlight.
 * Uses `layoutId` scoped per group so multiple tab groups never collide.
 */
export function Tabs<T extends string>({
  value,
  onChange,
  items,
  label,
  layoutGroup = 'tabs',
  variant = 'pill',
  className,
}: {
  value: T
  onChange: (next: T) => void
  items: readonly TabOption<T>[]
  label: string
  layoutGroup?: string
  variant?: 'pill' | 'underline'
  className?: string
}) {
  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    const nextIndex =
      e.key === 'Home' ? 0
        : e.key === 'End' ? items.length - 1
          : (index + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length
    const next = items[nextIndex]
    onChange(next.value)
    document.getElementById(`${layoutGroup}-tab-${next.value}`)?.focus()
  }

  if (variant === 'underline') {
    return (
      <div
        role="tablist"
        aria-label={label}
        className={cn('flex max-w-full items-center gap-1 overflow-x-auto border-b border-border', className)}
      >
        {items.map((item, idx) => {
          const active = item.value === value
          return (
            <button
              key={item.value}
              id={`${layoutGroup}-tab-${item.value}`}
              type="button"
              role="tab"
              tabIndex={active ? 0 : -1}
              aria-selected={active}
              onClick={() => onChange(item.value)}
              onKeyDown={(e) => onKeyDown(e, idx)}
              className={cn(
                'relative inline-flex shrink-0 items-center gap-2 px-3.5 py-2.5 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
                active ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {item.icon}
              <span>{item.label}</span>
              {typeof item.count === 'number' && (
                <span className={cn(
                  'rounded-full px-1.5 py-0.5 text-[11px] leading-none font-semibold tabular-nums',
                  active ? 'bg-ok text-ok-foreground' : 'bg-muted text-muted-foreground',
                )}>
                  {item.count.toLocaleString('en-IN')}
                </span>
              )}
              {active && (
                <m.span
                  layoutId={`${layoutGroup}-indicator`}
                  transition={TIMING.ui}
                  className="absolute inset-x-0 bottom-0 h-0.5 bg-primary"
                />
              )}
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn('inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl border border-border bg-muted/60 p-1', className)}
    >
      {items.map((item, idx) => {
        const active = item.value === value
        return (
          <button
            key={item.value}
            id={`${layoutGroup}-tab-${item.value}`}
            type="button"
            role="tab"
            tabIndex={active ? 0 : -1}
            aria-selected={active}
            onClick={() => onChange(item.value)}
            onKeyDown={(e) => onKeyDown(e, idx)}
            className={cn(
              'relative inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {active && (
              <m.span
                layoutId={`${layoutGroup}-pill`}
                transition={TIMING.ui}
                className="absolute inset-0 rounded-lg border border-border/80 bg-card shadow-[var(--shadow-card)]"
              />
            )}
            <span className="relative inline-flex items-center gap-1.5">
              {item.icon}
              <span>{item.label}</span>
              {typeof item.count === 'number' && (
                <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[11px] leading-none font-semibold text-secondary-foreground tabular-nums">
                  {item.count.toLocaleString('en-IN')}
                </span>
              )}
            </span>
          </button>
        )
      })}
    </div>
  )
}

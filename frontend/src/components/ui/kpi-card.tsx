import type { LucideIcon } from 'lucide-react'
import * as m from 'motion/react-m'
import { Link } from 'react-router'
import { AnimatedNumber } from '@/components/motion-primitives'
import { cardHover, staggerItemProps } from '@/lib/motion'
import { cn } from '@/lib/utils'

export interface KpiItem {
  label: string
  value: number | string
  note?: string
  icon?: LucideIcon
  tone?: 'default' | 'primary' | 'amber' | 'danger'
  to?: string
  onClick?: () => void
  active?: boolean
}

const VALUE_TONES = {
  default: 'text-foreground',
  primary: 'text-primary',
  amber: 'text-pending-foreground',
  danger: 'text-destructive',
} as const

const ACCENT_TOP = {
  default: 'border-t-border',
  primary: 'border-t-primary/70',
  amber: 'border-t-waiting',
  danger: 'border-t-destructive',
} as const

/** Animated KPI metric card combining Patient Portal Dashboard hierarchy with DocDin clinical tokens. */
export function KpiCard({ item }: { item: KpiItem }) {
  const Icon = item.icon
  const interactive = Boolean(item.to || item.onClick)
  const tone = item.tone ?? 'default'
  const content = (
    <div className="flex h-full flex-col justify-between gap-3">
      <div className="flex items-start justify-between gap-2">
        <span className="text-sm font-medium text-muted-foreground">{item.label}</span>
        {Icon && (
          <span
            aria-hidden
            className={cn(
              'grid size-8.5 shrink-0 place-content-center rounded-lg transition-transform duration-200 group-hover:scale-105',
              tone === 'amber' ? 'bg-pending text-pending-foreground'
                : tone === 'danger' ? 'bg-alert text-alert-foreground'
                  : tone === 'primary' ? 'bg-ok text-ok-foreground'
                    : 'bg-muted text-muted-foreground',
            )}
          >
            <Icon className="size-4" strokeWidth={1.75} />
          </span>
        )}
      </div>
      <div>
        <p className={cn('font-heading text-3xl leading-none font-bold tracking-tight tabular-nums', VALUE_TONES[tone])}>
          <AnimatedNumber value={item.value} />
        </p>
        {item.note && <p className="mt-1.5 text-xs leading-snug text-muted-foreground">{item.note}</p>}
      </div>
    </div>
  )

  const baseClass = cn(
    'group block rounded-xl border border-t-2 bg-card p-4.5 text-left transition-[border-color,background-color,box-shadow] duration-200',
    ACCENT_TOP[tone],
    item.active ? 'border-primary bg-ok/35 ring-1 ring-primary/25' : 'border-x-border border-b-border',
    interactive
      ? 'hover:border-primary/45 hover:shadow-[var(--shadow-card)] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none'
      : 'hover:shadow-[var(--shadow-card)]',
  )

  const inner = item.to ? (
    <Link to={item.to} className={baseClass}>{content}</Link>
  ) : item.onClick ? (
    <button type="button" onClick={item.onClick} aria-pressed={item.active} className={cn(baseClass, 'w-full')}>{content}</button>
  ) : (
    <div className={baseClass}>{content}</div>
  )

  return (
    <m.div {...staggerItemProps} {...cardHover} className="h-full">
      {inner}
    </m.div>
  )
}

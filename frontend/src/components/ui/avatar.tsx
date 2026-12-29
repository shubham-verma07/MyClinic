import { initials } from '@/lib/format'
import { cn } from '@/lib/utils'

const SIZE_CLASSES = {
  xs: 'size-6 text-[10px]',
  sm: 'size-8 text-xs',
  md: 'size-9 text-xs',
  lg: 'size-11 text-sm',
  xl: 'size-14 text-base',
} as const

const TONE_CLASSES = {
  teal: 'bg-ok text-ok-foreground border border-primary/15',
  navy: 'bg-navy text-navy-foreground',
  sage: 'bg-secondary text-secondary-foreground border border-border',
  amber: 'bg-pending text-pending-foreground border border-waiting/25',
} as const

export interface AvatarProps {
  name: string
  src?: string | null
  size?: keyof typeof SIZE_CLASSES
  tone?: keyof typeof TONE_CLASSES
  statusDot?: string
  className?: string
}

/** Consistent initials/photo avatar with optional accessible status indicator dot. */
export function Avatar({ name, src, size = 'md', tone = 'teal', statusDot, className }: AvatarProps) {
  return (
    <span className={cn('relative inline-flex shrink-0 select-none', className)}>
      {src ? (
        <img
          src={src}
          alt=""
          className={cn('rounded-full object-cover', SIZE_CLASSES[size])}
        />
      ) : (
        <span
          aria-hidden
          className={cn(
            'grid place-content-center rounded-full font-heading font-bold tracking-tight',
            SIZE_CLASSES[size],
            TONE_CLASSES[tone],
          )}
        >
          {initials(name)}
        </span>
      )}
      {statusDot && (
        <span
          aria-hidden
          className={cn('absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-card', statusDot)}
        />
      )}
    </span>
  )
}

import { BRAND } from '@/lib/brand'
import { cn } from '@/lib/utils'

/** Geometric D-dial mark representing a doctor's structured day. Mirrors public/favicon.svg. */
export function Mark({ className, tone = 'default' }: { className?: string; tone?: 'default' | 'inverse' }) {
  const bg = tone === 'inverse' ? '#ffffff' : 'var(--navy)'
  const stroke = tone === 'inverse' ? 'var(--navy)' : '#dfefea'
  const hand = tone === 'inverse' ? 'var(--teal)' : 'var(--highlight)'
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cn('size-8 shrink-0', className)} fill="none" strokeLinecap="round" strokeLinejoin="round">
      <rect width="32" height="32" rx="8" fill={bg} />
      <path d="M9 7.5h6.5a8.5 8.5 0 0 1 0 17H9Z" stroke={stroke} strokeWidth="2.8" />
      <path d="M14.5 11.5v4.8h3.8" stroke={hand} strokeWidth="2.4" />
    </svg>
  )
}

export function Wordmark({ className, tone = 'default' }: { className?: string; tone?: 'default' | 'inverse' }) {
  return (
    <span
      role="img"
      aria-label={BRAND.name}
      className={cn(
        'inline-flex shrink-0 items-center gap-2.5 select-none',
        tone === 'inverse' ? 'text-white' : 'text-foreground',
        className,
      )}
    >
      <Mark className="size-7.5" tone={tone} />
      <span aria-hidden className="font-heading text-[1.125rem] font-extrabold tracking-[-0.03em] leading-none">
        Doc<span className={tone === 'inverse' ? 'text-[#7fd1ca]' : 'text-primary'}>Din</span>
      </span>
    </span>
  )
}

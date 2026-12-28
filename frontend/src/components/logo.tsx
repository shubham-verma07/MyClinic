import { BRAND } from '@/lib/brand'
import { cn } from '@/lib/utils'

/** The D is a clock face. Same drawing as public/favicon.svg. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cn('size-8 shrink-0', className)} fill="none" stroke="var(--color-mint)" strokeLinecap="round" strokeLinejoin="round">
      <rect width="32" height="32" rx="7" fill="var(--action)" stroke="none" />
      <path d="M8 6.5h7a9.5 9.5 0 0 1 0 19H8Z" strokeWidth="3.4" /><path d="M14.5 11v5.2h4" stroke="var(--highlight)" strokeWidth="2.6" />
    </svg>
  )
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <svg viewBox="2 3 99 25" role="img" aria-label={BRAND.name} className={cn('h-7 w-auto shrink-0', className)} fill="none" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 7h5a8.5 8.5 0 0 1 0 17H5Z" /><circle cx="31" cy="18.4" r="5.6" /><path d="M53.1 14.4a5.6 5.6 0 1 0 0 8" />
      <path d="M60.5 7h5a8.5 8.5 0 0 1 0 17h-5Z" /><path d="M81.4 13v11M88.8 13v11M88.8 17.6a4.6 4.6 0 0 1 9.2 0V24" />
      <g stroke="var(--highlight)"><path d="M10 11.6v4.2h3" strokeWidth="2.2" /><path d="M81.4 6.4v0" strokeWidth="5.4" /></g>
    </svg>
  )
}

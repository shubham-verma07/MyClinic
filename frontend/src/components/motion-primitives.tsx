import { AnimatePresence, useReducedMotion } from 'motion/react'
import * as m from 'motion/react-m'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { cardHover, staggerFastProps, staggerItemProps, staggerProps, viewCrossfade } from '@/lib/motion'
import { cn } from '@/lib/utils'

/**
 * Smooth numeric count-up for KPIs and dashboard summaries.
 * Respects `prefers-reduced-motion`, uses `en-IN` tabular formatting, and smoothly transitions on updates.
 */
export function AnimatedNumber({ value, duration = 420, className }: {
  value: number | string
  duration?: number
  className?: string
}) {
  const prefersReduced = useReducedMotion()
  const numeric = typeof value === 'number'
    ? value
    : /^-?\d+(\.\d+)?%?$/.test(value.trim())
      ? Number.parseFloat(value)
      : null
  const suffix = typeof value === 'string' && value.trim().endsWith('%') ? '%' : ''
  const decimals = typeof value === 'string' && value.includes('.') ? (value.split('.')[1]?.replace('%', '').length ?? 0) : 0

  const [display, setDisplay] = useState<number>(() => (prefersReduced || numeric === null ? (numeric ?? 0) : 0))
  const prevRef = useRef<number>(prefersReduced || numeric === null ? (numeric ?? 0) : 0)

  useEffect(() => {
    if (numeric === null) return
    if (prefersReduced) {
      prevRef.current = numeric
      setDisplay(numeric)
      return
    }
    const startValue = prevRef.current
    const delta = numeric - startValue
    if (delta === 0) {
      setDisplay(numeric)
      return
    }
    let rafId = 0
    const startTime = performance.now()
    const step = (now: number) => {
      const progress = Math.min(1, (now - startTime) / duration)
      // Cubic ease-out
      const eased = 1 - Math.pow(1 - progress, 3)
      const current = startValue + delta * eased
      setDisplay(progress < 1 ? current : numeric)
      if (progress < 1) {
        rafId = requestAnimationFrame(step)
      } else {
        prevRef.current = numeric
      }
    }
    rafId = requestAnimationFrame(step)
    return () => cancelAnimationFrame(rafId)
  }, [numeric, duration, prefersReduced])

  if (numeric === null) {
    return <span className={cn('tabular-nums', className)}>{value}</span>
  }

  const formatted = decimals > 0
    ? display.toFixed(decimals)
    : Math.round(display).toLocaleString('en-IN')

  return <span className={cn('tabular-nums', className)}>{formatted}{suffix}</span>
}

/** Staggered entrance container for KPI rows, bento cards, quick actions, and lists. */
export function MotionStagger({ fast, className, children }: {
  fast?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <m.div {...(fast ? staggerFastProps : staggerProps)} className={className}>
      {children}
    </m.div>
  )
}

/** Child item participating in a `MotionStagger` sequence. */
export function MotionItem({ interactive, className, children }: {
  interactive?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <m.div {...staggerItemProps} {...(interactive ? cardHover : {})} className={className}>
      {children}
    </m.div>
  )
}

/** Smooth `AnimatePresence` crossfade for tab contents, calendar views, and date navigation. */
export function ViewCrossfade({ viewKey, className, children }: {
  viewKey: string
  className?: string
  children: ReactNode
}) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <m.div key={viewKey} {...viewCrossfade} className={cn('min-w-0', className)}>
        {children}
      </m.div>
    </AnimatePresence>
  )
}

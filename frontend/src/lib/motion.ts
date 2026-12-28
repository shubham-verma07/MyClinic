import type { Transition } from 'motion/react'

/** The only durations of the app, in seconds. Longer than `chart` would keep people waiting. */
const ease = [0.2, 0.8, 0.2, 1] as const
export const TIMING = {
  quick: { duration: 0.15, ease }, ui: { duration: 0.2, ease }, panel: { duration: 0.25, ease }, chart: { duration: 0.5, ease },
} satisfies Record<string, Transition>

/** A page or a block arrives */
export const arrive = { initial: { opacity: 0, y: 6 }, animate: { opacity: 1, y: 0 }, transition: TIMING.ui }
/** A bar grows from its start; `order` staggers rows, capped so that long lists do not lag */
export const growX = (order = 0) => ({
  initial: { scaleX: 0 }, animate: { scaleX: 1 }, style: { transformOrigin: 'left' }, transition: { ...TIMING.chart, delay: Math.min(order, 5) * 0.04 },
})
/** A row of a list that is added, moved or removed */
export const listItem = { layout: 'position', initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: TIMING.ui } as const

import type { Transition } from 'motion/react'

/**
 * Centralized DocDin motion system.
 * Combines restrained clinical precision with Patient Portal Dashboard & TailAdmin interaction timing.
 * GPU-friendly transform & opacity only; automatically honors `prefers-reduced-motion` via MotionConfig.
 */
export const EASE = [0.22, 1, 0.36, 1] as const
export const EASE_EXIT = [0.4, 0, 1, 1] as const

export const TIMING = {
  quick: { duration: 0.14, ease: EASE },
  ui: { duration: 0.2, ease: EASE },
  panel: { duration: 0.28, ease: EASE },
  chart: { duration: 0.5, ease: EASE },
  spring: { type: 'spring' as const, stiffness: 360, damping: 32, mass: 0.85 },
} satisfies Record<string, Transition>

/** Page or top-level section arrival */
export const arrive = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -4, transition: { duration: 0.14, ease: EASE_EXIT } },
  transition: TIMING.panel,
}

export const fadeIn = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: TIMING.ui,
}

export const scaleIn = {
  initial: { opacity: 0, scale: 0.96 },
  animate: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.97 },
  transition: TIMING.ui,
}

export const slideFromRight = {
  initial: { opacity: 0, x: 18 },
  animate: { opacity: 1, x: 0 },
  exit: { opacity: 0, x: 14 },
  transition: TIMING.panel,
}

export const slideFromBottom = {
  initial: { opacity: 0, y: 14 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: 10 },
  transition: TIMING.panel,
}

/** Stagger wrapper variants (use with `variants={staggerContainer}` or spread `...staggerProps`) */
export const staggerContainer = {
  initial: {},
  animate: {
    transition: { staggerChildren: 0.05, delayChildren: 0.03 },
  },
}

export const staggerFast = {
  initial: {},
  animate: {
    transition: { staggerChildren: 0.03, delayChildren: 0.01 },
  },
}

export const staggerItem = {
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0, transition: TIMING.panel },
}

export const staggerProps = { initial: 'initial' as const, animate: 'animate' as const, variants: staggerContainer }
export const staggerFastProps = { initial: 'initial' as const, animate: 'animate' as const, variants: staggerFast }
export const staggerItemProps = { variants: staggerItem }

/** Subtle interactive card lift & press feedback (GPU transform only) */
export const cardHover = {
  whileHover: { y: -2, transition: TIMING.quick },
  whileTap: { scale: 0.992, transition: TIMING.quick },
}

export const pillHover = {
  whileHover: { y: -1, scale: 1.015, transition: TIMING.quick },
  whileTap: { scale: 0.975, transition: TIMING.quick },
}

/** Horizontal progress / status bar growth from its leading edge */
export const growX = (order = 0) => ({
  initial: { scaleX: 0 },
  animate: { scaleX: 1 },
  style: { transformOrigin: 'left' },
  transition: { ...TIMING.chart, delay: Math.min(order, 5) * 0.04 },
})

/** Added, moved, or removed list row */
export const listItem = {
  layout: 'position',
  initial: { opacity: 0, y: 4 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -4, transition: { duration: 0.14, ease: EASE_EXIT } },
  transition: TIMING.ui,
} as const

/** Crossfade for Calendar view mode switches, date navigation, and tab panels */
export const viewCrossfade = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0, transition: TIMING.ui },
  exit: { opacity: 0, y: -4, transition: { duration: 0.12, ease: EASE_EXIT } },
}

/** Directional message bubble entrance for the WhatsApp inbox */
export const messageBubble = (direction: 'INBOUND' | 'OUTBOUND', index = 0) => ({
  initial: { opacity: 0, y: 6, x: direction === 'INBOUND' ? -6 : 6 },
  animate: {
    opacity: 1,
    y: 0,
    x: 0,
    transition: { ...TIMING.ui, delay: Math.min(index, 8) * 0.02 },
  },
})

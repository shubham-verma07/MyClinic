import { domMax, LazyMotion, MotionConfig } from 'motion/react'
import type { ReactNode } from 'react'
import { TIMING } from '@/lib/motion'

/** `reducedMotion="user"`: people who ask their system for less motion get plain fades. */
export const MotionProvider = ({ children }: { children: ReactNode }) => (
  <LazyMotion features={domMax} strict><MotionConfig reducedMotion="user" transition={TIMING.ui}>{children}</MotionConfig></LazyMotion>
)

import { useSyncExternalStore } from 'react'
import { stored } from './storage'

const listeners = new Set<() => void>()
const isDark = () => document.documentElement.classList.contains('dark')

function toggleTheme() {
  document.documentElement.classList.toggle('dark')
  stored.set('theme', isDark() ? 'dark' : 'light')
  listeners.forEach((l) => l())
}

/** Starts with the system's choice (public/theme.js); a click on the toggle is remembered. */
export function useTheme() {
  const dark = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, isDark)
  return { dark, toggleTheme }
}

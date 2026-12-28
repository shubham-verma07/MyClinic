import { useSyncExternalStore } from 'react'
import { stored } from './storage'

const listeners = new Set<() => void>()
const isDark = () => document.documentElement.classList.contains('dark')

function toggleTheme() {
  document.documentElement.classList.toggle('dark')
  stored.set('theme', isDark() ? 'dark' : 'light')
  listeners.forEach((l) => l())
}

/** Light until somebody switches (public/theme.js); the choice is remembered. */
export function useTheme() {
  const dark = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, isDark)
  return { dark, toggleTheme }
}

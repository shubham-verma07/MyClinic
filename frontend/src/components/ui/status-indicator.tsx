import { AlertCircle, CheckCircle2, Clock, MinusCircle, Wifi, WifiOff } from 'lucide-react'
import { cn } from '@/lib/utils'

export type IndicatorState = 'connected' | 'active' | 'pending' | 'warning' | 'error' | 'offline'

const INDICATOR_META: Record<IndicatorState, { dot: string; text: string; bg: string; icon: typeof CheckCircle2 }> = {
  connected: { dot: 'bg-emerald-600 dark:bg-emerald-400', text: 'text-ok-foreground', bg: 'bg-ok border-primary/15', icon: Wifi },
  active: { dot: 'bg-primary', text: 'text-ok-foreground', bg: 'bg-ok border-primary/15', icon: CheckCircle2 },
  pending: { dot: 'bg-waiting', text: 'text-pending-foreground', bg: 'bg-pending border-waiting/20', icon: Clock },
  warning: { dot: 'bg-waiting', text: 'text-pending-foreground', bg: 'bg-pending border-waiting/25', icon: AlertCircle },
  error: { dot: 'bg-destructive', text: 'text-alert-foreground', bg: 'bg-alert border-destructive/20', icon: AlertCircle },
  offline: { dot: 'bg-away', text: 'text-secondary-foreground', bg: 'bg-secondary border-border', icon: WifiOff },
}

export function StatusIndicator({
  state,
  label,
  pulse = false,
  compact = false,
  className,
}: {
  state: IndicatorState
  label: string
  pulse?: boolean
  compact?: boolean
  className?: string
}) {
  const meta = INDICATOR_META[state]
  const Icon = meta.icon
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border font-medium whitespace-nowrap',
        compact ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-1 text-xs',
        meta.bg,
        meta.text,
        className,
      )}
    >
      <span className="relative flex size-2 shrink-0 items-center justify-center" aria-hidden>
        {pulse && (state === 'connected' || state === 'active' || state === 'pending') && (
          <span className={cn('absolute inline-flex size-full animate-ping rounded-full opacity-55 motion-reduce:hidden', meta.dot)} />
        )}
        <span className={cn('relative inline-flex size-2 rounded-full', meta.dot)} />
      </span>
      <Icon aria-hidden className="size-3.5 shrink-0 opacity-80" />
      <span>{label}</span>
    </span>
  )
}

export function OfflineIcon({ className }: { className?: string }) {
  return <MinusCircle aria-hidden className={className} />
}

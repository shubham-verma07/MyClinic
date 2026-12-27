import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { TIMING } from '@/lib/motion'

const CONFIG = { total: { label: 'Clinics', color: 'var(--color-chart-1)' } } satisfies ChartConfig
const TICK = { fill: 'var(--muted-foreground)' }
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** Default export: loaded only when a page shows it, because the chart library is large. */
export default function GrowthChart({ points }: { points: { month: string; total: number }[] }) {
  return (
    <ChartContainer config={CONFIG} className="aspect-auto h-64 w-full" aria-hidden>
      <AreaChart data={points} margin={{ left: 0, right: 12, top: 12 }} accessibilityLayer={false}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="month" tickLine={false} axisLine={false} tickMargin={8} interval="equidistantPreserveStart" tick={TICK} tickFormatter={(m: string) => m.split(' ')[0]} />
        <YAxis width={36} tick={TICK} allowDecimals={false} tickLine={false} axisLine={false} domain={[0, 'auto']} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Area
          dataKey="total" type="linear" stroke="var(--color-total)" strokeWidth={2.5} fill="var(--color-total)" fillOpacity={0.12}
          dot={false} activeDot={{ r: 5 }} isAnimationActive={!reduced()} animationDuration={TIMING.chart.duration * 1000}
        />
      </AreaChart>
    </ChartContainer>
  )
}

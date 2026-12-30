export interface ShiftWindow {
  /** Minutes from local midnight (0..1440) */
  startMin: number;
  endMin: number;
}

export interface BreakWindow {
  startMin: number;
  endMin: number;
}

export interface WaitAheadItem {
  status: 'CHECKED_IN' | 'WAITING' | 'CALLED' | 'IN_CONSULTATION';
  consultationStartedAt?: Date | null;
}

export interface WaitEstimateInput {
  aheadItems: WaitAheadItem[];
  baseDurationMinutes: number;
  observedDurationsMinutes?: number[];
  useObservedDuration?: boolean;
  minObservedSamples?: number;
  /** Current wall-clock minute from local midnight in clinic timezone (0..1439) */
  currentLocalMinute?: number;
  now?: Date;
  shifts?: ShiftWindow[];
  breaks?: BreakWindow[];
}

export interface WaitEstimateResult {
  estimatedWaitMinutes: number;
  estimateRange: [number, number];
  perPatientMinutes: number;
  basis: 'OBSERVED' | 'CONFIGURED';
  sampleCount: number;
  includesBreak: boolean;
  outsideHours: boolean;
  isEstimate: true;
}

export function formatTokenCode(prefix: string, num: number, padding = 3): string {
  const cleanPrefix = prefix.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'T';
  const safePad = Math.max(2, Math.min(5, Math.trunc(padding)));
  return `${cleanPrefix}-${String(num).padStart(safePad, '0')}`;
}

export function computeEffectiveDurationMinutes(
  baseDurationMinutes: number,
  observedDurationsMinutes: number[] = [],
  useObservedDuration = true,
  minObservedSamples = 5,
): { minutes: number; basis: 'OBSERVED' | 'CONFIGURED'; sampleCount: number } {
  const fallback = Math.max(5, Math.min(240, Math.round(baseDurationMinutes || 15)));
  const valid = observedDurationsMinutes
    .filter((d) => Number.isFinite(d) && d >= 2 && d <= 120)
    .map((d) => Math.round(d))
    .sort((a, b) => a - b);

  if (!useObservedDuration || valid.length < Math.max(1, minObservedSamples)) {
    return { minutes: fallback, basis: 'CONFIGURED', sampleCount: valid.length };
  }

  // Trim top/bottom 10% when sample size allows so outliers don't skew estimates.
  const trim = valid.length >= 10 ? Math.floor(valid.length * 0.1) : 0;
  const sliced = trim > 0 ? valid.slice(trim, valid.length - trim) : valid;
  const avg = sliced.reduce((sum, n) => sum + n, 0) / sliced.length;
  return {
    minutes: Math.max(5, Math.min(90, Math.round(avg))),
    basis: 'OBSERVED',
    sampleCount: valid.length,
  };
}

export function localMinuteOf(date: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return hour * 60 + minute;
}

export function parseTimeToMinute(hhmm: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Computes a clearly-labeled estimated waiting time from queue depth, doctor configured or
 * observed consultation duration, active in-consultation elapsed time, shifts, and breaks.
 */
export function estimateWaitTime(input: WaitEstimateInput): WaitEstimateResult {
  const { minutes: perPatient, basis, sampleCount } = computeEffectiveDurationMinutes(
    input.baseDurationMinutes,
    input.observedDurationsMinutes,
    input.useObservedDuration,
    input.minObservedSamples,
  );
  const now = input.now ?? new Date();

  let rawWait = 0;
  for (const item of input.aheadItems) {
    if (item.status === 'IN_CONSULTATION') {
      if (item.consultationStartedAt) {
        const elapsed = Math.max(0, Math.round((now.getTime() - item.consultationStartedAt.getTime()) / 60_000));
        // Always assume at least 2 minutes remaining while consultation is active.
        rawWait += Math.max(2, perPatient - elapsed);
      } else {
        rawWait += Math.max(2, Math.round(perPatient * 0.5));
      }
    } else {
      rawWait += perPatient;
    }
  }

  let includesBreak = false;
  let outsideHours = false;
  let adjustedWait = rawWait;

  if (input.currentLocalMinute !== undefined) {
    const startMin = input.currentLocalMinute;
    const shifts = (input.shifts ?? []).slice().sort((a, b) => a.startMin - b.startMin);
    const breaks = (input.breaks ?? []).slice().sort((a, b) => a.startMin - b.startMin);

    if (shifts.length > 0) {
      const activeOrNext = shifts.find((s) => s.endMin > startMin);
      if (!activeOrNext) {
        outsideHours = true;
      } else {
        let cursor = startMin;
        if (startMin < activeOrNext.startMin) {
          adjustedWait += activeOrNext.startMin - startMin;
          cursor = activeOrNext.startMin;
          outsideHours = true;
        }
        const targetEnd = cursor + rawWait;
        for (const br of breaks) {
          if (br.endMin <= cursor) continue;
          if (br.startMin < targetEnd && br.endMin > cursor) {
            adjustedWait += Math.max(0, br.endMin - Math.max(cursor, br.startMin));
            includesBreak = true;
          }
        }
        const lastEnd = shifts[shifts.length - 1].endMin;
        if (cursor + adjustedWait > lastEnd) {
          outsideHours = true;
        }
      }
    }
  }

  const rounded = Math.max(0, Math.round(adjustedWait));
  const low = Math.max(0, Math.round(rounded * 0.8));
  const high = Math.max(low, Math.round(rounded * 1.25));
  return {
    estimatedWaitMinutes: rounded,
    estimateRange: rounded === 0 ? [0, 0] : [low, high],
    perPatientMinutes: perPatient,
    basis,
    sampleCount,
    includesBreak,
    outsideHours,
    isEstimate: true,
  };
}

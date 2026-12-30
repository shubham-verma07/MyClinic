import { describe, expect, it } from 'vitest';
import {
  computeEffectiveDurationMinutes,
  estimateWaitTime,
  formatTokenCode,
  parseTimeToMinute,
} from './queue-wait-estimator.js';

describe('queue-wait-estimator', () => {
  it('formats token codes with prefix sanitization and safe padding', () => {
    expect(formatTokenCode('t', 1, 3)).toBe('T-001');
    expect(formatTokenCode('opd ', 42, 4)).toBe('OPD-0042');
    expect(formatTokenCode('!@#', 7, 1)).toBe('T-07');
    expect(formatTokenCode('dr-a', 12, 9)).toBe('DR-A-00012');
  });

  it('uses configured duration until enough observed samples exist', () => {
    const low = computeEffectiveDurationMinutes(15, [10, 12, 11], true, 5);
    expect(low).toEqual({ minutes: 15, basis: 'CONFIGURED', sampleCount: 3 });

    const observed = computeEffectiveDurationMinutes(15, [10, 10, 12, 12, 11], true, 5);
    expect(observed).toEqual({ minutes: 11, basis: 'OBSERVED', sampleCount: 5 });

    // Trims extreme outliers at >= 10 samples
    const trimmed = computeEffectiveDurationMinutes(15, [2, 10, 10, 10, 10, 10, 10, 10, 10, 120], true, 5);
    expect(trimmed.basis).toBe('OBSERVED');
    expect(trimmed.minutes).toBe(10);
  });

  it('accounts for active in-consultation elapsed time, breaks, and shift boundaries', () => {
    const now = new Date('2026-12-30T07:20:00.000Z');
    const started10mAgo = new Date(now.getTime() - 10 * 60_000);
    const result = estimateWaitTime({
      aheadItems: [
        { status: 'IN_CONSULTATION', consultationStartedAt: started10mAgo },
        { status: 'WAITING' },
      ],
      baseDurationMinutes: 15,
      now,
      currentLocalMinute: parseTimeToMinute('12:50')!,
      shifts: [{ startMin: parseTimeToMinute('09:00')!, endMin: parseTimeToMinute('17:00')! }],
      breaks: [{ startMin: parseTimeToMinute('13:00')!, endMin: parseTimeToMinute('13:30')! }],
    });
    // Remaining 5m + 15m waiting = 20m raw; crosses 30m break => 50m total.
    expect(result.estimatedWaitMinutes).toBe(50);
    expect(result.includesBreak).toBe(true);
    expect(result.outsideHours).toBe(false);
    expect(result.isEstimate).toBe(true);
    expect(result.estimateRange[0]).toBeLessThanOrEqual(result.estimatedWaitMinutes);
    expect(result.estimateRange[1]).toBeGreaterThanOrEqual(result.estimatedWaitMinutes);
  });

  it('flags outsideHours when projected finish passes shift end', () => {
    const res = estimateWaitTime({
      aheadItems: [{ status: 'WAITING' }, { status: 'WAITING' }, { status: 'WAITING' }],
      baseDurationMinutes: 20,
      currentLocalMinute: parseTimeToMinute('19:30')!,
      shifts: [{ startMin: parseTimeToMinute('09:00')!, endMin: parseTimeToMinute('20:00')! }],
    });
    expect(res.estimatedWaitMinutes).toBe(60);
    expect(res.outsideHours).toBe(true);
  });

  it('returns zero estimate when nobody is ahead', () => {
    const res = estimateWaitTime({ aheadItems: [], baseDurationMinutes: 15 });
    expect(res.estimatedWaitMinutes).toBe(0);
    expect(res.estimateRange).toEqual([0, 0]);
    expect(res.isEstimate).toBe(true);
  });
});

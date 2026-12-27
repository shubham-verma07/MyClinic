import { describe, expect, it } from 'vitest';
import {
  conflictOf, freeSlots, planDay, scheduleFor, scheduleProblems, statusAt, type DoctorRules, type ScheduleRule, type SlotOptions, type WeekSession,
} from './engine.js';
import { addDays, formatTime, localMinute, parseTime, toInstant } from './time.js';

const TZ = 'Asia/Kolkata';
const MONDAY = '2027-01-04';
const longAgo = new Date('2020-01-01T00:00:00Z');

const session = (weekday: number, start: string, end: string, breaks: [string, string][] = [], branchId = 'main') => ({
  id: `${weekday}-${start}`, weekday, branchId, start: parseTime(start), end: parseTime(end),
  breaks: breaks.map(([s, e], i) => ({ id: String(i), kind: 'LUNCH' as const, label: null, start: parseTime(s), end: parseTime(e) })),
});
const schedule = (sessions: ScheduleRule['sessions'], extra: Partial<ScheduleRule> = {}): ScheduleRule => ({
  id: 's', kind: 'WEEKLY', from: '2026-01-01', to: null, decidedAt: longAgo, note: null,
  consultationMinutes: null, bufferMinutes: null, slotIntervalMinutes: null, sessions, ...extra,
});
const rules = (sessions: ScheduleRule['sessions'], extra: Partial<DoctorRules> = {}): DoctorRules => ({
  timezone: TZ, acceptsAppointments: true, consultationMinutes: 30, bufferMinutes: 0, slotIntervalMinutes: null,
  schedules: [schedule(sessions)], leaves: [], holidays: [], busy: [], ...extra,
});
const at = (day: string, time: string, tz = TZ) => toInstant(day, parseTime(time), tz);
const busy = (day: string, start: string, end: string) => ({ start: at(day, start), end: at(day, end) });
const times = (r: DoctorRules, day = MONDAY, options: Partial<SlotOptions> = {}) =>
  freeSlots(r, planDay(r, day), { now: longAgo, ...options }).map((s) => formatTime(localMinute(s.startsAt, r.timezone)));

describe('working hours', () => {
  it('fills several sessions, and the last slot ends with the session', () => {
    expect(times(rules([session(1, '09:00', '10:30'), session(1, '14:00', '15:00')]))).toEqual(['09:00', '09:30', '10:00', '14:00', '14:30']);
    expect(times(rules([session(1, '09:00', '10:15')]))).toEqual(['09:00', '09:30']);
  });
  it('is free on weekdays without hours', () => {
    const r = rules([session(1, '09:00', '10:00')]);
    expect(times(r, addDays(MONDAY, 6))).toEqual([]);
    expect(planDay(r, addDays(MONDAY, 6)).status).toBe('OFF');
    expect(times(r, addDays(MONDAY, 7))).toEqual(['09:00', '09:30']);
  });
  it('works until midnight', () => {
    expect(times(rules([session(1, '23:00', '24:00')]))).toEqual(['23:00', '23:30']);
  });
  it('offers nothing for a deactivated doctor', () => {
    const r = rules([session(1, '09:00', '10:00')], { acceptsAppointments: false });
    expect([planDay(r, MONDAY).status, times(r)]).toEqual(['INACTIVE', []]);
  });
  it('leaves out what has passed', () => {
    expect(times(rules([session(1, '09:00', '11:00')]), MONDAY, { now: at(MONDAY, '09:40') })).toEqual(['10:00', '10:30']);
  });
  it('separates branches', () => {
    const r = rules([session(1, '09:00', '10:00'), session(1, '14:00', '15:00', [], 'baner')]);
    expect(times(r, MONDAY, { branchIds: ['baner'] })).toEqual(['14:00', '14:30']);
  });
});

describe('slot sizes', () => {
  const day = [session(1, '09:00', '11:00')];
  it('adds the buffer between slots', () => expect(times(rules(day, { bufferMinutes: 10 }))).toEqual(['09:00', '09:40', '10:20']));
  it('uses a longer interval', () => expect(times(rules(day, { slotIntervalMinutes: 60 }))).toEqual(['09:00', '10:00']));
  it('never lets slots overlap, even with an interval that is too short', () => {
    expect(times(rules(day, { slotIntervalMinutes: 10 }))).toEqual(['09:00', '09:30', '10:00', '10:30']);
  });
  it('takes a custom duration', () => expect(times(rules(day), MONDAY, { durationMinutes: 45 })).toEqual(['09:00', '09:45']));
  it('prefers the values of the schedule version', () => {
    expect(times(rules([], { schedules: [schedule(day, { consultationMinutes: 60, bufferMinutes: 0 })] }))).toEqual(['09:00', '10:00']);
  });
});

describe('breaks', () => {
  it('are left out, and slots start again right after them', () => {
    expect(times(rules([session(1, '09:00', '12:00', [['10:00', '10:15'], ['11:15', '11:30']])]))).toEqual(['09:00', '09:30', '10:15', '10:45', '11:30']);
  });
  it('may touch the edges of a session', () => {
    expect(times(rules([session(1, '09:00', '11:00', [['09:00', '09:30'], ['10:30', '11:00']])]))).toEqual(['09:30', '10:00']);
  });
});

describe('leave', () => {
  const leave = (from: string, to: string, start = '00:00', end = '24:00') => ({ id: 'l', from, to, start: parseTime(start), end: parseTime(end) });
  const week = [1, 2, 3].map((d) => session(d, '09:00', '11:00'));
  it('blocks whole days', () => {
    const r = rules(week, { leaves: [leave(MONDAY, addDays(MONDAY, 1))] });
    expect([0, 1, 2].map((n) => planDay(r, addDays(MONDAY, n)).status)).toEqual(['LEAVE', 'LEAVE', 'WORKING']);
    expect(times(r)).toEqual([]);
  });
  it('blocks part of a day without moving the other slots', () => {
    expect(times(rules(week, { leaves: [leave(MONDAY, MONDAY, '09:20', '10:00')] }))).toEqual(['10:00', '10:30']);
    expect(times(rules(week, { leaves: [leave(MONDAY, MONDAY, '10:00', '24:00')] }))).toEqual(['09:00', '09:30']);
  });
});

describe('holidays', () => {
  const two = [session(1, '09:00', '10:00'), session(1, '14:00', '15:00', [], 'baner')];
  const holiday = (branchId: string | null, date = MONDAY, isAnnual = false) => ({ id: 'h', name: 'Holiday', branchId, date, isAnnual });
  it('of the clinic close every branch', () => {
    const r = rules(two, { holidays: [holiday(null)] });
    expect([planDay(r, MONDAY).status, times(r)]).toEqual(['HOLIDAY', []]);
  });
  it('of one branch leave the others open', () => expect(times(rules(two, { holidays: [holiday('baner')] }))).toEqual(['09:00', '09:30']));
  it('return every year from their first date on', () => {
    const r = rules([1, 2, 3, 4, 5, 6, 7].map((d) => session(d, '09:00', '10:00')), { holidays: [holiday(null, '2027-01-26', true)] });
    expect(['2026-01-26', '2027-01-26', '2028-01-26', '2028-01-27'].map((d) => planDay(r, d).status)).toEqual(['WORKING', 'HOLIDAY', 'HOLIDAY', 'WORKING']);
  });
});

describe('appointments and holds', () => {
  const r = (list: DoctorRules['busy'], bufferMinutes = 0) => rules([session(1, '09:00', '11:00')], { busy: list, bufferMinutes });
  it('remove their slot; neighbours that only touch stay', () => {
    expect(times(r([busy(MONDAY, '09:30', '10:00')]))).toEqual(['09:00', '10:00', '10:30']);
  });
  it('remove every slot they touch when they are off the grid', () => {
    expect(times(r([busy(MONDAY, '09:15', '09:45')]))).toEqual(['10:00', '10:30']);
  });
  it('keep the buffer before and after', () => {
    // Slots 09:00, 09:40, 10:20 with ten minutes between them
    expect(times(r([busy(MONDAY, '09:40', '10:10')], 10))).toEqual(['09:00', '10:20']);
    expect(times(r([busy(MONDAY, '09:35', '10:05')], 10))).toEqual(['10:20']);
    expect(times(r([busy(MONDAY, '09:40', '10:15')], 10))).toEqual(['09:00']);
  });
});

describe('which schedule applies', () => {
  const v = (id: string, extra: Partial<ScheduleRule>) => schedule([], { id, ...extra });
  const list = [
    v('old', { from: '2026-01-01', to: '2026-12-31' }), v('new', { from: '2027-01-01' }),
    v('summer', { from: '2027-04-01', to: '2027-05-31' }), v('day', { kind: 'OVERRIDE', from: '2027-04-10', to: '2027-04-10' }),
  ];
  it.each([['2025-12-31', undefined], ['2026-06-01', 'old'], ['2027-03-31', 'new'], ['2027-04-01', 'summer'], ['2027-04-10', 'day'], ['2027-06-01', 'new']])(
    'on %s: %s', (day, id) => expect(scheduleFor(list, day)?.id).toBe(id));
  it('takes the newer decision when two start on the same day', () => {
    expect(scheduleFor([v('b', { decidedAt: new Date(2) }), v('a', { decidedAt: new Date(1) })], MONDAY)?.id).toBe('b');
  });
  it('lets an override open a day off or close a working day', () => {
    const sunday = addDays(MONDAY, 6);
    const override = (day: string, sessions: ScheduleRule['sessions']) => schedule(sessions, { id: 'o', kind: 'OVERRIDE', from: day, to: day });
    const r = rules([], { schedules: [schedule([session(1, '09:00', '10:00')]), override(sunday, [session(7, '10:00', '11:00')]), override(MONDAY, [])] });
    expect([times(r, sunday), times(r, MONDAY), planDay(r, MONDAY).status]).toEqual([['10:00', '10:30'], [], 'OFF']);
  });
});

describe('clock changes in New York', () => {
  const ny = (start: string, end: string, breaks: [string, string][] = []) =>
    rules([session(7, start, end, breaks)], { timezone: 'America/New_York', consultationMinutes: 60 });
  it('loses the skipped hour in spring', () => expect(times(ny('00:00', '05:00'), '2027-03-14')).toEqual(['00:00', '01:00', '03:00', '04:00']));
  it('gains the repeated hour in autumn', () => expect(times(ny('00:00', '04:00'), '2027-11-07')).toEqual(['00:00', '01:00', '01:00', '02:00', '03:00']));
  it('keeps office hours at the same clock time on both sides', () => {
    for (const day of ['2027-03-07', '2027-03-14', '2027-03-21', '2027-11-07']) expect(times(ny('09:00', '11:00'), day), day).toEqual(['09:00', '10:00']);
  });
  it('keeps a break closed through both passes of a repeated hour', () => {
    expect(times(ny('00:00', '03:00', [['01:00', '01:30']]), '2027-11-07')).toEqual(['00:00', '01:30']);
  });
});

describe('conflicts with existing appointments', () => {
  const base = rules([session(1, '09:00', '12:00', [['10:00', '10:30']])]);
  const check = (r: DoctorRules, start: string, end: string, branchId = 'main') => conflictOf(r, planDay(r, MONDAY), { ...busy(MONDAY, start, end), branchId });
  it('accepts anything within hours, on the grid or not', () => expect(check(base, '09:07', '09:50')).toBeNull());
  it('finds the reason', () => {
    expect(check(base, '09:45', '10:15')).toBe('OUTSIDE_HOURS');
    expect(check(base, '09:00', '09:30', 'baner')).toBe('OUTSIDE_HOURS');
    expect(check({ ...base, acceptsAppointments: false }, '09:00', '09:30')).toBe('INACTIVE');
    expect(check({ ...base, holidays: [{ id: 'h', name: 'H', branchId: null, date: MONDAY, isAnnual: false }] }, '09:00', '09:30')).toBe('HOLIDAY');
    const leaves = [{ id: 'l', from: MONDAY, to: MONDAY, start: parseTime('09:00'), end: parseTime('10:00') }];
    expect(check({ ...base, leaves }, '09:30', '10:00')).toBe('LEAVE');
    expect(check({ ...base, leaves }, '11:00', '11:30')).toBeNull();
  });
});

describe('invalid schedules', () => {
  const sizes = { consultationMinutes: 15, bufferMinutes: 5, slotIntervalMinutes: null };
  const problem = (...sessions: WeekSession[]) => scheduleProblems(sessions, sizes).join(' ');
  it('accepts sessions that touch and an empty week', () => {
    expect(problem(session(1, '09:00', '13:00', [['11:00', '11:15']]), session(1, '13:00', '18:00'), session(2, '09:00', '13:00'))).toBe('');
    expect(problem()).toBe('');
  });
  it('names each problem and its day', () => {
    expect(problem(session(1, '13:00', '09:00'))).toBe('Monday: working hours must end after they start.');
    expect(problem(session(2, '09:00', '13:00'), session(2, '12:00', '15:00'))).toBe('Tuesday: working hours overlap.');
    expect(problem(session(3, '09:00', '09:10'))).toBe('Wednesday: working hours are shorter than one consultation.');
    expect(problem(session(4, '09:00', '13:00', [['12:30', '13:30']]))).toBe('Thursday: a break must be within working hours.');
    expect(problem(session(5, '09:00', '13:00', [['12:00', '12:00']]))).toBe('Friday: a break must end after it starts.');
    expect(problem(session(6, '09:00', '13:00', [['10:00', '11:00'], ['10:30', '11:30']]))).toBe('Saturday: breaks overlap.');
  });
  it('refuses an interval shorter than a consultation and its buffer', () => {
    expect(scheduleProblems([], { ...sizes, slotIntervalMinutes: 19 })).toHaveLength(1);
    expect(scheduleProblems([], { ...sizes, slotIntervalMinutes: 20 })).toEqual([]);
  });
});

it('tells what a doctor is doing now', () => {
  const leaves = [{ id: 'l', from: MONDAY, to: MONDAY, start: parseTime('11:00'), end: parseTime('12:00') }];
  const plan = planDay(rules([session(1, '09:00', '12:00', [['10:00', '10:30']])], { leaves }), MONDAY);
  expect(['08:59', '09:00', '10:00', '10:30', '11:00', '12:00'].map((t) => statusAt(plan, at(MONDAY, t))))
    .toEqual(['OFF', 'AVAILABLE', 'BREAK', 'AVAILABLE', 'LEAVE', 'OFF']);
});

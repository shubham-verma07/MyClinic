import { describe, expect, it } from 'vitest';
import { addDays, eachDay, formatTime, localDay, localMinute, parseTime, toInstant, weekdayOf } from './time.js';

const iso = (day: string, time: string, tz: string, last?: boolean) => toInstant(day, parseTime(time), tz, last).toISOString();

it('counts days and weekdays across months and leap years', () => {
  expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  expect(eachDay('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  expect(['2027-01-04', '2027-01-10'].map(weekdayOf)).toEqual([1, 7]);
  expect(formatTime(parseTime('09:05'))).toBe('09:05');
});

describe('clinic time to instant', () => {
  it('handles half-hour zones and midnight', () => {
    expect(iso('2027-01-04', '09:00', 'Asia/Kolkata')).toBe('2027-01-04T03:30:00.000Z');
    expect(iso('2027-01-04', '24:00', 'Asia/Kolkata')).toBe(iso('2027-01-05', '00:00', 'Asia/Kolkata'));
  });
  it('follows daylight saving time', () => {
    expect(iso('2027-01-15', '09:00', 'America/New_York')).toBe('2027-01-15T14:00:00.000Z');
    expect(iso('2027-07-15', '09:00', 'America/New_York')).toBe('2027-07-15T13:00:00.000Z');
  });
  it('moves a skipped time to the clock change', () => {
    // 14 March 2027, 02:00 becomes 03:00
    for (const time of ['02:00', '02:30', '03:00']) expect(iso('2027-03-14', time, 'America/New_York')).toBe('2027-03-14T07:00:00.000Z');
  });
  it('picks the first or last of a repeated time', () => {
    // 7 November 2027, 02:00 becomes 01:00
    expect(iso('2027-11-07', '01:30', 'America/New_York')).toBe('2027-11-07T05:30:00.000Z');
    expect(iso('2027-11-07', '01:30', 'America/New_York', true)).toBe('2027-11-07T06:30:00.000Z');
  });
  it('never runs backwards during a change, in zones east and west', () => {
    for (const [day, tz] of [['2027-03-14', 'America/New_York'], ['2027-11-07', 'America/New_York'], ['2027-03-28', 'Europe/Berlin'],
      ['2027-10-31', 'Europe/Berlin'], ['2027-10-03', 'Australia/Lord_Howe'], ['2027-04-04', 'Australia/Lord_Howe']]) {
      for (const last of [false, true]) {
        const times = Array.from({ length: 97 }, (_, i) => toInstant(day, i * 15, tz, last).getTime());
        expect([...times].sort((a, b) => a - b), `${tz} ${last}`).toEqual(times);
      }
    }
  });
});

it('reads an instant on the clinic clock', () => {
  const late = new Date('2027-01-04T20:00:00Z');
  expect([localDay(late, 'Asia/Kolkata'), localMinute(late, 'Asia/Kolkata')]).toEqual(['2027-01-05', 90]);
  expect(localDay(late, 'America/New_York')).toBe('2027-01-04');
});

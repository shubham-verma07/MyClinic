import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsISO8601, Matches } from 'class-validator';
import { IfPresent } from '../../common/validators.js';

/** Calendar date without a time zone, 'YYYY-MM-DD'. Compares correctly as text. */
export type Day = string;
export const MINUTES_PER_DAY = 1440;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export const toDate = (day: Day): Date => new Date(`${day}T00:00:00Z`);
export const toDay = (date: Date): Day => date.toISOString().slice(0, 10);
export const addDays = (day: Day, n: number): Day => toDay(new Date(toDate(day).getTime() + n * DAY_MS));
export const daysBetween = (from: Day, to: Day): number => (toDate(to).getTime() - toDate(from).getTime()) / DAY_MS;
export const eachDay = (from: Day, to: Day): Day[] => Array.from({ length: daysBetween(from, to) + 1 }, (_, i) => addDays(from, i));
/** ISO: 1 = Monday, 7 = Sunday */
export const weekdayOf = (day: Day): number => toDate(day).getUTCDay() || 7;

export const parseTime = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
export const formatTime = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Time zones change their offset on a quarter of an hour, so one reading serves all instants within it. */
const QUARTER_MS = 15 * MINUTE_MS;
const offsets = new Map<string, number>();
function wallClock(instant: number, timeZone: string): number {
  const quarter = Math.floor(instant / QUARTER_MS) * QUARTER_MS;
  const key = `${timeZone} ${quarter}`;
  let offset = offsets.get(key);
  if (offset === undefined) {
    if (offsets.size > 50_000) offsets.clear();
    offset = readClock(quarter, timeZone) - quarter;
    offsets.set(key, offset);
  }
  return instant + offset;
}

const formats = new Map<string, Intl.DateTimeFormat>();
function readClock(instant: number, timeZone: string): number {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formats.set(timeZone, format);
  }
  const p = Object.fromEntries(format.formatToParts(instant).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

export const localDay = (instant: Date, timeZone: string): Day => toDay(new Date(wallClock(instant.getTime(), timeZone)));
export const localMinute = (instant: Date, timeZone: string): number =>
  Math.floor((wallClock(instant.getTime(), timeZone) % DAY_MS) / MINUTE_MS);

/**
 * The instant at which clocks in `timeZone` show this day and minute (1440 = next midnight).
 * A time that a clock change skips becomes the moment of the change. A time that occurs
 * twice means the first occurrence, or the second with `last`. The result never decreases
 * when the minute grows, so ranges that do not overlap on the clock do not overlap in time.
 */
export function toInstant(day: Day, minute: number, timeZone: string, last = false): Date {
  const wall = toDate(day).getTime() + minute * MINUTE_MS;
  const offsetAt = (instant: number) => wallClock(instant, timeZone) - instant;
  const offsets = [offsetAt(wall - DAY_MS), offsetAt(wall + DAY_MS)];
  const matches = offsets.map((o) => wall - o).filter((t) => wallClock(t, timeZone) === wall);
  if (matches.length > 0) return new Date(last ? Math.max(...matches) : Math.min(...matches));

  // Skipped: find the change between the two readings
  let [before, after] = [wall - Math.max(...offsets), wall - Math.min(...offsets)];
  while (after - before > MINUTE_MS) {
    const middle = before + Math.floor((after - before) / 2 / MINUTE_MS) * MINUTE_MS;
    if (wallClock(middle, timeZone) < wall) before = middle;
    else after = middle;
  }
  return new Date(after);
}

const dayRules = [
  Matches(/^20\d\d-\d\d-\d\d$/, { message: '$property must be a date such as 2027-01-31' }),
  IsISO8601({ strict: true }, { message: '$property must be a date that exists' }),
];
export const IsDay = () => applyDecorators(ApiProperty({ example: '2027-01-31', format: 'date' }), ...dayRules);
export const OptionalDay = () =>
  applyDecorators(ApiProperty({ required: false, example: '2027-01-31', format: 'date' }), IfPresent(), ...dayRules);

const timeRule = Matches(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, { message: '$property must be a time such as 09:30' });
export const IsTime = () => applyDecorators(ApiProperty({ example: '09:30', description: 'Clinic time, 00:00 to 24:00' }), timeRule);
export const OptionalTime = () =>
  applyDecorators(ApiProperty({ required: false, example: '09:30', description: 'Clinic time, 00:00 to 24:00' }), IfPresent(), timeRule);

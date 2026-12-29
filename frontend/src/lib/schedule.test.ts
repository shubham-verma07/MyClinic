import { describe, expect, it } from 'vitest'
import { hoursSchema } from '@/pages/clinic/hours'
import { addDays, addMonths, describeDay, describeMoment, formatDays, formatTime, momentAt, todayIn, weekdayOf } from './schedule'
import type { CalendarDay } from './types'

describe('dates', () => {
  it('moves across months, years and leap days', () => {
    expect(addDays('2027-12-31', 1)).toBe('2028-01-01')
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29')
    expect(addMonths('2027-01-15', -1)).toBe('2026-12-15')
    expect([weekdayOf('2027-01-25'), weekdayOf('2027-01-31')]).toEqual([1, 7])
  })
  it('knows the day at the clinic', () => expect(todayIn('Asia/Kolkata')).toMatch(/^\d{4}-\d\d-\d\d$/))
  it('writes ranges', () => {
    expect(formatDays('2027-01-25', '2027-01-25')).toBe('Mon, 25 Jan, 2027')
    expect(formatDays('2027-01-25', null)).toBe('from Mon, 25 Jan, 2027')
  })
  it.each([['00:00', '12:00 am'], ['09:05', '9:05 am'], ['12:00', '12:00 pm'], ['13:30', '1:30 pm'], ['24:00', '12:00 am']])('writes %s as %s', (time, text) => expect(formatTime(time)).toBe(text))
})

describe('hours form', () => {
  const session = (start: string, end: string, more: object = {}) => ({ weekday: 1, branchId: 'b', start, end, breaks: [], ...more })
  const lunch = (start: string, end: string) => ({ start, end, kind: 'LUNCH', label: '' })
  const problems = (sessions: object[], more: object = {}) => {
    const result = hoursSchema.safeParse({
      effectiveFrom: '2027-01-01', effectiveTo: '', note: '', consultationMinutes: '', bufferMinutes: '', slotIntervalMinutes: '', sessions, ...more,
    })
    return result.success ? [] : result.error.issues.map((i) => i.path.join('.'))
  }
  it('accepts several sessions with breaks, up to midnight', () =>
    expect(problems([session('10:00', '13:00', { breaks: [lunch('11:00', '11:30'), lunch('11:30', '11:45')] }), session('13:00', '00:00')])).toEqual([]))
  it('accepts a week without hours', () => expect(problems([])).toEqual([]))
  it('points at the wrong field', () => {
    expect(problems([session('10:00', '09:00')])).toEqual(['sessions.0.end'])
    expect(problems([session('10:00', '13:00'), session('12:00', '14:00')])).toEqual(['sessions.1.start'])
    expect(problems([session('10:00', '13:00'), session('12:00', '14:00', { weekday: 2 })])).toEqual([])
    expect(problems([session('10:00', '13:00', { breaks: [lunch('12:45', '13:15')] })])).toEqual(['sessions.0.breaks.0.start'])
    expect(problems([session('10:00', '13:00', { breaks: [lunch('11:00', '11:30'), lunch('11:15', '11:45')] })])).toEqual(['sessions.0.breaks.1.start'])
    expect(problems([], { effectiveTo: '2026-12-31' })).toEqual(['effectiveTo'])
    expect(problems([], { consultationMinutes: '2' })).toEqual(['consultationMinutes'])
  })
})

it('describes a calendar day in words', () => {
  const day: CalendarDay = {
    date: '2027-01-25', status: 'WORKING', override: { note: null }, leaves: [{ start: '12:00', end: '13:00' }], appointmentCount: 2, appointments: [],
    sessions: [{ start: '10:00', end: '13:00', branch: { id: 'b', name: 'Main' }, holiday: null, breaks: [] }],
  }
  expect(describeDay(day)).toBe('Working, 10:00 am to 1:00 pm, partly on leave, changed day, 2 appointments')
  expect(describeDay({ ...day, status: 'HOLIDAY', override: null, leaves: [], appointmentCount: 0 })).toBe('Holiday')
})

it('tells what a doctor does at one minute', () => {
  const day: CalendarDay = {
    date: '2027-01-25', status: 'WORKING', override: null, leaves: [{ start: '12:00', end: '13:00' }], appointmentCount: 1,
    sessions: [
      { start: '10:00', end: '14:00', branch: { id: 'b', name: 'Main' }, holiday: null, breaks: [{ start: '11:30', end: '11:45', kind: 'TEA', label: null }] },
      { start: '17:00', end: '20:00', branch: { id: 'b', name: 'Main' }, holiday: null, breaks: [] },
    ],
    appointments: [{ id: 'a', appointmentNumber: 'CL-20270125-0001', source: 'RECEPTIONIST', status: 'CONFIRMED', branchId: 'b', start: '10:30', end: '10:45' }],
  }
  const at = (h: number, m = 0) => describeMoment(momentAt(day, h * 60 + m))
  expect([at(9), at(10), at(10, 30), at(10, 45), at(11, 30), at(12), at(13), at(14), at(20)]).toEqual([
    'Starts at 10:00 am', 'Free until 10:30 am', 'Appointment until 10:45 am', 'Free until 11:30 am', 'On a break until 11:45 am', 'On leave until 1:00 pm',
    'Free until 2:00 pm', 'Starts at 5:00 pm', 'Finished for the day',
  ])
  expect(describeMoment(momentAt({ ...day, sessions: [], leaves: [], appointments: [], status: 'OFF' }, 600))).toBe('Day off')
})

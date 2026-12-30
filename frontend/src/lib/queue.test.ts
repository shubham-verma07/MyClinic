import { describe, expect, it } from 'vitest'
import { formatMinutes, queueStatusLabel } from './queue'

describe('queue helpers', () => {
  it('formats minutes clearly for patients and summaries', () => {
    expect(formatMinutes(null)).toBe('—')
    expect(formatMinutes(0)).toBe('0 min')
    expect(formatMinutes(25)).toBe('25 min')
    expect(formatMinutes(60)).toBe('1h')
    expect(formatMinutes(95)).toBe('1h 35m')
  })

  it('labels every queue lifecycle status cleanly', () => {
    expect(queueStatusLabel('WAITING')).toBe('Waiting')
    expect(queueStatusLabel('CALLED')).toBe('Called')
    expect(queueStatusLabel('IN_CONSULTATION')).toBe('In consultation')
    expect(queueStatusLabel('SKIPPED')).toBe('Skipped')
    expect(queueStatusLabel('COMPLETED')).toBe('Completed')
    expect(queueStatusLabel('CANCELLED')).toBe('Cancelled')
    expect(queueStatusLabel('NO_SHOW')).toBe('No-show')
  })
})

import { describe, expect, it } from 'vitest'
import {
  ALLOWED_VARIABLES,
  DELIVERY_STATUS_LABELS,
  formatEventLabel,
  formatQuietWindow,
} from './notifications'

describe('notifications lib', () => {
  it('lists the allow-listed non-clinical template variables', () => {
    expect(ALLOWED_VARIABLES).toEqual([
      'patient_name',
      'doctor_name',
      'clinic_name',
      'branch_name',
      'appointment_number',
      'appointment_date',
      'appointment_time',
      'clinic_address',
      'old_date',
      'old_time',
      'new_date',
      'new_time',
      'old_doctor_name',
      'new_doctor_name',
      'old_branch_name',
      'new_branch_name',
      'reason',
      'status',
      'cancelled_by',
      'reception_phone',
    ])
  })

  it('distinguishes queued, accepted, sent, delivered, read, and failed statuses', () => {
    expect(DELIVERY_STATUS_LABELS.ACCEPTED).toBe('Accepted')
    expect(DELIVERY_STATUS_LABELS.DELIVERED).toBe('Delivered')
    expect(DELIVERY_STATUS_LABELS.SENT).toBe('Sent')
    expect(DELIVERY_STATUS_LABELS.READ).toBe('Read')
    expect(DELIVERY_STATUS_LABELS.FAILED).toBe('Failed')
  })

  it('formats event types and quiet windows cleanly', () => {
    expect(formatEventLabel('calendar.conflict_detected')).toBe('Calendar conflict')
    expect(formatEventLabel('custom.event')).toBe('custom.event')
    expect(formatQuietWindow('21:00', '08:00')).toBe('21:00 – 08:00')
    expect(formatQuietWindow(null, null)).toBe('Disabled')
  })
})

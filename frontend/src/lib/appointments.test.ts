import { describe, expect, it } from 'vitest'
import {
  APPOINTMENT_SOURCE_LABELS,
  APPOINTMENT_STATUS_LABELS,
  APPOINTMENT_STATUS_TONES,
  canApproveAppointment,
  canManageAppointment,
  createIdempotencyKey,
  formatExpiryCountdown,
  getAllowedAppointmentActions,
} from './appointments'
import type { AppointmentSource, AppointmentStatus } from './types'

describe('appointment status and source metadata', () => {
  it('defines labels and tones for every appointment status', () => {
    const statuses: AppointmentStatus[] = [
      'PENDING_APPROVAL',
      'CONFIRMED',
      'REJECTED',
      'RESCHEDULE_REQUESTED',
      'CANCELLED',
      'COMPLETED',
      'NO_SHOW',
      'EXPIRED',
    ]
    for (const status of statuses) {
      expect(APPOINTMENT_STATUS_LABELS[status]).toBeTruthy()
      expect(['good', 'waiting', 'off', 'alert']).toContain(APPOINTMENT_STATUS_TONES[status])
    }
    expect(APPOINTMENT_STATUS_LABELS.PENDING_APPROVAL).toBe('Pending approval')
    expect(APPOINTMENT_STATUS_TONES.PENDING_APPROVAL).toBe('waiting')
    expect(APPOINTMENT_STATUS_TONES.CONFIRMED).toBe('good')
    expect(APPOINTMENT_STATUS_TONES.REJECTED).toBe('alert')
    expect(APPOINTMENT_STATUS_TONES.EXPIRED).toBe('off')
  })

  it('defines labels for every appointment source', () => {
    const sources: AppointmentSource[] = ['ADMIN', 'RECEPTIONIST', 'INTERNAL_API', 'WHATSAPP', 'ONLINE']
    for (const source of sources) {
      expect(APPOINTMENT_SOURCE_LABELS[source]).toBeTruthy()
    }
  })
})

describe('formatExpiryCountdown', () => {
  const base = Date.UTC(2026, 11, 28, 10, 0, 0)

  it('returns null when no expiry is set or invalid', () => {
    expect(formatExpiryCountdown(null, base)).toBeNull()
    expect(formatExpiryCountdown(undefined, base)).toBeNull()
    expect(formatExpiryCountdown('not-a-date', base)).toBeNull()
  })

  it('marks past or current timestamps as expired and urgent', () => {
    expect(formatExpiryCountdown(new Date(base).toISOString(), base)).toEqual({
      label: 'Expired',
      expired: true,
      urgent: true,
    })
    expect(formatExpiryCountdown(new Date(base - 5_000).toISOString(), base)).toEqual({
      label: 'Expired',
      expired: true,
      urgent: true,
    })
  })

  it('formats seconds, minutes, hours, and days', () => {
    expect(formatExpiryCountdown(new Date(base + 45_000).toISOString(), base)).toEqual({
      label: '45s left',
      expired: false,
      urgent: true,
    })
    expect(formatExpiryCountdown(new Date(base + 125_000).toISOString(), base)).toEqual({
      label: '2m 05s left',
      expired: false,
      urgent: true,
    })
    expect(formatExpiryCountdown(new Date(base + 10 * 60_000).toISOString(), base)).toEqual({
      label: '10m left',
      expired: false,
      urgent: false,
    })
    expect(formatExpiryCountdown(new Date(base + 2 * 3_600_000 + 15 * 60_000).toISOString(), base)).toEqual({
      label: '2h 15m left',
      expired: false,
      urgent: false,
    })
    expect(formatExpiryCountdown(new Date(base + 26 * 3_600_000).toISOString(), base)).toEqual({
      label: '1d 2h left',
      expired: false,
      urgent: false,
    })
  })
})

describe('canApproveAppointment and canManageAppointment', () => {
  it('follows the backend dual-role rule for DOCTOR + RECEPTIONIST without approvesAppointments', () => {
    const dualRole = {
      roles: ['DOCTOR', 'RECEPTIONIST'] as const,
      approvesAppointments: false,
      membershipId: 'm-doc-1',
    }
    expect(canApproveAppointment({ ...dualRole, appointmentDoctorMembershipId: 'm-doc-1' })).toBe(true)
    expect(canApproveAppointment({ ...dualRole, appointmentDoctorMembershipId: 'm-doc-2' })).toBe(false)
    expect(canApproveAppointment({ ...dualRole })).toBe(false)
  })

  it('allows CLINIC_ADMIN and RECEPTIONIST with approvesAppointments on any appointment', () => {
    expect(canApproveAppointment({
      roles: ['CLINIC_ADMIN'],
      approvesAppointments: false,
      membershipId: 'm-admin',
      appointmentDoctorMembershipId: 'm-doc-2',
    })).toBe(true)
    expect(canApproveAppointment({
      roles: ['RECEPTIONIST'],
      approvesAppointments: true,
      membershipId: 'm-rec',
      appointmentDoctorMembershipId: 'm-doc-2',
    })).toBe(true)
    expect(canApproveAppointment({
      roles: ['RECEPTIONIST'],
      approvesAppointments: false,
      membershipId: 'm-rec',
      appointmentDoctorMembershipId: 'm-doc-2',
    })).toBe(false)
  })

  it('allows doctors to manage only their own appointments', () => {
    const doctor = { roles: ['DOCTOR'] as const, approvesAppointments: false, membershipId: 'm-doc-1' }
    expect(canManageAppointment({ ...doctor, appointmentDoctorMembershipId: 'm-doc-1' })).toBe(true)
    expect(canManageAppointment({ ...doctor, appointmentDoctorMembershipId: 'm-doc-2' })).toBe(false)
    expect(canManageAppointment({ roles: ['RECEPTIONIST'], approvesAppointments: false, appointmentDoctorMembershipId: 'm-doc-2' })).toBe(true)
  })
})

describe('getAllowedAppointmentActions', () => {
  const now = Date.UTC(2026, 11, 28, 10, 0, 0)
  const futureStart = new Date(now + 60 * 60_000).toISOString()
  const pastStart = new Date(now - 10 * 60_000).toISOString()
  const futureExpiry = new Date(now + 10 * 60_000).toISOString()
  const pastExpiry = new Date(now - 1_000).toISOString()

  it('returns no actions for terminal statuses', () => {
    const admin = { roles: ['CLINIC_ADMIN'] as const, approvesAppointments: false }
    for (const status of ['REJECTED', 'CANCELLED', 'COMPLETED', 'NO_SHOW', 'EXPIRED'] as const) {
      expect(getAllowedAppointmentActions({ status }, admin, now)).toEqual([])
    }
  })

  it('gates PENDING_APPROVAL actions by approval right and expiry', () => {
    const dualRole = { roles: ['DOCTOR', 'RECEPTIONIST'] as const, approvesAppointments: false, membershipId: 'm-1' }
    expect(getAllowedAppointmentActions(
      { status: 'PENDING_APPROVAL', approvalExpiresAt: futureExpiry },
      { ...dualRole, appointmentDoctorMembershipId: 'm-1' },
      now,
    )).toEqual(['approve', 'reject', 'suggestAlternative', 'reschedule', 'cancel'])

    expect(getAllowedAppointmentActions(
      { status: 'PENDING_APPROVAL', approvalExpiresAt: futureExpiry },
      { ...dualRole, appointmentDoctorMembershipId: 'm-2' },
      now,
    )).toEqual(['reschedule', 'cancel'])

    expect(getAllowedAppointmentActions(
      { status: 'PENDING_APPROVAL', approvalExpiresAt: pastExpiry },
      { ...dualRole, appointmentDoctorMembershipId: 'm-1' },
      now,
    )).toEqual(['reject', 'suggestAlternative', 'reschedule', 'cancel'])
  })

  it('gates CONFIRMED complete/noShow until start time', () => {
    const admin = { roles: ['CLINIC_ADMIN'] as const, approvesAppointments: false }
    expect(getAllowedAppointmentActions({ status: 'CONFIRMED', startsAt: futureStart }, admin, now))
      .toEqual(['suggestAlternative', 'reschedule', 'cancel'])
    expect(getAllowedAppointmentActions({ status: 'CONFIRMED', startsAt: pastStart }, admin, now))
      .toEqual(['complete', 'noShow', 'suggestAlternative', 'reschedule', 'cancel'])
  })

  it('handles RESCHEDULE_REQUESTED based on approval right', () => {
    const recNoApprove = { roles: ['RECEPTIONIST'] as const, approvesAppointments: false, appointmentDoctorMembershipId: 'm-2' }
    const recApprove = { roles: ['RECEPTIONIST'] as const, approvesAppointments: true, appointmentDoctorMembershipId: 'm-2' }
    expect(getAllowedAppointmentActions({ status: 'RESCHEDULE_REQUESTED' }, recNoApprove, now)).toEqual(['reschedule', 'cancel'])
    expect(getAllowedAppointmentActions({ status: 'RESCHEDULE_REQUESTED' }, recApprove, now))
      .toEqual(['approveReschedule', 'reject', 'reschedule', 'cancel'])
  })
})

describe('createIdempotencyKey', () => {
  it('generates unique keys within 128 characters using randomUUID', () => {
    const a = createIdempotencyKey()
    const b = createIdempotencyKey()
    expect(a).not.toBe(b)
    expect(a.length).toBeGreaterThan(0)
    expect(a.length).toBeLessThanOrEqual(128)
  })

  it('falls back cleanly when crypto.randomUUID is unavailable', () => {
    const ownDescriptor = Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID')
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true })
    try {
      const key = createIdempotencyKey()
      expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
      expect(key.length).toBeLessThanOrEqual(128)
    } finally {
      if (ownDescriptor) Object.defineProperty(globalThis.crypto, 'randomUUID', ownDescriptor)
      else delete (globalThis.crypto as unknown as Record<string, unknown>).randomUUID
    }
  })
})

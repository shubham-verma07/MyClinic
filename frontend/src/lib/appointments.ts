import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { queryClient } from './session'
import type { AppointmentSource, AppointmentStatus, AppointmentSummary, Role } from './types'

export const APPOINTMENT_STATUSES = [
  'PENDING_APPROVAL',
  'CONFIRMED',
  'RESCHEDULE_REQUESTED',
  'COMPLETED',
  'NO_SHOW',
  'CANCELLED',
  'REJECTED',
  'EXPIRED',
] as const satisfies readonly AppointmentStatus[]

export const APPOINTMENT_STATUS_LABELS: Record<AppointmentStatus, string> = {
  PENDING_APPROVAL: 'Pending approval',
  CONFIRMED: 'Confirmed',
  RESCHEDULE_REQUESTED: 'Reschedule requested',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
  COMPLETED: 'Completed',
  NO_SHOW: 'No-show',
  EXPIRED: 'Expired',
}

/** Semantic StatusBadge tone for each appointment status (color + icon). */
export const APPOINTMENT_STATUS_TONES: Record<AppointmentStatus, 'good' | 'waiting' | 'off' | 'alert'> = {
  PENDING_APPROVAL: 'waiting',
  CONFIRMED: 'good',
  RESCHEDULE_REQUESTED: 'waiting',
  REJECTED: 'alert',
  CANCELLED: 'off',
  COMPLETED: 'good',
  NO_SHOW: 'alert',
  EXPIRED: 'off',
}

/** Tailwind chip classes using DocDin semantic tokens (never Warm Coral for small text). */
export const APPOINTMENT_STATUS_CHIP_TONES: Record<AppointmentStatus, string> = {
  PENDING_APPROVAL: 'bg-pending text-pending-foreground',
  CONFIRMED: 'bg-ok text-ok-foreground',
  RESCHEDULE_REQUESTED: 'bg-pending text-pending-foreground',
  REJECTED: 'bg-alert text-alert-foreground',
  CANCELLED: 'bg-secondary text-secondary-foreground',
  COMPLETED: 'bg-secondary text-secondary-foreground',
  NO_SHOW: 'bg-alert text-alert-foreground',
  EXPIRED: 'bg-muted text-muted-foreground',
}

export const APPOINTMENT_SOURCE_LABELS: Record<AppointmentSource, string> = {
  ADMIN: 'Admin',
  RECEPTIONIST: 'Reception',
  INTERNAL_API: 'Internal API',
  WHATSAPP: 'WhatsApp',
  ONLINE: 'Online',
  WALK_IN: 'Walk-in',
}

export interface ExpiryCountdown {
  label: string
  expired: boolean
  urgent: boolean
}

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
const URGENT_WINDOW_MS = 5 * MINUTE_MS

/** Formats remaining approval/reschedule window relative to `nowMs`. */
export function formatExpiryCountdown(expiresAt: string | null | undefined, nowMs = Date.now()): ExpiryCountdown | null {
  if (!expiresAt) return null
  const targetMs = new Date(expiresAt).getTime()
  if (Number.isNaN(targetMs)) return null
  const diffMs = targetMs - nowMs
  if (diffMs <= 0) return { label: 'Expired', expired: true, urgent: true }

  const urgent = diffMs <= URGENT_WINDOW_MS
  const totalSeconds = Math.ceil(diffMs / 1000)
  if (totalSeconds < 60) return { label: `${totalSeconds}s left`, expired: false, urgent }

  const totalMinutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (totalMinutes < 60) {
    if (urgent && seconds > 0) return { label: `${totalMinutes}m ${String(seconds).padStart(2, '0')}s left`, expired: false, urgent }
    return { label: `${totalMinutes}m left`, expired: false, urgent }
  }

  const totalHours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (totalHours < 24) {
    return { label: minutes > 0 ? `${totalHours}h ${minutes}m left` : `${totalHours}h left`, expired: false, urgent }
  }

  const days = Math.floor(totalHours / 24)
  const hours = totalHours % 24
  return { label: hours > 0 ? `${days}d ${hours}h left` : `${days}d left`, expired: false, urgent }
}

export type AppointmentAction =
  | 'approve'
  | 'reject'
  | 'suggestAlternative'
  | 'approveReschedule'
  | 'reschedule'
  | 'cancel'
  | 'complete'
  | 'noShow'

export interface AppointmentActor {
  roles: readonly Role[]
  approvesAppointments: boolean
  membershipId?: string
  /** Doctor's membershipId owning the appointment, when known. */
  appointmentDoctorMembershipId?: string
  /** Optional server-computed `canApprove` flag from GET /appointments responses. */
  canApprove?: boolean
}

/**
 * Mirrors backend `canApprove` in `appointment-visibility.ts`:
 * only CLINIC_ADMIN, RECEPTIONIST with `approvesAppointments`, or DOCTOR on their own appointment.
 * Dual-role `['DOCTOR', 'RECEPTIONIST']` without `approvesAppointments` cannot approve other doctors' appointments.
 */
export function canApproveAppointment(actor: AppointmentActor): boolean {
  if (actor.roles.includes('CLINIC_ADMIN')) return true
  if (actor.roles.includes('RECEPTIONIST') && actor.approvesAppointments) return true
  if (actor.appointmentDoctorMembershipId !== undefined) {
    return actor.roles.includes('DOCTOR')
      && actor.membershipId !== undefined
      && actor.appointmentDoctorMembershipId === actor.membershipId
  }
  if (actor.canApprove !== undefined) return actor.canApprove
  return false
}

/** Mirrors backend `canManage` in `appointment-visibility.ts`. */
export function canManageAppointment(actor: AppointmentActor): boolean {
  if (actor.roles.includes('CLINIC_ADMIN') || actor.roles.includes('RECEPTIONIST')) return true
  return actor.roles.includes('DOCTOR')
    && actor.membershipId !== undefined
    && actor.appointmentDoctorMembershipId === actor.membershipId
}

/** Allowed UI actions for an appointment given its current status, timestamps, and the acting staff member. */
export function getAllowedAppointmentActions(
  appointment: {
    status: AppointmentStatus
    startsAt?: string
    approvalExpiresAt?: string | null
    canApprove?: boolean
  },
  actor: AppointmentActor,
  nowMs = Date.now(),
): AppointmentAction[] {
  const approver = canApproveAppointment({ ...actor, canApprove: appointment.canApprove ?? actor.canApprove })
  const manager = canManageAppointment(actor)

  switch (appointment.status) {
    case 'PENDING_APPROVAL': {
      const expired = appointment.approvalExpiresAt
        ? new Date(appointment.approvalExpiresAt).getTime() <= nowMs
        : false
      const actions: AppointmentAction[] = []
      if (approver && !expired) actions.push('approve')
      if (approver) actions.push('reject', 'suggestAlternative')
      actions.push('reschedule', 'cancel')
      return actions
    }
    case 'CONFIRMED': {
      const started = appointment.startsAt ? new Date(appointment.startsAt).getTime() <= nowMs : true
      const actions: AppointmentAction[] = []
      if (manager && started) actions.push('complete', 'noShow')
      if (approver) actions.push('suggestAlternative')
      actions.push('reschedule', 'cancel')
      return actions
    }
    case 'RESCHEDULE_REQUESTED': {
      const actions: AppointmentAction[] = []
      if (approver) actions.push('approveReschedule', 'reject')
      actions.push('cancel')
      return actions
    }
    case 'REJECTED':
    case 'CANCELLED':
    case 'COMPLETED':
    case 'NO_SHOW':
    case 'EXPIRED':
      return []
  }
}

/** Generates a unique Idempotency-Key (UUID v4), with fallback outside secure contexts. */
export function createIdempotencyKey(): string {
  const cryptoObj = globalThis.crypto
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  }
  // RFC 4122 version 4 bits
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export const appointmentSummaryQuery = (clinicId: string, filters?: { doctorId?: string; branchId?: string }) => {
  const params = new URLSearchParams()
  if (filters?.doctorId) params.set('doctorId', filters.doctorId)
  if (filters?.branchId) params.set('branchId', filters.branchId)
  const qs = params.toString()
  return {
    queryKey: ['clinic', clinicId, 'appointments', 'summary', filters?.doctorId ?? '', filters?.branchId ?? ''],
    queryFn: () => api<AppointmentSummary>(`/appointments/summary${qs ? `?${qs}` : ''}`, { clinicId }),
  }
}

export function usePendingApprovalsCount(clinicId: string, enabled: boolean): number {
  const { data } = useQuery({
    ...appointmentSummaryQuery(clinicId),
    enabled,
    refetchInterval: 60_000,
  })
  return data?.approvablePendingApproval ?? data?.pendingApproval ?? 0
}

export async function invalidateAppointments(clinicId: string): Promise<void> {
  void queryClient.invalidateQueries({ queryKey: ['audit', clinicId] })
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'appointments'] }),
    queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'calendar'] }),
    queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'conflicts'] }),
    queryClient.invalidateQueries({ queryKey: ['clinic', clinicId, 'whatsapp'] }),
  ])
}

/** Keeps type-safe access to calendar duration helpers in one module. */
export const APPOINTMENT_DURATION_LIMITS = { min: 5, max: 240 } as const
export const HOURS_MS = { minute: MINUTE_MS, hour: HOUR_MS, day: DAY_MS } as const

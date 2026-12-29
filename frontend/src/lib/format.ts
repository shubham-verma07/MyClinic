import type { AuditEntry, Role, StaffStatus } from './types'

export const ROLE_LABELS: Record<Role, string> = { CLINIC_ADMIN: 'Clinic admin', DOCTOR: 'Doctor', RECEPTIONIST: 'Receptionist' }
export const STATUS_LABELS: Record<StaffStatus, string> = { INVITED: 'Invited', ACTIVE: 'Active', DISABLED: 'No access' }

export const listRoles = (roles: Role[]) => roles.map((r) => ROLE_LABELS[r]).join(', ')

export const formatDate = (iso: string, timeZone?: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone }).format(new Date(iso))
export const formatDateTime = (iso: string, timeZone?: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(iso))

export const formatClock = (iso: string, timeZone?: string) => new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone }).format(new Date(iso))

/** '+919876543210' as '+91 98765 43210'; other numbers and masked ones stay as they are */
export const formatPhone = (phone: string | null) => phone && phone.replace(/^(\+91)(\d{5})(\d{5})$/, '$1 $2 $3')

/** 'Dr. Asha Kulkarni' as 'AK' */
export const initials = (name: string) => name.replace(/^Dr\.?\s+/i, '').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()

/** Rough name for a browser, enough to recognize one's own devices. */
export function describeDevice(userAgent: string | null): string {
  const find = (names: Record<string, RegExp>) => Object.entries(names).find(([, re]) => re.test(userAgent ?? ''))?.[0]
  const browser = find({ Edge: /Edg/, Firefox: /Firefox/, Chrome: /Chrome|CriOS/, Safari: /Safari/ }) ?? 'Unknown browser'
  const system = find({ Android: /Android/, iPhone: /iPhone/, iPad: /iPad/, Windows: /Windows/, macOS: /Mac OS/, Linux: /Linux/ })
  return system ? `${browser} on ${system}` : browser
}

export const formatAddress = (a: { addressLine: string | null; city: string | null; state: string | null; postalCode: string | null }) =>
  [a.addressLine, a.city, [a.state, a.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ')

const FIELD_LABELS: Record<string, string> = {
  name: 'name', timezone: 'time zone', email: 'email', phone: 'phone', website: 'website', addressLine: 'address', city: 'city',
  state: 'state', postalCode: 'PIN code', isActive: 'open or closed', displayName: 'name', roles: 'roles', branchIds: 'branches',
  doctorProfile: 'doctor details', managesSchedules: 'schedule rights', approvesAppointments: 'appointment approval rights',
}

/** One audit entry as a sentence that follows the actor's name. */
export function describeAudit({ action, metadata: m }: Pick<AuditEntry, 'action' | 'metadata'>): string {
  const name = m.name ?? 'someone'
  const fields = m.fields?.length ? ` (${m.fields.map((f) => FIELD_LABELS[f] ?? f).join(', ')})` : ''
  switch (action) {
    case 'clinic.created': return 'added the clinic'
    case 'clinic.updated': return `changed the clinic profile${fields}`
    case 'clinic.suspended': return 'paused the clinic'
    case 'clinic.reactivated': return 'reactivated the clinic'
    case 'branch.created': return `added the branch ${name}`
    case 'branch.updated': return `changed the branch ${name}${fields}`
    case 'staff.invited': return `invited ${name}${m.roles ? ` as ${listRoles(m.roles)}` : ''}`
    case 'staff.invitation_renewed': return `made a new invitation link for ${name}`
    case 'staff.joined': return 'accepted the invitation'
    case 'staff.updated':
      return m.rolesBefore && m.rolesAfter && listRoles(m.rolesBefore) !== listRoles(m.rolesAfter)
        ? `changed ${name} from ${listRoles(m.rolesBefore)} to ${listRoles(m.rolesAfter)}`
        : `changed ${name}${fields}`
    case 'staff.disabled': return `removed access for ${name}`
    case 'staff.enabled': return `restored access for ${name}`
    case 'auth.login': return 'signed in'
    case 'auth.login_failed': return 'had a failed sign-in attempt'
    case 'auth.logout': return 'signed out'
    case 'auth.refresh_reuse_detected': return 'was signed out because an old session token was reused'
    case 'auth.password_changed': return 'changed their password'
    case 'auth.password_reset_issued': return `made a password reset link for ${name}`
    case 'auth.password_reset': return 'reset their password'
    case 'auth.password_reset_requested': return 'asked for a password reset link'
    case 'auth.email_verified': return 'confirmed their email address'
    case 'auth.mfa_enabled': return 'turned on two-step sign-in'
    case 'auth.mfa_disabled': return 'turned off two-step sign-in'
    case 'auth.mfa_failed': return 'entered a wrong sign-in code'
    case 'auth.recovery_code_used': return 'signed in with a recovery code'
    case 'auth.session_revoked': return 'signed out another device'
    case 'privacy.notice_published': return 'published a new privacy notice'
    case 'privacy.retention_changed': return 'changed how long patient records are kept'
    case 'patient.erasure_requested': return 'asked for a patient record to be erased'
    case 'patient.erasure_rejected': return 'refused to erase a patient record'
    case 'patient.erased': return 'erased a patient record'
    case 'patient.merged': return 'merged two patient records'
    case 'appointment.created': return 'booked an appointment'
    case 'appointment.approved': return 'approved an appointment'
    case 'appointment.rejected': return 'rejected an appointment'
    case 'appointment.expired': return 'expired an appointment request'
    case 'appointment.cancelled': return 'cancelled an appointment'
    case 'appointment.completed': return 'marked an appointment completed'
    case 'appointment.no_show': return 'marked an appointment as no-show'
    case 'appointment.reschedule_requested': return 'requested a reschedule'
    case 'appointment.rescheduled': return 'rescheduled an appointment'
    case 'appointment.reschedule_rejected': return 'declined a reschedule request'
    case 'appointment.reschedule_expired': return 'expired a reschedule request'
    case 'appointment.alternative_suggested': return 'suggested another time for an appointment'
    case 'doctor.activated': return `lets ${name} take appointments again`
    case 'doctor.deactivated': return `stopped new appointments for ${name}`
    case 'doctor.photo_changed': return `changed the picture of ${name}`
    case 'doctor.photo_removed': return `removed the picture of ${name}`
    case 'schedule.changed': return `set new weekly hours for ${name}`
    case 'schedule.requested': return `asked for other hours for ${name}`
    case 'schedule.approved': return `approved the hours ${name} asked for`
    case 'schedule.rejected': return `refused the hours ${name} asked for`
    case 'schedule.cancelled': return `withdrew hours of ${name}`
    case 'schedule.override_added': return `changed one day for ${name}`
    case 'schedule.break_added': return `added a break for ${name}`
    case 'schedule.break_changed': return `changed a break of ${name}`
    case 'schedule.break_removed': return `removed a break of ${name}`
    case 'leave.added': return `entered leave for ${name}`
    case 'leave.requested': return `asked for leave for ${name}`
    case 'leave.changed': return `changed leave of ${name}`
    case 'leave.approved': return `approved leave for ${name}`
    case 'leave.rejected': return `refused leave for ${name}`
    case 'leave.cancelled': return `cancelled leave of ${name}`
    case 'holiday.added': return `added the holiday ${name}`
    case 'holiday.changed': return `changed the holiday ${name}`
    case 'holiday.removed': return `deleted the holiday ${name}`
    case 'scheduling.rules_changed': return 'changed the scheduling rules'
    default: return action
  }
}

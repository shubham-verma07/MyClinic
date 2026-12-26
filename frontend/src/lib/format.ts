import type { AuditEntry, Role, StaffStatus } from './types'

export const ROLE_LABELS: Record<Role, string> = { CLINIC_ADMIN: 'Clinic admin', DOCTOR: 'Doctor', RECEPTIONIST: 'Receptionist' }
export const STATUS_LABELS: Record<StaffStatus, string> = { INVITED: 'Invited', ACTIVE: 'Active', DISABLED: 'No access' }

export const listRoles = (roles: Role[]) => roles.map((r) => ROLE_LABELS[r]).join(', ')

export const formatDate = (iso: string, timeZone?: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone }).format(new Date(iso))
export const formatDateTime = (iso: string, timeZone?: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(iso))

export const formatAddress = (a: { addressLine: string | null; city: string | null; state: string | null; postalCode: string | null }) =>
  [a.addressLine, a.city, [a.state, a.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ')

const FIELD_LABELS: Record<string, string> = {
  name: 'name', timezone: 'time zone', email: 'email', phone: 'phone', website: 'website', addressLine: 'address', city: 'city',
  state: 'state', postalCode: 'PIN code', isActive: 'open or closed', displayName: 'name', roles: 'roles', branchIds: 'branches',
  doctorProfile: 'doctor details',
}

/** One audit entry as a sentence that follows the actor's name. */
export function describeAudit({ action, metadata: m }: Pick<AuditEntry, 'action' | 'metadata'>): string {
  const name = m.name ?? 'someone'
  const fields = m.fields?.length ? ` (${m.fields.map((f) => FIELD_LABELS[f] ?? f).join(', ')})` : ''
  switch (action) {
    case 'clinic.created': return 'registered the clinic'
    case 'clinic.updated': return `changed the clinic profile${fields}`
    case 'clinic.suspended': return 'suspended the clinic'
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
    default: return action
  }
}

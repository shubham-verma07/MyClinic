export const ROLES = ['CLINIC_ADMIN', 'DOCTOR', 'RECEPTIONIST'] as const
export type Role = (typeof ROLES)[number]
export type ClinicStatus = 'ACTIVE' | 'SUSPENDED'
export type StaffStatus = 'INVITED' | 'ACTIVE' | 'DISABLED'
export type Permission =
  | 'clinic:read' | 'clinic:update' | 'branch:read' | 'branch:manage' | 'staff:read' | 'staff:manage' | 'audit:read'
  | 'patient:read' | 'patient:manage' | 'privacy:manage'

export interface ClinicAccess {
  id: string
  name: string
  slug: string
  status: ClinicStatus
  timezone: string
  roles: Role[]
  permissions: Permission[]
}

export interface Session {
  user: { id: string; email: string; fullName: string; isSuperAdmin: boolean; canVerifyEmail: boolean }
  mfa: { enabled: boolean; setupRequired: boolean }
  clinics: ClinicAccess[]
}

export interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export interface ClinicProfile {
  id: string
  name: string
  slug: string
  status: ClinicStatus
  timezone: string
  email: string | null
  phone: string | null
  website: string | null
  addressLine: string | null
  city: string | null
  state: string | null
  postalCode: string | null
  createdAt: string
}

export interface ClinicListItem extends ClinicProfile {
  branchCount: number
  staffCount: number
}

export interface ClinicAdmin {
  id: string
  displayName: string
  email: string
  status: StaffStatus
  joinedAt: string | null
  lastLoginAt: string | null
}

export interface ClinicDetail extends ClinicListItem {
  admins: ClinicAdmin[]
}

export interface Branch {
  id: string
  name: string
  phone: string | null
  addressLine: string | null
  city: string | null
  state: string | null
  postalCode: string | null
  isActive: boolean
  staffCount: number
}

export interface Staff {
  id: string
  displayName: string
  email: string
  phone: string | null
  roles: Role[]
  status: StaffStatus
  joinedAt: string | null
  branches: { id: string; name: string }[]
  doctorProfile: {
    specialization: string | null
    registrationNumber: string | null
    consultationMinutes: number
  } | null
}

export interface OneTimeLink {
  /** Only while the server has no e-mail provider. */
  url?: string
  expiresAt: string
  /** Address the link went to; null if sending failed. */
  emailedTo?: string | null
}

/** The second form is a sign-in that still needs a code. */
export type SignIn = { accessToken: string } | { mfaToken: string }

export interface DeviceSession {
  id: string
  ip: string | null
  userAgent: string | null
  createdAt: string
  isCurrent: boolean
}

export interface AuditEntry {
  id: string
  action: string
  actorType: 'USER' | 'PLATFORM' | 'SYSTEM'
  actorName: string | null
  metadata: { name?: string; fields?: string[]; roles?: Role[]; rolesBefore?: Role[]; rolesAfter?: Role[] }
  createdAt: string
  clinic?: { id: string; name: string } | null
}

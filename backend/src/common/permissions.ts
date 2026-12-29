import { ClinicRole } from '../generated/prisma/enums.js';

export const PERMISSIONS = [
  'clinic:read', 'clinic:update', 'branch:read', 'branch:manage',
  'staff:read', 'staff:manage', 'audit:read',
  'patient:read', 'patient:manage', 'patient:merge', 'privacy:manage',
  /** Doctors, schedules, holidays, calendar: everyone, but `doctor:read-all` decides whose. */
  'doctor:read', 'doctor:read-all', 'doctor:manage',
  /** Change any visible doctor's hours and leave. `schedule:request` covers one's own. */
  'schedule:manage', 'schedule:request', 'schedule:approve', 'holiday:manage',
  /** Appointments: `appointment:read-all` decides whose; doctors approve only their own in the service. */
  'appointment:read', 'appointment:read-all', 'appointment:create', 'appointment:approve', 'appointment:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Super Admin is deliberately absent: platform access does not grant access inside a clinic. */
const ROLE_PERMISSIONS: Record<ClinicRole, readonly Permission[]> = {
  CLINIC_ADMIN: PERMISSIONS,
  DOCTOR: [
    'clinic:read', 'branch:read', 'staff:read', 'patient:read', 'doctor:read', 'schedule:request',
    'appointment:read', 'appointment:approve',
  ],
  RECEPTIONIST: [
    'clinic:read', 'branch:read', 'staff:read', 'patient:read', 'patient:manage', 'doctor:read', 'doctor:read-all',
    'appointment:read', 'appointment:read-all', 'appointment:create', 'appointment:manage',
  ],
};

/** `managesSchedules` and `approvesAppointments` are granted to a single receptionist, on top of what their roles allow. */
export function permissionsFor(
  roles: readonly ClinicRole[],
  managesSchedules = false,
  approvesAppointments = false,
): Permission[] {
  return PERMISSIONS.filter((p) => roles.some((role) => ROLE_PERMISSIONS[role].includes(p))
    || (managesSchedules && p === 'schedule:manage' && roles.includes('RECEPTIONIST'))
    || (approvesAppointments && p === 'appointment:approve' && roles.includes('RECEPTIONIST')));
}

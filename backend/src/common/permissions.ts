import { ClinicRole } from '../generated/prisma/enums.js';

export const PERMISSIONS = [
  'clinic:read', 'clinic:update', 'branch:read', 'branch:manage',
  'staff:read', 'staff:manage', 'audit:read',
  'patient:read', 'patient:manage', 'privacy:manage',
  /** Doctors, schedules, holidays, calendar: everyone, but `doctor:read-all` decides whose. */
  'doctor:read', 'doctor:read-all', 'doctor:manage',
  /** Change any visible doctor's hours and leave. `schedule:request` covers one's own. */
  'schedule:manage', 'schedule:request', 'schedule:approve', 'holiday:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Super Admin is deliberately absent: platform access does not grant access inside a clinic. */
const ROLE_PERMISSIONS: Record<ClinicRole, readonly Permission[]> = {
  CLINIC_ADMIN: PERMISSIONS,
  DOCTOR: ['clinic:read', 'branch:read', 'staff:read', 'patient:read', 'doctor:read', 'schedule:request'],
  RECEPTIONIST: ['clinic:read', 'branch:read', 'staff:read', 'patient:read', 'patient:manage', 'doctor:read', 'doctor:read-all'],
};

/** `managesSchedules` is granted to a single person, on top of what their roles allow. */
export function permissionsFor(roles: readonly ClinicRole[], managesSchedules = false): Permission[] {
  return PERMISSIONS.filter((p) => roles.some((role) => ROLE_PERMISSIONS[role].includes(p))
    || (managesSchedules && p === 'schedule:manage' && roles.includes('RECEPTIONIST')));
}

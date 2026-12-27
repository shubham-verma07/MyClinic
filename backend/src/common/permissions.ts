import { ClinicRole } from '../generated/prisma/enums.js';

export const PERMISSIONS = [
  'clinic:read', 'clinic:update', 'branch:read', 'branch:manage',
  'staff:read', 'staff:manage', 'audit:read',
  'patient:read', 'patient:manage', 'privacy:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Super Admin is deliberately absent: platform access does not grant access inside a clinic. */
const ROLE_PERMISSIONS: Record<ClinicRole, readonly Permission[]> = {
  CLINIC_ADMIN: PERMISSIONS,
  DOCTOR: ['clinic:read', 'branch:read', 'staff:read', 'patient:read'],
  RECEPTIONIST: ['clinic:read', 'branch:read', 'staff:read', 'patient:read', 'patient:manage'],
};

export function permissionsFor(roles: readonly ClinicRole[]): Permission[] {
  return PERMISSIONS.filter((p) => roles.some((role) => ROLE_PERMISSIONS[role].includes(p)));
}

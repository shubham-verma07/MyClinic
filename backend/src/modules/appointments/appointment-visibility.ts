import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import type { Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { ClinicRole } from '../../generated/prisma/enums.js';

export interface AppointmentActorAccess {
  membershipId: string;
  roles: ClinicRole[];
  approvesAppointments: boolean;
  /** Undefined means all branches in the clinic. */
  branchIds?: string[];
}

/**
 * Loads role flags and branch scope once per request transaction.
 * Used for both visibility filtering and per-appointment approval checks so
 * dual-role ['DOCTOR', 'RECEPTIONIST'] memberships without approvesAppointments
 * cannot approve another doctor's appointments via role permission union.
 */
export async function actorAccessOf(tx: Tx, ctx: ClinicContext): Promise<AppointmentActorAccess> {
  const membership = await tx.membership.findFirst({
    where: { id: ctx.membershipId, tenantId: ctx.tenantId },
    select: {
      id: true,
      roles: true,
      approvesAppointments: true,
      branches: { select: { branchId: true } },
    },
  });
  if (!membership) throw AppError.forbidden('CLINIC_ACCESS_DENIED', 'You do not have access to this clinic.');
  const branchIds = membership.roles.includes('CLINIC_ADMIN')
    ? undefined
    : membership.roles.includes('RECEPTIONIST') && membership.branches.length > 0
      ? membership.branches.map((b) => b.branchId)
      : undefined;
  return {
    membershipId: membership.id,
    roles: membership.roles,
    approvesAppointments: membership.approvesAppointments,
    branchIds,
  };
}

/**
 * Prisma predicate restricting which appointments this caller may see:
 *   CLINIC_ADMIN   all
 *   RECEPTIONIST   assigned branches (or all if unassigned); plus own appointments if also DOCTOR
 *   DOCTOR         own appointments only
 */
export function appointmentScopeWhere(access: AppointmentActorAccess): Prisma.AppointmentWhereInput {
  if (access.roles.includes('CLINIC_ADMIN')) return {};
  if (access.roles.includes('RECEPTIONIST')) {
    if (!access.branchIds) return {};
    return {
      OR: [
        { doctorProfile: { membershipId: access.membershipId } },
        { branchId: { in: access.branchIds } },
      ],
    };
  }
  return { doctorProfile: { membershipId: access.membershipId } };
}

/** Returns true only when this actor may approve/reject an appointment belonging to `doctorMembershipId`. */
export function canApprove(access: AppointmentActorAccess, doctorMembershipId: string): boolean {
  return (
    access.roles.includes('CLINIC_ADMIN')
    || (access.roles.includes('RECEPTIONIST') && access.approvesAppointments)
    || (access.roles.includes('DOCTOR') && doctorMembershipId === access.membershipId)
  );
}

/** Returns true when this actor may mark an appointment belonging to `doctorMembershipId` completed or no-show. */
export function canManage(access: AppointmentActorAccess, doctorMembershipId: string): boolean {
  return (
    access.roles.includes('CLINIC_ADMIN')
    || access.roles.includes('RECEPTIONIST')
    || (access.roles.includes('DOCTOR') && doctorMembershipId === access.membershipId)
  );
}

/** Blocks branch-scoped receptionists from creating/releasing records outside their assigned branches. */
export function assertBranchAllowed(access: AppointmentActorAccess, branchId: string): void {
  if (access.roles.includes('CLINIC_ADMIN')) return;
  if (access.branchIds && !access.branchIds.includes(branchId)) {
    throw AppError.notFound('Branch');
  }
}

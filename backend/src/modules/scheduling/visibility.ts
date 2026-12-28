import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import type { Tx } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { DoctorSelfService } from '../../generated/prisma/enums.js';

export interface Visibility {
  where: Prisma.DoctorProfileWhereInput;
  /** Undefined: every branch */
  branchIds?: string[];
}

/**
 * Which doctors this person may see:
 *   clinic admins    all
 *   receptionists    those at their own branches; without an assigned branch they serve the whole clinic
 *   doctors          themselves
 * Everything else about a doctor hangs on this check, so other IDs simply do not exist for them.
 */
export async function visibilityOf(tx: Tx, ctx: ClinicContext): Promise<Visibility> {
  const { tenantId, membershipId, permissions } = ctx;
  const doctors: Prisma.DoctorProfileWhereInput = { tenantId, membership: { roles: { has: 'DOCTOR' } } };
  if (permissions.includes('doctor:manage')) return { where: doctors };
  if (!permissions.includes('doctor:read-all')) return { where: { AND: [doctors, { membershipId }] } };
  const own = await tx.membershipBranch.findMany({ where: { tenantId, membershipId }, select: { branchId: true } });
  if (own.length === 0) return { where: doctors };
  const branchIds = own.map((b) => b.branchId);
  return {
    branchIds,
    where: { AND: [doctors, { OR: [{ membershipId }, { membership: { branches: { some: { branchId: { in: branchIds } } } } }] }] },
  };
}

const doctorSelect = {
  id: true, membershipId: true, isActive: true, consultationMinutes: true, bufferMinutes: true, slotIntervalMinutes: true,
  membership: { select: { displayName: true, userId: true, branches: { select: { branchId: true, branch: { select: { isActive: true } } } } } },
} satisfies Prisma.DoctorProfileSelect;
export type VisibleDoctor = Prisma.DoctorProfileGetPayload<{ select: typeof doctorSelect }>;

export async function findDoctor(tx: Tx, ctx: ClinicContext, id: string): Promise<VisibleDoctor> {
  const { where } = await visibilityOf(tx, ctx);
  const doctor = await tx.doctorProfile.findFirst({ where: { AND: [where, { id }] }, select: doctorSelect });
  if (!doctor) throw AppError.notFound('Doctor');
  return doctor;
}

/** Limits a requested branch to what the person may see. */
export function chooseBranches(visibility: Visibility, branchId?: string): string[] | undefined {
  if (!branchId) return visibility.branchIds;
  if (visibility.branchIds && !visibility.branchIds.includes(branchId)) throw AppError.notFound('Branch');
  return [branchId];
}

/**
 * How far a change by this person goes: 'DIRECT' takes effect at once, 'APPROVAL' becomes a request.
 * `rule` is the clinic's setting for doctors who change their own time.
 */
export function changeRight(ctx: ClinicContext, doctor: { membershipId: string }, rule: DoctorSelfService): 'DIRECT' | 'APPROVAL' {
  if (ctx.permissions.includes('schedule:manage')) return 'DIRECT';
  if (doctor.membershipId !== ctx.membershipId || rule === 'NONE') {
    throw AppError.forbidden('ASK_ADMIN', 'Your clinic admin makes these changes. Ask them.');
  }
  return rule;
}

export const seesDetails = (ctx: ClinicContext, doctor: { membershipId: string }): boolean =>
  ctx.permissions.includes('schedule:manage') || doctor.membershipId === ctx.membershipId;

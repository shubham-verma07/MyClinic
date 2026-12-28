import { AppError } from '../../common/errors.js';
import type { Tx } from '../../database/db.service.js';
import { scheduleProblems } from '../scheduling/engine.js';
import { todayOf } from '../scheduling/rules.js';
import { settingsOf } from '../scheduling/settings.js';
import { toDate } from '../scheduling/time.js';
import type { DoctorProfileDto } from './staff.dto.js';

/** Used by the staff list and by doctor management: one place for the rules both must keep. */
export async function setBranches(tx: Tx, tenantId: string, membershipId: string, branchIds: string[]): Promise<void> {
  const known = await tx.branch.count({ where: { tenantId, id: { in: branchIds } } });
  if (known !== branchIds.length) throw AppError.badRequest('UNKNOWN_BRANCH', 'One of the selected branches does not exist.');
  await assertNotScheduledElsewhere(tx, tenantId, membershipId, branchIds);
  await tx.membershipBranch.deleteMany({ where: { tenantId, membershipId } });
  await tx.membershipBranch.createMany({ data: branchIds.map((branchId) => ({ tenantId, membershipId, branchId })) });
}

/** A doctor cannot leave a branch at which current or planned hours still place them. */
async function assertNotScheduledElsewhere(tx: Tx, tenantId: string, membershipId: string, branchIds: string[]): Promise<void> {
  // Locked, because a schedule change checks the branches in the other direction
  const [doctor] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM doctor_profiles WHERE tenant_id = ${tenantId}::uuid AND membership_id = ${membershipId}::uuid FOR UPDATE`;
  if (!doctor) return;
  const today = await todayOf(tx, tenantId);
  const schedules = await tx.doctorSchedule.findMany({
    where: {
      tenantId, doctorProfileId: doctor.id, status: { in: ['PENDING', 'APPROVED'] },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: toDate(today) } }],
    },
    orderBy: [{ effectiveFrom: 'desc' }, { decidedAt: 'desc' }],
    include: { sessions: { select: { branchId: true, branch: { select: { name: true } } } } },
  });
  // The open-ended week in force replaced every one that started before it
  const standing = schedules.findIndex((s) => s.kind === 'WEEKLY' && s.status === 'APPROVED' && !s.effectiveTo && s.effectiveFrom <= toDate(today));
  const relevant = schedules.filter((s, i) => standing < 0 || i <= standing || s.kind === 'OVERRIDE' || s.status === 'PENDING');
  const missing = relevant.flatMap((s) => s.sessions).find((s) => !branchIds.includes(s.branchId));
  if (missing) {
    throw AppError.conflict('BRANCH_IN_SCHEDULE', `The doctor's working hours still include ${missing.branch.name}. Change the hours first.`);
  }
}

export async function saveDoctorProfile(tx: Tx, tenantId: string, membershipId: string, dto: DoctorProfileDto = {}): Promise<void> {
  const where = { tenantId_membershipId: { tenantId, membershipId } };
  const before = await tx.doctorProfile.findUnique({ where });
  if (dto.registrationNumber && dto.registrationNumber !== before?.registrationNumber) {
    await assertRegistrationFree(tx, tenantId, membershipId, dto.registrationNumber);
  }
  const problems = scheduleProblems([], {
    consultationMinutes: dto.consultationMinutes ?? before?.consultationMinutes ?? 15,
    bufferMinutes: dto.bufferMinutes ?? before?.bufferMinutes ?? 0,
    slotIntervalMinutes: dto.slotIntervalMinutes === undefined ? before?.slotIntervalMinutes ?? null : dto.slotIntervalMinutes,
  });
  if (problems.length > 0) throw AppError.badRequest('INVALID_INTERVAL', problems[0]);
  await tx.doctorProfile.upsert({ where, create: { ...dto, tenantId, membershipId }, update: { ...dto } });
}

async function assertRegistrationFree(tx: Tx, tenantId: string, membershipId: string, number: string): Promise<void> {
  if ((await settingsOf(tx, tenantId)).allowDuplicateRegistration) return;
  // Two requests with the same number take turns
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${number.toLowerCase()}`}, 0))`;
  const taken = await tx.doctorProfile.findFirst({
    where: { tenantId, membershipId: { not: membershipId }, registrationNumber: { equals: number, mode: 'insensitive' } },
    select: { membership: { select: { displayName: true } } },
  });
  if (taken) {
    throw AppError.conflict('REGISTRATION_TAKEN', `${taken.membership.displayName} already has this registration number.`);
  }
}

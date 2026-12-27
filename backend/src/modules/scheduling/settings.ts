import type { Tx } from '../../database/db.service.js';
import type { DoctorSelfService } from '../../generated/prisma/enums.js';

export interface SchedulingRules {
  doctorLeave: DoctorSelfService;
  doctorSchedule: DoctorSelfService;
  halfDayMinute: number;
  allowDuplicateRegistration: boolean;
}

/** Same values as the column defaults: a clinic has no row until it changes something. */
const DEFAULTS: SchedulingRules = { doctorLeave: 'APPROVAL', doctorSchedule: 'APPROVAL', halfDayMinute: 13 * 60, allowDuplicateRegistration: false };

export async function settingsOf(tx: Tx, tenantId: string): Promise<SchedulingRules> {
  const row = await tx.schedulingSettings.findUnique({
    where: { tenantId }, select: { doctorLeave: true, doctorSchedule: true, halfDayMinute: true, allowDuplicateRegistration: true },
  });
  return row ?? DEFAULTS;
}

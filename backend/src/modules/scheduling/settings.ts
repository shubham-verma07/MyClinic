import type { Tx } from '../../database/db.service.js';
import type { DoctorSelfService } from '../../generated/prisma/enums.js';

export interface AppointmentTypeRule {
  code: string;
  label: string;
  durationMinutes: number;
}

export interface SchedulingRules {
  doctorLeave: DoctorSelfService;
  doctorSchedule: DoctorSelfService;
  halfDayMinute: number;
  allowDuplicateRegistration: boolean;
  approvalExpiryMinutes: number;
  reschedulePolicy: DoctorSelfService;
  maxReschedulesPerAppointment: number;
  patientCancelCutoffMinutes: number;
  requireApprovalForStaff: boolean;
  requireApprovalForExternal: boolean;
  appointmentTypes: AppointmentTypeRule[];
}

/** Same values as the column defaults: a clinic has no row until it changes something. */
const DEFAULTS: SchedulingRules = {
  doctorLeave: 'APPROVAL',
  doctorSchedule: 'APPROVAL',
  halfDayMinute: 13 * 60,
  allowDuplicateRegistration: false,
  approvalExpiryMinutes: 15,
  reschedulePolicy: 'APPROVAL',
  maxReschedulesPerAppointment: 3,
  patientCancelCutoffMinutes: 60,
  requireApprovalForStaff: true,
  requireApprovalForExternal: true,
  appointmentTypes: [],
};

function parseAppointmentTypes(raw: unknown): AppointmentTypeRule[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is AppointmentTypeRule =>
    typeof item === 'object' && item !== null
    && typeof (item as AppointmentTypeRule).code === 'string'
    && typeof (item as AppointmentTypeRule).label === 'string'
    && typeof (item as AppointmentTypeRule).durationMinutes === 'number',
  );
}

export async function settingsOf(tx: Tx, tenantId: string): Promise<SchedulingRules> {
  const row = await tx.schedulingSettings.findUnique({
    where: { tenantId },
    select: {
      doctorLeave: true,
      doctorSchedule: true,
      halfDayMinute: true,
      allowDuplicateRegistration: true,
      approvalExpiryMinutes: true,
      reschedulePolicy: true,
      maxReschedulesPerAppointment: true,
      patientCancelCutoffMinutes: true,
      requireApprovalForStaff: true,
      requireApprovalForExternal: true,
      appointmentTypes: true,
    },
  });
  return row ? { ...row, appointmentTypes: parseAppointmentTypes(row.appointmentTypes) } : { ...DEFAULTS, appointmentTypes: [] };
}

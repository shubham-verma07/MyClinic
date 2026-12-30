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
  requireCancelReason: boolean;
  requireApprovalForStaff: boolean;
  requireApprovalForExternal: boolean;
  waitlistOfferExpiryMinutes: number;
  walkInDailyCapacityPerDoctor: number;
  earlyCheckInMinutes: number;
  lateGraceMinutes: number;
  selfCheckInEnabled: boolean;
  noShowGraceMinutes: number;
  autoNotifyWaitlist: boolean;
  queuePriorityFirst: boolean;
  feedbackEnabled: boolean;
  feedbackDelayMinutes: number;
  feedbackReminderDelayHours: number;
  feedbackMaxReminders: number;
  alternativeSearchDays: number;
  substitutionRequirePatientApproval: boolean;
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
  requireCancelReason: false,
  requireApprovalForStaff: true,
  requireApprovalForExternal: true,
  waitlistOfferExpiryMinutes: 15,
  walkInDailyCapacityPerDoctor: 20,
  earlyCheckInMinutes: 30,
  lateGraceMinutes: 15,
  selfCheckInEnabled: false,
  noShowGraceMinutes: 15,
  autoNotifyWaitlist: true,
  queuePriorityFirst: true,
  feedbackEnabled: true,
  feedbackDelayMinutes: 30,
  feedbackReminderDelayHours: 24,
  feedbackMaxReminders: 1,
  alternativeSearchDays: 7,
  substitutionRequirePatientApproval: true,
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
      requireCancelReason: true,
      requireApprovalForStaff: true,
      requireApprovalForExternal: true,
      waitlistOfferExpiryMinutes: true,
      walkInDailyCapacityPerDoctor: true,
      earlyCheckInMinutes: true,
      lateGraceMinutes: true,
      selfCheckInEnabled: true,
      noShowGraceMinutes: true,
      autoNotifyWaitlist: true,
      queuePriorityFirst: true,
      feedbackEnabled: true,
      feedbackDelayMinutes: true,
      feedbackReminderDelayHours: true,
      feedbackMaxReminders: true,
      alternativeSearchDays: true,
      substitutionRequirePatientApproval: true,
      appointmentTypes: true,
    },
  });
  return row ? { ...row, appointmentTypes: parseAppointmentTypes(row.appointmentTypes) } : { ...DEFAULTS, appointmentTypes: [] };
}

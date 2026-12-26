/**
 * Phase 2 boundary: one Google Calendar account per doctor, per clinic.
 *
 * Storage: `google_calendar_accounts`, linked to `doctor_profiles`. A doctor who works
 * at two clinics has two profiles and so can connect a different calendar for each.
 */
export const DOCTOR_CALENDAR = Symbol('DOCTOR_CALENDAR');

export interface DoctorCalendar {
  busyPeriods(query: { tenantId: string; doctorProfileId: string; from: Date; to: Date }): Promise<{ from: Date; to: Date }[]>;
  upsertEvent(event: {
    tenantId: string;
    doctorProfileId: string;
    appointmentId: string;
    title: string;
    startsAt: Date;
    endsAt: Date;
  }): Promise<{ googleEventId: string }>;
  deleteEvent(ref: { tenantId: string; doctorProfileId: string; googleEventId: string }): Promise<void>;
}

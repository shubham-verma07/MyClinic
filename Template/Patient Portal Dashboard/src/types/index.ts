export type UserRole = 'clinician' | 'administrator' | 'patient';

export type ViewMode = 'dashboard' | 'patients' | 'appointments' | 'health-tracker' | 'messages';

export type PatientTabMode = 'overview' | 'medications' | 'vitals' | 'appointments' | 'documents' | 'reminders' | 'notes';

export interface NavigationContext {
  targetTab?: PatientTabMode;
  selectedPatientId?: string;
  showAppointmentModal?: boolean;
}

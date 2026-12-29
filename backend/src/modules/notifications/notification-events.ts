import type { NotificationChannel, NotificationSeverity, ReminderKind } from '../../generated/prisma/enums.js';

export const NOTIFICATION_EVENT_TYPES = [
  'appointment.requested',
  'appointment.pending_approval',
  'appointment.confirmed',
  'appointment.rejected',
  'appointment.rescheduled',
  'appointment.cancelled',
  'appointment.expired',
  'appointment.completed',
  'appointment.no_show',
  'appointment.reminder_24h',
  'appointment.reminder_2h',
  'appointment.reminder_custom',
  'doctor.schedule_changed',
  'doctor.leave_approved',
  'doctor.leave_rejected',
  'calendar.sync_failed',
  'calendar.conflict_detected',
  'clinic.security_alert',
] as const;

export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];

/** Canonical mapping for legacy Phase 3 outbox event names. */
export function normalizeNotificationEventType(eventType: string): NotificationEventType | null {
  if ((NOTIFICATION_EVENT_TYPES as readonly string[]).includes(eventType)) {
    return eventType as NotificationEventType;
  }
  switch (eventType) {
    case 'appointment.created':
      return 'appointment.requested';
    case 'appointment.approved':
      return 'appointment.confirmed';
    default:
      return null;
  }
}

export const ALLOWED_TEMPLATE_VARIABLES = [
  'patient_name',
  'doctor_name',
  'clinic_name',
  'branch_name',
  'appointment_number',
  'appointment_date',
  'appointment_time',
  'clinic_address',
] as const;

export type TemplateVariableKey = (typeof ALLOWED_TEMPLATE_VARIABLES)[number];
export type TemplateVariableMap = Partial<Record<TemplateVariableKey, string>>;

/** Non-executable predefined automation actions. */
export type AutomationAction =
  | { type: 'notify_patient'; channels: NotificationChannel[]; templateCode?: string }
  | { type: 'notify_doctor'; severity?: NotificationSeverity; title?: string; body?: string }
  | { type: 'notify_admins'; severity?: NotificationSeverity; title?: string; body?: string; channels?: NotificationChannel[] }
  | { type: 'notify_receptionists'; severity?: NotificationSeverity; title?: string; body?: string }
  | { type: 'schedule_reminders'; reminders: { kind: ReminderKind; offsetMinutes: number; channels: NotificationChannel[]; templateCode?: string }[] }
  | { type: 'cancel_reminders'; reason: string };

/** Declarative condition predicate (no code execution). */
export interface AutomationConditions {
  sources?: string[];
  appointmentTypes?: string[];
  branchIds?: string[];
  statuses?: string[];
}

export interface DefaultRuleSeed {
  code: string;
  name: string;
  description: string;
  eventType: NotificationEventType;
  enabled: boolean;
  channels: NotificationChannel[];
  templateCode: string | null;
  reminderOffsetMinutes?: number;
  conditions: AutomationConditions;
  actions: AutomationAction[];
}

export interface DefaultTemplateSeed {
  channel: NotificationChannel;
  eventType: NotificationEventType;
  code: string;
  name: string;
  language: string;
  subject?: string;
  bodyText: string;
  bodyHtml?: string;
  whatsappTemplateName?: string;
  approvalStatus: 'DRAFT' | 'APPROVED';
}

export const DEFAULT_AUTOMATION_RULES: readonly DefaultRuleSeed[] = [
  {
    code: 'appt_confirmed',
    name: 'Appointment confirmed',
    description: 'Send patient confirmation, alert assigned doctor, and schedule 24h & 2h reminders.',
    eventType: 'appointment.confirmed',
    enabled: true,
    channels: ['WHATSAPP', 'EMAIL', 'SMS', 'IN_APP'],
    templateCode: 'appointment_confirmed',
    conditions: {},
    actions: [
      { type: 'notify_patient', channels: ['WHATSAPP', 'EMAIL', 'SMS'], templateCode: 'appointment_confirmed' },
      { type: 'notify_doctor', severity: 'INFO', title: 'Appointment confirmed' },
      {
        type: 'schedule_reminders',
        reminders: [
          { kind: 'H24', offsetMinutes: 24 * 60, channels: ['WHATSAPP', 'EMAIL', 'SMS'], templateCode: 'appointment_reminder_24h' },
          { kind: 'H2', offsetMinutes: 2 * 60, channels: ['WHATSAPP', 'EMAIL', 'SMS'], templateCode: 'appointment_reminder_2h' },
        ],
      },
    ],
  },
  {
    code: 'appt_pending_approval',
    name: 'Pending approval alert',
    description: 'Alert doctor and clinic staff when an appointment needs approval.',
    eventType: 'appointment.pending_approval',
    enabled: true,
    channels: ['IN_APP'],
    templateCode: null,
    conditions: {},
    actions: [
      { type: 'notify_doctor', severity: 'INFO', title: 'Appointment awaiting approval' },
      { type: 'notify_receptionists', severity: 'INFO', title: 'Appointment awaiting approval' },
      { type: 'notify_admins', severity: 'INFO', title: 'Appointment awaiting approval' },
    ],
  },
  {
    code: 'appt_rejected',
    name: 'Appointment rejected',
    description: 'Cancel pending reminders and notify patient and doctor.',
    eventType: 'appointment.rejected',
    enabled: true,
    channels: ['WHATSAPP', 'EMAIL', 'SMS', 'IN_APP'],
    templateCode: 'appointment_rejected',
    conditions: {},
    actions: [
      { type: 'cancel_reminders', reason: 'Appointment rejected' },
      { type: 'notify_patient', channels: ['WHATSAPP', 'EMAIL', 'SMS'], templateCode: 'appointment_rejected' },
      { type: 'notify_doctor', severity: 'INFO', title: 'Appointment rejected' },
    ],
  },
  {
    code: 'appt_rescheduled',
    name: 'Appointment rescheduled',
    description: 'Cancel old reminders, send updated appointment details, and schedule new reminders.',
    eventType: 'appointment.rescheduled',
    enabled: true,
    channels: ['WHATSAPP', 'EMAIL', 'SMS', 'IN_APP'],
    templateCode: 'appointment_rescheduled',
    conditions: {},
    actions: [
      { type: 'cancel_reminders', reason: 'Appointment rescheduled' },
      { type: 'notify_patient', channels: ['WHATSAPP', 'EMAIL', 'SMS'], templateCode: 'appointment_rescheduled' },
      { type: 'notify_doctor', severity: 'INFO', title: 'Appointment rescheduled' },
      {
        type: 'schedule_reminders',
        reminders: [
          { kind: 'H24', offsetMinutes: 24 * 60, channels: ['WHATSAPP', 'EMAIL', 'SMS'], templateCode: 'appointment_reminder_24h' },
          { kind: 'H2', offsetMinutes: 2 * 60, channels: ['WHATSAPP', 'EMAIL', 'SMS'], templateCode: 'appointment_reminder_2h' },
        ],
      },
    ],
  },
  {
    code: 'appt_cancelled',
    name: 'Appointment cancelled',
    description: 'Cancel pending reminders and notify patient and assigned doctor.',
    eventType: 'appointment.cancelled',
    enabled: true,
    channels: ['WHATSAPP', 'EMAIL', 'SMS', 'IN_APP'],
    templateCode: 'appointment_cancelled',
    conditions: {},
    actions: [
      { type: 'cancel_reminders', reason: 'Appointment cancelled' },
      { type: 'notify_patient', channels: ['WHATSAPP', 'EMAIL', 'SMS'], templateCode: 'appointment_cancelled' },
      { type: 'notify_doctor', severity: 'WARNING', title: 'Appointment cancelled' },
    ],
  },
  {
    code: 'appt_expired',
    name: 'Appointment expired',
    description: 'Cancel pending reminders and alert doctor and staff.',
    eventType: 'appointment.expired',
    enabled: true,
    channels: ['IN_APP'],
    templateCode: null,
    conditions: {},
    actions: [
      { type: 'cancel_reminders', reason: 'Appointment expired' },
      { type: 'notify_doctor', severity: 'WARNING', title: 'Appointment approval expired' },
      { type: 'notify_receptionists', severity: 'WARNING', title: 'Appointment approval expired' },
    ],
  },
  {
    code: 'appt_completed_feedback',
    name: 'Post-visit feedback request',
    description: 'Optional email sent after an appointment is completed (disabled by default).',
    eventType: 'appointment.completed',
    enabled: false,
    channels: ['EMAIL'],
    templateCode: 'appointment_feedback',
    conditions: {},
    actions: [
      { type: 'notify_patient', channels: ['EMAIL'], templateCode: 'appointment_feedback' },
    ],
  },
  {
    code: 'appt_no_show',
    name: 'Appointment no-show alert',
    description: 'Cancel any remaining reminders and alert doctor and reception.',
    eventType: 'appointment.no_show',
    enabled: true,
    channels: ['IN_APP'],
    templateCode: null,
    conditions: {},
    actions: [
      { type: 'cancel_reminders', reason: 'Appointment marked no-show' },
      { type: 'notify_doctor', severity: 'INFO', title: 'Appointment marked no-show' },
      { type: 'notify_receptionists', severity: 'INFO', title: 'Appointment marked no-show' },
    ],
  },
  {
    code: 'doctor_schedule_changed',
    name: 'Doctor schedule changed',
    description: 'Alert affected doctor when working hours or breaks change.',
    eventType: 'doctor.schedule_changed',
    enabled: true,
    channels: ['IN_APP'],
    templateCode: null,
    conditions: {},
    actions: [{ type: 'notify_doctor', severity: 'INFO', title: 'Schedule updated' }],
  },
  {
    code: 'doctor_leave_approved',
    name: 'Doctor leave approved',
    description: 'Notify doctor when a leave request is approved.',
    eventType: 'doctor.leave_approved',
    enabled: true,
    channels: ['IN_APP'],
    templateCode: null,
    conditions: {},
    actions: [{ type: 'notify_doctor', severity: 'INFO', title: 'Leave approved' }],
  },
  {
    code: 'doctor_leave_rejected',
    name: 'Doctor leave rejected',
    description: 'Notify doctor when a leave request is rejected.',
    eventType: 'doctor.leave_rejected',
    enabled: true,
    channels: ['IN_APP'],
    templateCode: null,
    conditions: {},
    actions: [{ type: 'notify_doctor', severity: 'WARNING', title: 'Leave rejected' }],
  },
  {
    code: 'calendar_conflict_detected',
    name: 'Calendar conflict alert',
    description: 'Notify affected doctor and clinic admins when an external Google event overlaps an appointment.',
    eventType: 'calendar.conflict_detected',
    enabled: true,
    channels: ['IN_APP'],
    templateCode: null,
    conditions: {},
    actions: [
      { type: 'notify_doctor', severity: 'ALERT', title: 'Calendar conflict detected' },
      { type: 'notify_admins', severity: 'ALERT', title: 'Calendar conflict detected' },
    ],
  },
  {
    code: 'calendar_sync_failed',
    name: 'Calendar sync failure alert',
    description: 'Notify affected doctor and clinic admins after terminal Google Calendar sync failure.',
    eventType: 'calendar.sync_failed',
    enabled: true,
    channels: ['IN_APP'],
    templateCode: null,
    conditions: {},
    actions: [
      { type: 'notify_doctor', severity: 'WARNING', title: 'Google Calendar sync failed' },
      { type: 'notify_admins', severity: 'WARNING', title: 'Google Calendar sync failed' },
    ],
  },
  {
    code: 'clinic_security_alert',
    name: 'Clinic security alert',
    description: 'Alert clinic admins on sensitive security events.',
    eventType: 'clinic.security_alert',
    enabled: true,
    channels: ['IN_APP', 'EMAIL'],
    templateCode: null,
    conditions: {},
    actions: [{ type: 'notify_admins', severity: 'ALERT', title: 'Security alert', channels: ['IN_APP', 'EMAIL'] }],
  },
];

// No clinical details, diagnosis, or prescriptions in any default template.
export const DEFAULT_NOTIFICATION_TEMPLATES: readonly DefaultTemplateSeed[] = [
  // Email templates (clinic-controlled, APPROVED immediately).
  {
    channel: 'EMAIL',
    eventType: 'appointment.confirmed',
    code: 'appointment_confirmed',
    name: 'Appointment confirmed (Email)',
    language: 'en',
    subject: 'Appointment confirmed: {{appointment_number}} at {{clinic_name}}',
    bodyText: 'Hello {{patient_name}}, your appointment ({{appointment_number}}) with {{doctor_name}} at {{clinic_name}} ({{branch_name}}) is confirmed for {{appointment_date}} at {{appointment_time}}. Address: {{clinic_address}}.',
    approvalStatus: 'APPROVED',
  },
  {
    channel: 'EMAIL',
    eventType: 'appointment.rejected',
    code: 'appointment_rejected',
    name: 'Appointment not confirmed (Email)',
    language: 'en',
    subject: 'Update on appointment {{appointment_number}} at {{clinic_name}}',
    bodyText: 'Hello {{patient_name}}, your appointment request ({{appointment_number}}) with {{doctor_name}} at {{clinic_name}} ({{branch_name}}) for {{appointment_date}} at {{appointment_time}} could not be confirmed. Please contact the clinic desk to pick another time.',
    approvalStatus: 'APPROVED',
  },
  {
    channel: 'EMAIL',
    eventType: 'appointment.rescheduled',
    code: 'appointment_rescheduled',
    name: 'Appointment rescheduled (Email)',
    language: 'en',
    subject: 'Appointment rescheduled: {{appointment_number}}',
    bodyText: 'Hello {{patient_name}}, your appointment ({{appointment_number}}) with {{doctor_name}} at {{clinic_name}} ({{branch_name}}) is now scheduled for {{appointment_date}} at {{appointment_time}}. Address: {{clinic_address}}.',
    approvalStatus: 'APPROVED',
  },
  {
    channel: 'EMAIL',
    eventType: 'appointment.cancelled',
    code: 'appointment_cancelled',
    name: 'Appointment cancelled (Email)',
    language: 'en',
    subject: 'Appointment cancelled: {{appointment_number}}',
    bodyText: 'Hello {{patient_name}}, your appointment ({{appointment_number}}) with {{doctor_name}} at {{clinic_name}} ({{branch_name}}) scheduled for {{appointment_date}} at {{appointment_time}} has been cancelled.',
    approvalStatus: 'APPROVED',
  },
  {
    channel: 'EMAIL',
    eventType: 'appointment.reminder_24h',
    code: 'appointment_reminder_24h',
    name: '24-hour reminder (Email)',
    language: 'en',
    subject: 'Reminder: appointment tomorrow at {{appointment_time}}',
    bodyText: 'Hello {{patient_name}}, this is a reminder for your appointment ({{appointment_number}}) with {{doctor_name}} at {{clinic_name}} ({{branch_name}}) on {{appointment_date}} at {{appointment_time}}. Address: {{clinic_address}}.',
    approvalStatus: 'APPROVED',
  },
  {
    channel: 'EMAIL',
    eventType: 'appointment.reminder_2h',
    code: 'appointment_reminder_2h',
    name: '2-hour reminder (Email)',
    language: 'en',
    subject: 'Reminder: appointment today at {{appointment_time}}',
    bodyText: 'Hello {{patient_name}}, your appointment ({{appointment_number}}) with {{doctor_name}} at {{clinic_name}} ({{branch_name}}) starts at {{appointment_time}} on {{appointment_date}}. Address: {{clinic_address}}.',
    approvalStatus: 'APPROVED',
  },
  {
    channel: 'EMAIL',
    eventType: 'appointment.completed',
    code: 'appointment_feedback',
    name: 'Visit feedback request (Email)',
    language: 'en',
    subject: 'Thank you for visiting {{clinic_name}}',
    bodyText: 'Hello {{patient_name}}, thank you for visiting {{clinic_name}} ({{branch_name}}) for appointment {{appointment_number}} with {{doctor_name}} on {{appointment_date}}.',
    approvalStatus: 'APPROVED',
  },
  // SMS templates (DLT template ID required in India before live sending; DRAFT until clinic activates).
  {
    channel: 'SMS',
    eventType: 'appointment.confirmed',
    code: 'appointment_confirmed',
    name: 'Appointment confirmed (SMS)',
    language: 'en',
    bodyText: '{{clinic_name}}: Appt {{appointment_number}} with {{doctor_name}} confirmed on {{appointment_date}} at {{appointment_time}}, {{branch_name}}.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'SMS',
    eventType: 'appointment.rejected',
    code: 'appointment_rejected',
    name: 'Appointment rejected (SMS)',
    language: 'en',
    bodyText: '{{clinic_name}}: Appt {{appointment_number}} for {{appointment_date}} {{appointment_time}} could not be confirmed. Please call the desk.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'SMS',
    eventType: 'appointment.rescheduled',
    code: 'appointment_rescheduled',
    name: 'Appointment rescheduled (SMS)',
    language: 'en',
    bodyText: '{{clinic_name}}: Appt {{appointment_number}} with {{doctor_name}} moved to {{appointment_date}} at {{appointment_time}}, {{branch_name}}.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'SMS',
    eventType: 'appointment.cancelled',
    code: 'appointment_cancelled',
    name: 'Appointment cancelled (SMS)',
    language: 'en',
    bodyText: '{{clinic_name}}: Appt {{appointment_number}} on {{appointment_date}} at {{appointment_time}} has been cancelled.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'SMS',
    eventType: 'appointment.reminder_24h',
    code: 'appointment_reminder_24h',
    name: '24-hour reminder (SMS)',
    language: 'en',
    bodyText: '{{clinic_name}} reminder: Appt {{appointment_number}} with {{doctor_name}} tomorrow {{appointment_date}} at {{appointment_time}}, {{branch_name}}.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'SMS',
    eventType: 'appointment.reminder_2h',
    code: 'appointment_reminder_2h',
    name: '2-hour reminder (SMS)',
    language: 'en',
    bodyText: '{{clinic_name}} reminder: Appt {{appointment_number}} with {{doctor_name}} today at {{appointment_time}}, {{branch_name}}.',
    approvalStatus: 'DRAFT',
  },
  // WhatsApp templates MUST stay DRAFT until verified as Meta-approved by the clinic (OpenWA sends rendered bodyText directly).
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.confirmed',
    code: 'appointment_confirmed',
    name: 'Appointment confirmed (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_confirmed',
    bodyText: 'Hello {{patient_name}},\n\nGood news! Your appointment has been confirmed.\n\nRef: {{appointment_number}}\nDoctor: {{doctor_name}}\nClinic: {{clinic_name}}\nBranch: {{branch_name}}\nDate: {{appointment_date}}\nTime: {{appointment_time}}\n\nPlease arrive 10 minutes before your appointment.\n\nThank you for choosing {{clinic_name}}.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.confirmed',
    code: 'appointment_confirmed',
    name: 'अपॉइंटमेंट कन्फर्म (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_confirmed_hi',
    bodyText: 'नमस्ते {{patient_name}},\n\nआपकी अपॉइंटमेंट सफलतापूर्वक कन्फर्म हो गई है।\n\nरेफ़रेंस: {{appointment_number}}\nडॉक्टर: {{doctor_name}}\nक्लिनिक: {{clinic_name}}\nब्रांच: {{branch_name}}\nतारीख: {{appointment_date}}\nसमय: {{appointment_time}}\n\nकृपया अपनी अपॉइंटमेंट से 10 मिनट पहले पहुँचें।\n\nधन्यवाद।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.rejected',
    code: 'appointment_rejected',
    name: 'Appointment rejected (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_rejected',
    bodyText: 'Hello {{patient_name}},\n\nWe could not confirm your appointment request ({{appointment_number}}) with {{doctor_name}} at {{clinic_name}} ({{branch_name}}) for {{appointment_date}} at {{appointment_time}}.\n\nReply BOOK to choose another time, or contact reception for help.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.rejected',
    code: 'appointment_rejected',
    name: 'अपॉइंटमेंट अस्वीकृत (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_rejected_hi',
    bodyText: 'नमस्ते {{patient_name}},\n\n{{clinic_name}} ({{branch_name}}) में {{doctor_name}} के साथ {{appointment_date}} को {{appointment_time}} बजे की आपकी अपॉइंटमेंट अनुरोध ({{appointment_number}}) कन्फर्म नहीं हो सकी।\n\nकृपया नया समय चुनने के लिए BOOK लिखें या रिसेप्शन से संपर्क करें।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.rescheduled',
    code: 'appointment_rescheduled',
    name: 'Appointment rescheduled (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_rescheduled',
    bodyText: 'Hello {{patient_name}},\n\nYour appointment ({{appointment_number}}) with {{doctor_name}} at {{clinic_name}} ({{branch_name}}) has been rescheduled.\n\nNew Date: {{appointment_date}}\nNew Time: {{appointment_time}}\n\nPlease arrive 10 minutes before your appointment.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.rescheduled',
    code: 'appointment_rescheduled',
    name: 'अपॉइंटमेंट रिशेड्यूल (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_rescheduled_hi',
    bodyText: 'नमस्ते {{patient_name}},\n\n{{clinic_name}} ({{branch_name}}) में {{doctor_name}} के साथ आपकी अपॉइंटमेंट ({{appointment_number}}) का समय बदल दिया गया है।\n\nनई तारीख: {{appointment_date}}\nनया समय: {{appointment_time}}\n\nकृपया अपनी अपॉइंटमेंट से 10 मिनट पहले पहुँचें।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.cancelled',
    code: 'appointment_cancelled',
    name: 'Appointment cancelled (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_cancelled',
    bodyText: 'Hello {{patient_name}},\n\nYour appointment ({{appointment_number}}) with {{doctor_name}} at {{clinic_name}} ({{branch_name}}) scheduled for {{appointment_date}} at {{appointment_time}} has been cancelled.\n\nReply BOOK anytime to schedule a new appointment.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.cancelled',
    code: 'appointment_cancelled',
    name: 'अपॉइंटमेंट रद्द (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_cancelled_hi',
    bodyText: 'नमस्ते {{patient_name}},\n\n{{clinic_name}} ({{branch_name}}) में {{doctor_name}} के साथ {{appointment_date}} को {{appointment_time}} बजे की आपकी अपॉइंटमेंट ({{appointment_number}}) रद्द कर दी गई है।\n\nनई अपॉइंटमेंट बुक करने के लिए किसी भी समय BOOK लिखें।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.reminder_24h',
    code: 'appointment_reminder_24h',
    name: '24-hour reminder (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_reminder_24h',
    bodyText: 'Hello {{patient_name}},\n\nReminder: you have an upcoming appointment tomorrow.\n\nRef: {{appointment_number}}\nDoctor: {{doctor_name}}\nClinic: {{clinic_name}}\nBranch: {{branch_name}}\nDate: {{appointment_date}}\nTime: {{appointment_time}}\n\nPlease reply MENU if you need to reschedule or cancel.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.reminder_24h',
    code: 'appointment_reminder_24h',
    name: '24 घंटे का रिमाइंडर (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_reminder_24h_hi',
    bodyText: 'नमस्ते {{patient_name}},\n\nकल की आपकी अपॉइंटमेंट का रिमाइंडर:\n\nरेफ़रेंस: {{appointment_number}}\nडॉक्टर: {{doctor_name}}\nक्लिनिक: {{clinic_name}}\nब्रांच: {{branch_name}}\nतारीख: {{appointment_date}}\nसमय: {{appointment_time}}\n\nसमय बदलने या रद्द करने के लिए कृपया MENU लिखें।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.reminder_2h',
    code: 'appointment_reminder_2h',
    name: '2-hour reminder (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_reminder_2h',
    bodyText: 'Hello {{patient_name}},\n\nThis is a reminder for your upcoming appointment.\n\nDoctor: {{doctor_name}}\nClinic: {{clinic_name}}\nBranch: {{branch_name}}\nDate: {{appointment_date}}\nTime: {{appointment_time}}\n\nYour appointment is in approximately 2 hours.\n\nPlease reply MENU if you need assistance.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.reminder_2h',
    code: 'appointment_reminder_2h',
    name: '2 घंटे का रिमाइंडर (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_reminder_2h_hi',
    bodyText: 'नमस्ते {{patient_name}},\n\nआपकी आगामी अपॉइंटमेंट के लिए यह रिमाइंडर है।\n\nडॉक्टर: {{doctor_name}}\nक्लिनिक: {{clinic_name}}\nब्रांच: {{branch_name}}\nतारीख: {{appointment_date}}\nसमय: {{appointment_time}}\n\nआपकी अपॉइंटमेंट में लगभग 2 घंटे बाकी हैं।\n\nअगर आपको सहायता चाहिए तो कृपया MENU लिखें।',
    approvalStatus: 'DRAFT',
  },
];

export const SAMPLE_TEMPLATE_VARIABLES: Record<TemplateVariableKey, string> = {
  patient_name: 'Asha Sharma',
  doctor_name: 'Dr. Amit Mehta',
  clinic_name: 'MyClinic Health',
  branch_name: 'Main Branch',
  appointment_number: 'MYC-20261229-000042',
  appointment_date: '30 Dec 2026',
  appointment_time: '10:30 AM',
  clinic_address: '12 MG Road, Bengaluru',
};

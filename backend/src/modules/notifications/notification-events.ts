import type { NotificationChannel, NotificationSeverity, ReminderKind } from '../../generated/prisma/enums.js';

export const NOTIFICATION_EVENT_TYPES = [
  'appointment.requested',
  'appointment.pending_approval',
  'appointment.confirmed',
  'appointment.rejected',
  'appointment.rescheduled',
  'appointment.date_changed',
  'appointment.time_changed',
  'appointment.doctor_changed',
  'appointment.branch_changed',
  'appointment.status_changed',
  'appointment.cancelled',
  'appointment.expired',
  'appointment.completed',
  'appointment.no_show',
  'waitlist.offer_sent',
  'waitlist.offer_expired',
  'queue.checked_in',
  'queue.called',
  'substitution.requested',
  'feedback.requested',
  'feedback.reminder',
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

export type NotificationCategory =
  | 'BOOKING_TRANSACTIONAL'
  | 'APPOINTMENT_UPDATE'
  | 'REMINDER'
  | 'OTHER';

export function classifyNotificationCategory(eventType: string): NotificationCategory {
  const canonical = normalizeNotificationEventType(eventType) ?? eventType;
  switch (canonical) {
    case 'appointment.requested':
    case 'appointment.pending_approval':
    case 'appointment.confirmed':
    case 'appointment.rejected':
      return 'BOOKING_TRANSACTIONAL';
    case 'appointment.rescheduled':
    case 'appointment.date_changed':
    case 'appointment.time_changed':
    case 'appointment.doctor_changed':
    case 'appointment.branch_changed':
    case 'appointment.status_changed':
    case 'appointment.cancelled':
      return 'APPOINTMENT_UPDATE';
    case 'appointment.reminder_24h':
    case 'appointment.reminder_2h':
    case 'appointment.reminder_custom':
      return 'REMINDER';
    default:
      return 'OTHER';
  }
}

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
  'old_date',
  'old_time',
  'new_date',
  'new_time',
  'old_doctor_name',
  'new_doctor_name',
  'old_branch_name',
  'new_branch_name',
  'reason',
  'status',
  'cancelled_by',
  'reception_phone',
  'queue_number',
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
    code: 'appt_requested',
    name: 'Appointment request submitted',
    description: 'Notify patient when an appointment request is created and awaiting approval (deduped for WhatsApp self-service).',
    eventType: 'appointment.requested',
    enabled: true,
    channels: ['WHATSAPP', 'EMAIL', 'SMS'],
    templateCode: 'appointment_requested',
    conditions: { statuses: ['PENDING_APPROVAL'] },
    actions: [
      { type: 'notify_patient', channels: ['WHATSAPP', 'EMAIL', 'SMS'], templateCode: 'appointment_requested' },
    ],
  },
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
    description: 'Cancel old reminders, send old and new appointment details, and schedule new reminders.',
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
    code: 'appt_date_changed',
    name: 'Appointment date changed',
    description: 'Cancel old reminders, notify patient with previous and new dates, and schedule new reminders.',
    eventType: 'appointment.date_changed',
    enabled: true,
    channels: ['WHATSAPP', 'EMAIL', 'SMS', 'IN_APP'],
    templateCode: 'appointment_date_changed',
    conditions: {},
    actions: [
      { type: 'cancel_reminders', reason: 'Appointment date changed' },
      { type: 'notify_patient', channels: ['WHATSAPP', 'EMAIL', 'SMS'], templateCode: 'appointment_date_changed' },
      { type: 'notify_doctor', severity: 'INFO', title: 'Appointment date changed' },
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
    code: 'appt_time_changed',
    name: 'Appointment time changed',
    description: 'Cancel old reminders, notify patient with previous and new times, and schedule new reminders.',
    eventType: 'appointment.time_changed',
    enabled: true,
    channels: ['WHATSAPP', 'EMAIL', 'SMS', 'IN_APP'],
    templateCode: 'appointment_time_changed',
    conditions: {},
    actions: [
      { type: 'cancel_reminders', reason: 'Appointment time changed' },
      { type: 'notify_patient', channels: ['WHATSAPP', 'EMAIL', 'SMS'], templateCode: 'appointment_time_changed' },
      { type: 'notify_doctor', severity: 'INFO', title: 'Appointment time changed' },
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
    code: 'appt_doctor_changed',
    name: 'Doctor changed',
    description: 'Notify patient and assigned doctors with previous and new doctor details.',
    eventType: 'appointment.doctor_changed',
    enabled: true,
    channels: ['WHATSAPP', 'EMAIL', 'SMS', 'IN_APP'],
    templateCode: 'appointment_doctor_changed',
    conditions: {},
    actions: [
      { type: 'notify_patient', channels: ['WHATSAPP', 'EMAIL', 'SMS'], templateCode: 'appointment_doctor_changed' },
      { type: 'notify_doctor', severity: 'INFO', title: 'Appointment reassigned' },
    ],
  },
  {
    code: 'appt_branch_changed',
    name: 'Branch changed',
    description: 'Notify patient and doctor with previous and new branch details.',
    eventType: 'appointment.branch_changed',
    enabled: true,
    channels: ['WHATSAPP', 'EMAIL', 'SMS', 'IN_APP'],
    templateCode: 'appointment_branch_changed',
    conditions: {},
    actions: [
      { type: 'notify_patient', channels: ['WHATSAPP', 'EMAIL', 'SMS'], templateCode: 'appointment_branch_changed' },
      { type: 'notify_doctor', severity: 'INFO', title: 'Appointment branch changed' },
    ],
  },
  {
    code: 'appt_status_changed',
    name: 'Appointment status changed',
    description: 'Notify patient when an appointment transitions to a new patient-relevant status.',
    eventType: 'appointment.status_changed',
    enabled: true,
    channels: ['WHATSAPP', 'EMAIL'],
    templateCode: 'appointment_status_changed',
    conditions: {},
    actions: [
      { type: 'notify_patient', channels: ['WHATSAPP', 'EMAIL'], templateCode: 'appointment_status_changed' },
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
    eventType: 'appointment.requested',
    code: 'appointment_requested',
    name: 'Appointment request submitted (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_requested',
    bodyText: 'Your appointment request has been submitted and is awaiting clinic approval.\n\nRef: {{appointment_number}}\nDoctor: {{doctor_name}}\nClinic: {{clinic_name}}\nBranch: {{branch_name}}\nDate: {{appointment_date}}\nTime: {{appointment_time}}\n\nWe will notify you here once it is confirmed.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.requested',
    code: 'appointment_requested',
    name: 'अपॉइंटमेंट अनुरोध प्राप्त (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_requested_hi',
    bodyText: 'आपका अपॉइंटमेंट अनुरोध सबमिट हो गया है और क्लिनिक की स्वीकृति की प्रतीक्षा में है।\n\nरेफ़रेंस: {{appointment_number}}\nडॉक्टर: {{doctor_name}}\nक्लिनिक: {{clinic_name}}\nब्रांच: {{branch_name}}\nतारीख: {{appointment_date}}\nसमय: {{appointment_time}}\n\nकन्फर्म होते ही हम आपको यहाँ सूचित करेंगे।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.confirmed',
    code: 'appointment_confirmed',
    name: 'Appointment confirmed (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_confirmed',
    bodyText: 'Your appointment has been confirmed!\n\nDoctor: {{doctor_name}}\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nBranch: {{branch_name}}\n\nThank you for choosing {{clinic_name}}.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.confirmed',
    code: 'appointment_confirmed',
    name: 'अपॉइंटमेंट कन्फर्म (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_confirmed_hi',
    bodyText: 'आपकी अपॉइंटमेंट कन्फर्म हो गई है!\n\nडॉक्टर: {{doctor_name}}\nतारीख: {{appointment_date}}\nसमय: {{appointment_time}}\nब्रांच: {{branch_name}}\n\n{{clinic_name}} चुनने के लिए धन्यवाद।',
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
    bodyText: 'Your appointment has been rescheduled.\n\nPrevious appointment:\n{{old_date}} at {{old_time}}\n\nNew appointment:\n{{new_date}} at {{new_time}}\n\nDoctor: {{doctor_name}}\nBranch: {{branch_name}}\nClinic: {{clinic_name}}',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.rescheduled',
    code: 'appointment_rescheduled',
    name: 'अपॉइंटमेंट रिशेड्यूल (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_rescheduled_hi',
    bodyText: 'आपकी अपॉइंटमेंट का समय बदल दिया गया है।\n\nपुरानी अपॉइंटमेंट:\n{{old_date}} को {{old_time}}\n\nनई अपॉइंटमेंट:\n{{new_date}} को {{new_time}}\n\nडॉक्टर: {{doctor_name}}\nब्रांच: {{branch_name}}\nक्लिनिक: {{clinic_name}}',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.date_changed',
    code: 'appointment_date_changed',
    name: 'Appointment date changed (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_date_changed',
    bodyText: 'Your appointment date has been updated.\n\nPrevious date: {{old_date}} at {{old_time}}\nNew date: {{new_date}} at {{new_time}}\n\nDoctor: {{doctor_name}}\nBranch: {{branch_name}}\nClinic: {{clinic_name}}',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.date_changed',
    code: 'appointment_date_changed',
    name: 'अपॉइंटमेंट की तारीख बदली (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_date_changed_hi',
    bodyText: 'आपकी अपॉइंटमेंट की तारीख बदल दी गई है।\n\nपुरानी तारीख: {{old_date}} को {{old_time}}\nनई तारीख: {{new_date}} को {{new_time}}\n\nडॉक्टर: {{doctor_name}}\nब्रांच: {{branch_name}}\nक्लिनिक: {{clinic_name}}',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.time_changed',
    code: 'appointment_time_changed',
    name: 'Appointment time changed (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_time_changed',
    bodyText: 'Your appointment time has been updated.\n\nPrevious time: {{old_date}} at {{old_time}}\nNew time: {{new_date}} at {{new_time}}\n\nDoctor: {{doctor_name}}\nBranch: {{branch_name}}\nClinic: {{clinic_name}}',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.time_changed',
    code: 'appointment_time_changed',
    name: 'अपॉइंटमेंट का समय बदला (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_time_changed_hi',
    bodyText: 'आपकी अपॉइंटमेंट का समय बदल दिया गया है।\n\nपुराना समय: {{old_date}} को {{old_time}}\nनया समय: {{new_date}} को {{new_time}}\n\nडॉक्टर: {{doctor_name}}\nब्रांच: {{branch_name}}\nक्लिनिक: {{clinic_name}}',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.doctor_changed',
    code: 'appointment_doctor_changed',
    name: 'Doctor changed (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_doctor_changed',
    bodyText: 'Your appointment doctor has been updated.\n\nPrevious doctor: {{old_doctor_name}}\nNew doctor: {{new_doctor_name}}\n\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nBranch: {{branch_name}}\nClinic: {{clinic_name}}',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.doctor_changed',
    code: 'appointment_doctor_changed',
    name: 'डॉक्टर बदले गए (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_doctor_changed_hi',
    bodyText: 'आपकी अपॉइंटमेंट के डॉक्टर बदल दिए गए हैं।\n\nपिछले डॉक्टर: {{old_doctor_name}}\nनए डॉक्टर: {{new_doctor_name}}\n\nतारीख: {{appointment_date}}\nसमय: {{appointment_time}}\nब्रांच: {{branch_name}}\nक्लिनिक: {{clinic_name}}',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.branch_changed',
    code: 'appointment_branch_changed',
    name: 'Branch changed (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_branch_changed',
    bodyText: 'Your appointment branch has been updated.\n\nPrevious branch: {{old_branch_name}}\nNew branch: {{new_branch_name}}\n\nDoctor: {{doctor_name}}\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nClinic: {{clinic_name}}',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.branch_changed',
    code: 'appointment_branch_changed',
    name: 'ब्रांच बदली गई (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_branch_changed_hi',
    bodyText: 'आपकी अपॉइंटमेंट की ब्रांच बदल दी गई है।\n\nपुरानी ब्रांच: {{old_branch_name}}\nनई ब्रांच: {{new_branch_name}}\n\nडॉक्टर: {{doctor_name}}\nतारीख: {{appointment_date}}\nसमय: {{appointment_time}}\nक्लिनिक: {{clinic_name}}',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.status_changed',
    code: 'appointment_status_changed',
    name: 'Appointment status changed (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_status_changed',
    bodyText: 'Your appointment status has been updated to: {{status}}.\n\nRef: {{appointment_number}}\nDoctor: {{doctor_name}}\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nClinic: {{clinic_name}}',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.status_changed',
    code: 'appointment_status_changed',
    name: 'अपॉइंटमेंट स्थिति अपडेट (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_status_changed_hi',
    bodyText: 'आपकी अपॉइंटमेंट की स्थिति अपडेट की गई है: {{status}}।\n\nरेफ़रेंस: {{appointment_number}}\nडॉक्टर: {{doctor_name}}\nतारीख: {{appointment_date}}\nसमय: {{appointment_time}}\nक्लिनिक: {{clinic_name}}',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.cancelled',
    code: 'appointment_cancelled',
    name: 'Appointment cancelled (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_cancelled',
    bodyText: 'Your appointment has been cancelled.\n\nDoctor: {{doctor_name}}\nDate: {{appointment_date}}\nTime: {{appointment_time}}\n\nReason: {{reason}}\n\nFor assistance, please contact reception.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.cancelled',
    code: 'appointment_cancelled',
    name: 'अपॉइंटमेंट रद्द (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_cancelled_hi',
    bodyText: 'आपकी अपॉइंटमेंट रद्द कर दी गई है।\n\nडॉक्टर: {{doctor_name}}\nतारीख: {{appointment_date}}\nसमय: {{appointment_time}}\n\nकारण: {{reason}}\n\nसहायता के लिए कृपया रिसेप्शन से संपर्क करें।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.completed',
    code: 'appointment_completed',
    name: 'Appointment completed (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_completed',
    bodyText: 'Thank you for visiting {{clinic_name}}!\n\nYour appointment ({{appointment_number}}) with {{doctor_name}} on {{appointment_date}} has been marked completed.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.completed',
    code: 'appointment_completed',
    name: 'अपॉइंटमेंट पूर्ण (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_completed_hi',
    bodyText: '{{clinic_name}} आने के लिए धन्यवाद!\n\n{{appointment_date}} को {{doctor_name}} के साथ आपकी अपॉइंटमेंट ({{appointment_number}}) पूर्ण हो गई है।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.no_show',
    code: 'appointment_no_show',
    name: 'Appointment no-show (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'appointment_no_show',
    bodyText: 'We noticed you missed your appointment ({{appointment_number}}) with {{doctor_name}} on {{appointment_date}} at {{appointment_time}}.\n\nReply BOOK anytime to schedule a new appointment at {{clinic_name}}.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'appointment.no_show',
    code: 'appointment_no_show',
    name: 'अपॉइंटमेंट अनुपस्थित (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'appointment_no_show_hi',
    bodyText: '{{appointment_date}} को {{appointment_time}} बजे {{doctor_name}} के साथ आपकी अपॉइंटमेंट ({{appointment_number}}) छूट गई है।\n\nनई अपॉइंटमेंट बुक करने के लिए किसी भी समय BOOK लिखें।',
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
  {
    channel: 'WHATSAPP',
    eventType: 'waitlist.offer_sent',
    code: 'waitlist_offer_sent',
    name: 'Waiting-list slot offer (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'waitlist_offer_sent',
    bodyText: 'Good news!\n\nA slot is now available with {{doctor_name}}.\n\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nBranch: {{branch_name}}\n\nReply MENU to accept or decline this offer before it expires.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'waitlist.offer_sent',
    code: 'waitlist_offer_sent',
    name: 'वेटिंग लिस्ट स्लॉट उपलब्ध (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'waitlist_offer_sent_hi',
    bodyText: 'अच्छी खबर!\n\n{{doctor_name}} के साथ एक स्लॉट अब उपलब्ध है।\n\nतारीख: {{appointment_date}}\nसमय: {{appointment_time}}\nब्रांच: {{branch_name}}\n\nस्वीकार या अस्वीकार करने के लिए कृपया MENU लिखें।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'waitlist.offer_expired',
    code: 'waitlist_offer_expired',
    name: 'Waiting-list offer expired (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'waitlist_offer_expired',
    bodyText: 'Your temporary waiting-list slot offer with {{doctor_name}} has expired and was offered to the next waiting patient. Reply BOOK anytime for other available times.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'waitlist.offer_expired',
    code: 'waitlist_offer_expired',
    name: 'वेटिंग लिस्ट ऑफ़र समाप्त (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'waitlist_offer_expired_hi',
    bodyText: '{{doctor_name}} के साथ आपका अस्थायी वेटिंग लिस्ट स्लॉट ऑफ़र समाप्त हो गया है। अन्य उपलब्ध समय देखने के लिए किसी भी समय BOOK लिखें।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'queue.checked_in',
    code: 'queue_checked_in',
    name: 'Patient check-in confirmation (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'queue_checked_in',
    bodyText: 'Your check-in is complete.\n\nDoctor: {{doctor_name}}\nQueue Number: {{queue_number}}\n\nWe will notify you when your turn approaches.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'queue.checked_in',
    code: 'queue_checked_in',
    name: 'मरीज़ चेक-इन पुष्टि (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'queue_checked_in_hi',
    bodyText: 'आपका चेक-इन पूरा हो गया है।\n\nडॉक्टर: {{doctor_name}}\nकतार संख्या: {{queue_number}}\n\nआपकी बारी आने पर हम आपको सूचित करेंगे।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'queue.called',
    code: 'queue_called',
    name: 'Queue patient called (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'queue_called',
    bodyText: 'It is your turn! Please proceed to see {{doctor_name}} (Queue Number: {{queue_number}}).',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'queue.called',
    code: 'queue_called',
    name: 'मरीज़ को बुलाया गया (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'queue_called_hi',
    bodyText: 'अब आपकी बारी है! कृपया {{doctor_name}} से मिलें (कतार संख्या: {{queue_number}})।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'substitution.requested',
    code: 'substitution_requested',
    name: 'Doctor substitution offer (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'substitution_requested',
    bodyText: 'Your appointment with {{old_doctor_name}} on {{appointment_date}} at {{appointment_time}} needs an update because the doctor is unavailable.\n\nWe can offer {{new_doctor_name}} at {{branch_name}}. Reply MENU to accept or decline.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'substitution.requested',
    code: 'substitution_requested',
    name: 'डॉक्टर बदलाव अनुरोध (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'substitution_requested_hi',
    bodyText: '{{appointment_date}} को {{appointment_time}} बजे {{old_doctor_name}} के साथ आपकी अपॉइंटमेंट में बदलाव आवश्यक है क्योंकि डॉक्टर उपलब्ध नहीं हैं।\n\nहम {{branch_name}} में {{new_doctor_name}} का विकल्प दे सकते हैं। स्वीकार या अस्वीकार करने के लिए MENU लिखें।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'feedback.requested',
    code: 'feedback_requested',
    name: 'Post-appointment feedback (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'feedback_requested',
    bodyText: 'Thank you for visiting {{clinic_name}}.\n\nHow was your overall experience with {{doctor_name}}? Please share a quick 1–5 rating via the link or reply to reception.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'feedback.requested',
    code: 'feedback_requested',
    name: 'अपॉइंटमेंट के बाद फ़ीडबैक (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'feedback_requested_hi',
    bodyText: '{{clinic_name}} आने के लिए धन्यवाद।\n\n{{doctor_name}} के साथ आपका अनुभव कैसा रहा? कृपया 1–5 रेटिंग साझा करें।',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'feedback.reminder',
    code: 'feedback_reminder',
    name: 'Feedback reminder (WhatsApp - EN)',
    language: 'en',
    whatsappTemplateName: 'feedback_reminder',
    bodyText: 'Just a gentle reminder from {{clinic_name}} — we would appreciate your feedback on your recent visit with {{doctor_name}}.',
    approvalStatus: 'DRAFT',
  },
  {
    channel: 'WHATSAPP',
    eventType: 'feedback.reminder',
    code: 'feedback_reminder',
    name: 'फ़ीडबैक रिमाइंडर (WhatsApp - HI)',
    language: 'hi',
    whatsappTemplateName: 'feedback_reminder_hi',
    bodyText: '{{clinic_name}} की ओर से एक छोटा रिमाइंडर — {{doctor_name}} के साथ आपकी हाल की विज़िट पर आपके फ़ीडबैक का हमें इंतजार रहेगा।',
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
  old_date: '29 Dec 2026',
  old_time: '09:30 AM',
  new_date: '30 Dec 2026',
  new_time: '10:30 AM',
  old_doctor_name: 'Dr. Priya Nair',
  new_doctor_name: 'Dr. Amit Mehta',
  old_branch_name: 'Kalyanpur',
  new_branch_name: 'Rawatpur',
  reason: 'Schedule conflict',
  status: 'Confirmed',
  cancelled_by: 'Receptionist',
  reception_phone: '',
  queue_number: '005',
};

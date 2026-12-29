export type NotificationChannel = 'IN_APP' | 'WHATSAPP' | 'EMAIL' | 'SMS'
export type NotificationDeliveryStatus = 'QUEUED' | 'ACCEPTED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'SKIPPED' | 'SUPPRESSED' | 'CANCELLED'
export type NotificationSeverity = 'INFO' | 'WARNING' | 'ALERT'
export type TemplateApprovalStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED'

export interface InAppNotification {
  id: string
  tenantId: string | null
  appointmentId: string | null
  doctorProfileId: string | null
  eventType: string
  severity: NotificationSeverity
  title: string
  body: string
  linkPath: string | null
  isRead: boolean
  readAt: string | null
  createdAt: string
}

export interface NotificationPreferenceItem {
  id: string | null
  tenantId: string
  subjectType: 'USER' | 'PATIENT'
  inAppEnabled: boolean
  emailEnabled: boolean
  whatsappEnabled: boolean
  smsEnabled: boolean
  quietHoursStart: string | null
  quietHoursEnd: string | null
  locale: string
}

export interface NotificationTemplateItem {
  id: string
  channel: NotificationChannel
  eventType: string
  code: string
  name: string
  language: string
  subject: string | null
  bodyText: string
  bodyHtml: string | null
  whatsappTemplateName: string | null
  requiredVariables: string[]
  approvalStatus: TemplateApprovalStatus
  isActive: boolean
  updatedAt: string
}

export interface NotificationRuleItem {
  id: string
  code: string
  name: string
  description: string | null
  eventType: string
  enabled: boolean
  channels: NotificationChannel[]
  templateCode: string | null
  reminderOffsetMinutes: number | null
  quietHoursStart: string | null
  quietHoursEnd: string | null
  conditions: Record<string, unknown>
  actions: Record<string, unknown>[]
}

export interface NotificationDeliveryItem {
  id: string
  appointmentId: string | null
  appointmentNumber: string | null
  patientId?: string | null
  patientName?: string | null
  channel: NotificationChannel
  eventType: string
  language?: string | null
  recipientType: string
  recipientMasked: string | null
  status: NotificationDeliveryStatus
  providerName: string | null
  providerMessageId: string | null
  attemptCount: number
  maxAttempts: number
  nextRetryAt: string | null
  scheduledFor: string
  acceptedAt: string | null
  sentAt: string | null
  deliveredAt: string | null
  readAt: string | null
  failureCode: string | null
  failureReason: string | null
  createdAt: string
}

export interface NotificationDeliverySummary {
  totalSent: number
  delivered: number
  failed: number
  pending: number
  skipped: number
  deliveryRate: number
}

export interface NotificationProviderItem {
  id: string
  channel: 'EMAIL' | 'SMS'
  providerType: string
  isEnabled: boolean
  senderAddress: string | null
  dltEntityId: string | null
  hasCredentials: boolean
  hasWebhookSecret: boolean
  lastVerifiedAt: string | null
  lastError: string | null
  updatedAt: string
}

export interface NotificationProvidersResponse {
  providers: NotificationProviderItem[]
  whatsappActiveProvider?: 'openwa' | 'meta' | 'none'
  whatsapp: {
    id: string
    provider?: string
    status: string
    displayPhone: string
    openwaSessionId?: string | null
    lastWebhookAt?: string | null
    lastMessageAt: string | null
    lastError: string | null
  } | null
}

export const ALLOWED_VARIABLES = [
  'patient_name',
  'doctor_name',
  'clinic_name',
  'branch_name',
  'appointment_number',
  'appointment_date',
  'appointment_time',
  'clinic_address',
] as const

export const CAMEL_TEMPLATE_VARIABLES = [
  'patientName',
  'doctorName',
  'clinicName',
  'branchName',
  'appointmentDate',
  'appointmentTime',
  'appointmentNumber',
] as const

export const LANGUAGE_LABELS: Record<string, string> = {
  en: 'English',
  hi: 'हिंदी (Hindi)',
}

export const CHANNEL_LABELS: Record<NotificationChannel, string> = {
  IN_APP: 'In-app',
  WHATSAPP: 'WhatsApp',
  EMAIL: 'Email',
  SMS: 'SMS',
}

export const DELIVERY_STATUS_LABELS: Record<NotificationDeliveryStatus, string> = {
  QUEUED: 'Queued',
  ACCEPTED: 'Accepted',
  SENT: 'Sent',
  DELIVERED: 'Delivered',
  READ: 'Read',
  FAILED: 'Failed',
  SKIPPED: 'Skipped',
  SUPPRESSED: 'Suppressed',
  CANCELLED: 'Cancelled',
}

export const DELIVERY_STATUS_TONES: Record<NotificationDeliveryStatus, string> = {
  QUEUED: 'bg-muted text-muted-foreground',
  ACCEPTED: 'bg-pending text-pending-foreground',
  SENT: 'bg-pending text-pending-foreground',
  DELIVERED: 'bg-ok text-ok-foreground',
  READ: 'bg-ok text-ok-foreground',
  FAILED: 'bg-alert text-alert-foreground',
  SKIPPED: 'bg-muted text-muted-foreground',
  SUPPRESSED: 'bg-muted text-muted-foreground',
  CANCELLED: 'bg-muted text-muted-foreground',
}

export const APPROVAL_STATUS_LABELS: Record<TemplateApprovalStatus, string> = {
  DRAFT: 'Draft',
  PENDING_APPROVAL: 'Pending approval',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
}

export const APPROVAL_STATUS_TONES: Record<TemplateApprovalStatus, string> = {
  DRAFT: 'bg-muted text-muted-foreground',
  PENDING_APPROVAL: 'bg-pending text-pending-foreground',
  APPROVED: 'bg-ok text-ok-foreground',
  REJECTED: 'bg-alert text-alert-foreground',
}

export const SEVERITY_TONES: Record<NotificationSeverity, string> = {
  INFO: 'bg-muted text-muted-foreground',
  WARNING: 'bg-pending text-pending-foreground',
  ALERT: 'bg-alert text-alert-foreground',
}

export const EVENT_LABELS: Record<string, string> = {
  'appointment.requested': 'Appointment requested',
  'appointment.pending_approval': 'Pending approval',
  'appointment.confirmed': 'Appointment confirmed',
  'appointment.rejected': 'Appointment rejected',
  'appointment.rescheduled': 'Appointment rescheduled',
  'appointment.cancelled': 'Appointment cancelled',
  'appointment.expired': 'Appointment expired',
  'appointment.completed': 'Appointment completed',
  'appointment.no_show': 'Appointment no-show',
  'appointment.reminder_24h': '24-hour reminder',
  'appointment.reminder_2h': '2-hour reminder',
  'appointment.reminder_custom': 'Custom reminder',
  'doctor.schedule_changed': 'Schedule changed',
  'doctor.leave_approved': 'Leave approved',
  'doctor.leave_rejected': 'Leave rejected',
  'calendar.sync_failed': 'Calendar sync failed',
  'calendar.conflict_detected': 'Calendar conflict',
  'clinic.security_alert': 'Security alert',
}

export function formatEventLabel(eventType: string): string {
  return EVENT_LABELS[eventType] ?? eventType
}

export function formatQuietWindow(start: string | null, end: string | null): string {
  if (!start || !end) return 'Disabled'
  return `${start} – ${end}`
}

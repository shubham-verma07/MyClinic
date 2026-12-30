export const ROLES = ['CLINIC_ADMIN', 'DOCTOR', 'RECEPTIONIST'] as const
export type Role = (typeof ROLES)[number]
export type ClinicStatus = 'ACTIVE' | 'SUSPENDED'
export type StaffStatus = 'INVITED' | 'ACTIVE' | 'DISABLED'
export type Permission =
  | 'clinic:read' | 'clinic:update' | 'branch:read' | 'branch:manage' | 'staff:read' | 'staff:manage' | 'audit:read'
  | 'patient:read' | 'patient:manage' | 'patient:merge' | 'privacy:manage'
  | 'doctor:read' | 'doctor:read-all' | 'doctor:manage' | 'schedule:manage' | 'schedule:request' | 'schedule:approve' | 'holiday:manage'
  | 'appointment:read' | 'appointment:read-all' | 'appointment:create' | 'appointment:approve' | 'appointment:manage'

export interface ClinicAccess {
  id: string
  name: string
  slug: string
  status: ClinicStatus
  timezone: string
  roles: Role[]
  permissions: Permission[]
}

export interface Session {
  user: { id: string; email: string; fullName: string; isSuperAdmin: boolean; canVerifyEmail: boolean }
  mfa: { enabled: boolean; setupRequired: boolean }
  clinics: ClinicAccess[]
}

export interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export interface ClinicProfile {
  id: string
  name: string
  slug: string
  status: ClinicStatus
  timezone: string
  email: string | null
  phone: string | null
  website: string | null
  addressLine: string | null
  city: string | null
  state: string | null
  postalCode: string | null
  createdAt: string
}

export interface ClinicListItem extends ClinicProfile {
  branchCount: number
  staffCount: number
}

export interface ClinicAdmin {
  id: string
  displayName: string
  email: string
  status: StaffStatus
  joinedAt: string | null
  lastLoginAt: string | null
}

export interface ClinicDetail extends ClinicListItem {
  admins: ClinicAdmin[]
}

export interface Branch {
  id: string
  name: string
  phone: string | null
  addressLine: string | null
  city: string | null
  state: string | null
  postalCode: string | null
  isActive: boolean
  staffCount: number
}

export interface Staff {
  id: string
  displayName: string
  email: string
  phone: string | null
  roles: Role[]
  status: StaffStatus
  managesSchedules: boolean
  approvesAppointments: boolean
  joinedAt: string | null
  branches: { id: string; name: string }[]
  doctorProfile: {
    specialization: string | null
    registrationNumber: string | null
    consultationMinutes: number
  } | null
}

export type PatientGender = 'FEMALE' | 'MALE' | 'OTHER' | 'PREFER_NOT_TO_SAY'
export type FamilyRelationship = 'SELF' | 'FATHER' | 'MOTHER' | 'SPOUSE' | 'CHILD' | 'OTHER'
export type PatientAppointmentBucket = 'upcoming' | 'history' | 'cancelled' | 'all'

export type PatientRegistrationSource = 'MANUAL' | 'WHATSAPP' | 'ONLINE' | 'IMPORT'

export interface SharedPhonePatient {
  id: string
  fullName: string
  familyRelationship: FamilyRelationship | null
  isVerified: boolean
  registrationSource: PatientRegistrationSource
}

/** Lists carry only the last digits of `phone`. */
export interface Patient {
  id: string
  fullName: string
  phone: string | null
  phoneLast4?: string | null
  registrationSource?: PatientRegistrationSource
  preferredLanguage?: 'en' | 'hi' | null
  familyRelationship?: FamilyRelationship | null
  contactOwnerPatientId?: string | null
  isVerified?: boolean
  verifiedAt?: string | null
  totalAppointments?: number
  lastAppointmentAt?: string | null
  email?: string | null
  dateOfBirth?: Day | null
  gender?: PatientGender | null
  addressLine?: string | null
  city?: string | null
  state?: string | null
  postalCode?: string | null
  isMinor: boolean
  isActive?: boolean
  mergedIntoId?: string | null
  /** Set once the name and number were erased for good */
  erasedAt: string | null
  createdAt: string
}

export interface PatientSearchItem {
  id: string
  fullName: string
  phone: string | null
  isActive: boolean
  isMinor: boolean
  createdAt: string
}

export type ConsentPurpose = 'TREATMENT' | 'APPOINTMENT_MESSAGES' | 'RECORD_SHARING' | 'MARKETING'
export type ConsentAction = 'GRANTED' | 'WITHDRAWN'
export type ConsentMethod = 'IN_PERSON' | 'PHONE' | 'WHATSAPP' | 'WEB'
export type ConsentGiver = 'PATIENT' | 'GUARDIAN'
export type ErasureStatus = 'REQUESTED' | 'COMPLETED' | 'REJECTED'

export interface ConsentSummary {
  purpose: ConsentPurpose
  action: ConsentAction
  givenBy: ConsentGiver
  createdAt: string
}

export interface ConsentHistoryItem extends ConsentSummary {
  method: ConsentMethod
  guardianName: string | null
  notice: { id: string; language: string; version: number } | null
}

export interface PrivacyNotice {
  id: string
  language: string
  version: number
  body: string
  createdAt: string
}

export interface RetentionPolicy {
  patientDays: number
  autoErase: boolean
}

export interface ErasureRequestItem {
  id: string
  patientId: string
  patientName: string
  status: ErasureStatus
  reason: string | null
  createdAt: string
  decidedAt: string | null
}

export interface PatientExport {
  exportedAt: string
  patient: PatientDetail
  consents: ConsentHistoryItem[]
  appointments: { startsAt: string; endsAt: string; status: AppointmentStatus; branch: string }[]
}

export type WhatsappDirection = 'INBOUND' | 'OUTBOUND'
export type WhatsappMessageType = 'TEMPLATE' | 'TEXT' | 'INTERACTIVE' | 'SYSTEM'
export type WhatsappMessageStatus = 'QUEUED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'SKIPPED_NO_CONSENT'

export type WhatsappProviderKind = 'openwa' | 'meta' | 'none'

export interface OpenWaSessionStatus {
  provider: 'openwa'
  configured: boolean
  status: 'DISCONNECTED' | 'INITIALIZING' | 'QR_READY' | 'AUTHENTICATING' | 'CONNECTED' | 'ACTION_REQUIRED' | 'FAILED'
  integrationStatus: string
  sessionId?: string | null
  sessionName?: string | null
  displayPhone?: string | null
  pushName?: string | null
  qrCode?: string | null
  gatewayHealthy?: boolean | null
  webhookUrl: string
  lastWebhookAt: string | null
  lastWebhookError: string | null
  lastMessageAt: string | null
  connectedAt: string | null
  disconnectedAt: string | null
  lastError?: string | null
  capabilities?: {
    interactiveButtons: boolean
    interactiveList: boolean
    polls: boolean
  }
}

export interface WhatsappAutomationSummary {
  hasPublishedPrivacyNotice: boolean
  defaultLanguage: 'en' | 'hi'
  interactiveBookingEnabled: boolean
  approvalConfirmationEnabled: boolean
  reminder2hEnabled: boolean
  reminderLeadMinutes?: number
  pendingNotificationCount: number
  skippedNoConsentCount: number
  failedNotificationCount: number
  lastSuccessfulMessageAt: string | null
  lastFailedMessageAt: string | null
  lastFailedReason: string | null
}

export interface WhatsappStatusResponse {
  activeProvider?: WhatsappProviderKind
  configured: boolean
  source?: 'clinic' | 'env'
  webhookUrl: string
  automation?: WhatsappAutomationSummary
  openwa?: OpenWaSessionStatus
  meta?: {
    status: 'inactive' | 'configured' | 'not_configured'
    label: string
  }
  account: {
    id: string
    wabaId: string
    phoneNumberId: string
    displayPhone: string
    apiVersion: string
    status: string
    hasAccessToken: boolean
    hasAppSecret: boolean
    hasVerifyToken: boolean
    webhookVerifiedAt: string | null
    lastMessageAt: string | null
    lastError: string | null
    connectedAt: string | null
    disconnectedAt: string | null
    updatedAt: string | null
  } | null
}

export interface WhatsappMessageItem {
  id: string
  patientId: string | null
  patientName: string | null
  appointmentId: string | null
  providerMessageId: string | null
  direction: WhatsappDirection
  messageType: WhatsappMessageType
  templateName: string | null
  phoneLast4: string | null
  summary: string | null
  status: WhatsappMessageStatus
  errorCode: string | null
  errorMessage: string | null
  createdAt: string
}

export type SubscriptionStatus = 'TRIALING' | 'ACTIVE' | 'PAST_DUE' | 'CANCELLED'

export interface SubscriptionPlan {
  id: string
  code: string
  name: string
  description: string | null
  monthlyPrice: number
  currency: string
  maxBranches: number | null
  maxStaff: number | null
  maxDoctors: number | null
  isActive: boolean
  createdAt: string
  subscriptionCount?: number
}

export interface ClinicSubscription {
  id: string
  status: SubscriptionStatus
  currentPeriodEnd: string | null
  updatedAt: string
  plan: SubscriptionPlan
}

export interface ClinicBillingOverview {
  subscription: ClinicSubscription | null
  usage: {
    branches: number
    staff: number
    doctors: number
    patients: number
  }
}

export interface PatientAppointmentStats {
  total: number
  upcoming: number
  pendingApproval: number
  completed: number
  cancelled: number
  noShow: number
  lastAppointmentAt: string | null
}

export interface PatientDetail extends Patient {
  mergedFromIds?: string[]
  sharedPhonePatients?: SharedPhonePatient[]
  verifiedByName?: string | null
  internalNotes?: string | null
  hasPublishedPrivacyNotice?: boolean
  appointmentStats?: PatientAppointmentStats
  /** The latest answer per purpose. No entry: never asked. */
  consents: ConsentSummary[]
}

export interface PatientCommunicationWhatsappItem {
  id: string
  conversationId: string | null
  direction: WhatsappDirection
  messageType: WhatsappMessageType
  templateName: string | null
  phoneLast4: string | null
  summary: string | null
  body: string | null
  senderName: string | null
  status: WhatsappMessageStatus
  errorMessage: string | null
  createdAt: string
}

export interface PatientCommunicationNotificationItem {
  id: string
  channel: string
  eventType: string
  templateCode: string | null
  status: string
  failureReason: string | null
  recipientLast4: string | null
  sentAt: string | null
  deliveredAt: string | null
  readAt: string | null
  createdAt: string
}

export interface PatientCommunicationsResponse {
  whatsapp: Page<PatientCommunicationWhatsappItem>
  notifications: PatientCommunicationNotificationItem[]
}

export type WhatsappConversationStatus = 'OPEN' | 'PENDING' | 'HANDED_OVER' | 'RESOLVED' | 'CLOSED' | 'EXPIRED'
export type WhatsappOwnerType = 'BOT' | 'HUMAN'

export interface WhatsappConversationItem {
  id: string
  patientId: string | null
  patientName: string | null
  patientVerified: boolean | null
  patientSource: PatientRegistrationSource | null
  patientRelationship?: string | null
  assignedMembershipId: string | null
  assignedName: string | null
  phoneLast4: string | null
  state: string
  workflowType?: string
  ownerType?: WhatsappOwnerType
  version?: number
  resumable?: boolean
  status: WhatsappConversationStatus
  automationPaused: boolean
  unreadCount: number
  lastMessageAt: string | null
  lastInteractionAt?: string | null
  lastMessageDirection: WhatsappDirection | null
  lastMessagePreview: string | null
  expiresAt?: string
  updatedAt?: string
}

export interface WhatsappConversationMessage {
  id: string
  direction: WhatsappDirection
  messageType: WhatsappMessageType
  templateName: string | null
  summary: string | null
  body: string | null
  senderName: string | null
  status: WhatsappMessageStatus
  errorMessage: string | null
  createdAt: string
}

export type PatientConsentState =
  | 'GRANTED'
  | 'OPTED_OUT'
  | 'WITHDRAWN'
  | 'PRIVACY_NOTICE_MISSING'
  | 'NOT_GRANTED'

export interface WhatsappConversationLatestAppointment {
  id: string
  appointmentNumber: string
  status: AppointmentStatus
  startsAt: string
  branchName: string
  doctorName: string
  lastNotificationEvent: string | null
  lastNotificationStatus: string | null
  lastNotificationFailureCode: string | null
  lastNotificationFailureReason: string | null
}

export interface ConversationOwnershipHistoryItem {
  id: string
  eventType: string
  fromOwnerType: string | null
  toOwnerType: string | null
  actorName: string | null
  fromName: string | null
  toName: string | null
  reason: string | null
  note: string | null
  createdAt: string
}

export interface WhatsappAppointmentMini {
  id: string
  appointmentNumber: string
  status: AppointmentStatus
  startsAt: string
  branchName: string
  doctorName: string
}

export interface WhatsappConversationThreadResponse {
  conversation: {
    id: string
    patientId: string | null
    patientName: string | null
    patientVerified: boolean | null
    patientSource: PatientRegistrationSource | null
    patientRelationship?: string | null
    phoneLast4: string | null
    state: string
    workflowType?: string
    ownerType?: WhatsappOwnerType
    version?: number
    resumable?: boolean
    selectedBranchName?: string | null
    selectedDoctorName?: string | null
    status: WhatsappConversationStatus
    automationPaused: boolean
    assignedMembershipId: string | null
    assignedName: string | null
    unreadCount: number
    suppressedReason: string | null
    hasMessageConsent: boolean
    consentState?: PatientConsentState
    hasPublishedPrivacyNotice?: boolean
    latestAppointment?: WhatsappConversationLatestAppointment | null
    upcomingAppointments?: WhatsappAppointmentMini[]
    previousAppointments?: WhatsappAppointmentMini[]
    lastMessageAt: string | null
  }
  ownershipHistory?: ConversationOwnershipHistoryItem[]
  messages: WhatsappConversationMessage[]
}

export interface ClinicAnalytics {
  patients: {
    scoped: boolean
    total: number
    newToday: number
    newThisMonth: number
    whatsapp: number
    manual: number
    verified: number
    unverified: number
  } | null
  appointments: {
    total: number
    pendingApproval: number
    confirmed: number
    rescheduled: number
    completed: number
    cancelled: number
    rejected: number
    expired: number
    noShow: number
    noShowRate: number
  }
  byDoctor: {
    doctorId: string
    displayName: string
    total: number
    pendingApproval: number
    confirmed: number
    completed: number
    cancelled: number
    noShow: number
  }[]
  bySource: { source: AppointmentSource; count: number }[]
}
export interface PatientAppointment {
  id: string
  appointmentNumber: string
  status: AppointmentStatus
  source: AppointmentSource
  appointmentType: string | null
  startsAt: string
  endsAt: string
  doctor: { id: string; displayName: string }
  branch: { id: string; name: string }
  createdAt: string
}
export interface PatientMergeResult {
  sourcePatientId: string
  targetPatientId: string
  movedAppointments: number
  target: PatientDetail
}
export interface PatientAccess {
  id: string
  action: 'LIST' | 'VIEW' | 'CREATE' | 'UPDATE' | 'EXPORT' | 'ERASE' | 'MERGE'
  by?: string
  createdAt: string
}

export interface OneTimeLink {
  /** Only while the server has no e-mail provider. */
  url?: string
  expiresAt: string
  /** Address the link went to; null if sending failed. */
  emailedTo?: string | null
}

/** The second form is a sign-in that still needs a code. */
export type SignIn = { accessToken: string } | { mfaToken: string }

export interface DeviceSession {
  id: string
  ip: string | null
  userAgent: string | null
  createdAt: string
  isCurrent: boolean
}

export interface AuditEntry {
  id: string
  action: string
  actorType: 'USER' | 'PLATFORM' | 'SYSTEM'
  actorName: string | null
  metadata: { name?: string; fields?: string[]; roles?: Role[]; rolesBefore?: Role[]; rolesAfter?: Role[] }
  createdAt: string
  clinic?: { id: string; name: string } | null
}

/** 'YYYY-MM-DD' at the clinic */
export type Day = string
/** 'HH:MM', 00:00 to 24:00, on the clinic's clock */
export type Time = string
export type DayStatus = 'WORKING' | 'OFF' | 'LEAVE' | 'HOLIDAY' | 'INACTIVE'
export type RequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'
export type BreakKind = 'LUNCH' | 'TEA' | 'PERSONAL' | 'CUSTOM'
export type LeaveDuration = 'FULL_DAY' | 'HALF_DAY' | 'CUSTOM'
export type LeaveCategory = 'PERSONAL' | 'MEDICAL' | 'EMERGENCY' | 'OTHER'
export type SelfService = 'NONE' | 'APPROVAL' | 'DIRECT'

export interface Doctor {
  id: string
  membershipId: string
  displayName: string
  email: string
  phone: string | null
  specialization: string | null
  qualification: string | null
  registrationNumber: string | null
  description: string | null
  consultationMinutes: number
  bufferMinutes: number
  slotIntervalMinutes: number | null
  /** Takes appointments */
  isActive: boolean
  access: StaffStatus
  availability: DayStatus | 'AVAILABLE' | 'BREAK'
  branches: { id: string; name: string; isActive: boolean }[]
  photoUpdatedAt: string | null
}

export interface SessionBreak { id: string; kind: BreakKind; label: string | null; start: Time; end: Time }
export interface ScheduleSession { id: string; weekday: number; branch: { id: string; name: string }; start: Time; end: Time; breaks: SessionBreak[] }

export interface Schedule {
  id: string
  kind: 'WEEKLY' | 'OVERRIDE'
  status: RequestStatus
  effectiveFrom: Day
  effectiveTo: Day | null
  consultationMinutes: number | null
  bufferMinutes: number | null
  slotIntervalMinutes: number | null
  note: string | null
  decisionNote: string | null
  sessions: ScheduleSession[]
}

export interface DoctorSchedule {
  timezone: string
  today: Day
  defaults: { consultationMinutes: number; bufferMinutes: number; slotIntervalMinutes: number | null }
  current: Schedule | null
  upcoming: Schedule[]
  overrides: Schedule[]
  requests: Schedule[]
}

export interface Availability {
  from: Day
  to: Day
  calendarSync?: {
    status: GoogleIntegrationState
    lastSyncAt: string | null
    isStale: boolean
    unavailablePolicy: CalendarUnavailablePolicy
    warning: string | null
  } | null
  days: { date: Day; status: DayStatus; slots: { startsAt: string; endsAt: string; branchId: string }[] }[]
}

export interface Leave {
  id: string
  doctorId: string
  doctor: { id: string; displayName: string }
  status: RequestStatus
  duration: LeaveDuration
  startDate: Day
  endDate: Day
  half: 'FIRST' | 'SECOND' | null
  start: Time
  end: Time
  /** null: hidden from this person */
  category: LeaveCategory | null
  note: string | null
  decisionNote: string | null
}

export interface Conflict {
  appointmentId: string
  startsAt: string
  endsAt: string
  reason: 'INACTIVE' | 'LEAVE' | 'HOLIDAY' | 'OUTSIDE_HOURS'
  doctor: { id: string; displayName: string }
  branch: { id: string; name: string }
}

export interface Holiday {
  id: string
  name: string
  date: Day
  description: string | null
  isAnnual: boolean
  isActive: boolean
  branch: { id: string; name: string } | null
}

export type AppointmentStatus =
  | 'PENDING_APPROVAL'
  | 'CONFIRMED'
  | 'REJECTED'
  | 'RESCHEDULE_REQUESTED'
  | 'CANCELLED'
  | 'COMPLETED'
  | 'NO_SHOW'
  | 'EXPIRED'
export type AppointmentSource = 'ADMIN' | 'RECEPTIONIST' | 'INTERNAL_API' | 'WHATSAPP' | 'ONLINE' | 'WALK_IN'
export type QueuePriority = 'NORMAL' | 'PRIORITY' | 'EMERGENCY'
export type QueueStatus = 'SCHEDULED' | 'CHECKED_IN' | 'WAITING' | 'CALLED' | 'IN_CONSULTATION' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW'
export type StaffAppointmentSource = 'ADMIN' | 'RECEPTIONIST' | 'INTERNAL_API'

export interface AppointmentTypeRule {
  code: string
  label: string
  durationMinutes: number
}

export interface SchedulingRules {
  doctorLeave: SelfService
  doctorSchedule: SelfService
  halfDayTime: Time
  allowDuplicateRegistration: boolean
  approvalExpiryMinutes: number
  reschedulePolicy: SelfService
  maxReschedulesPerAppointment: number
  patientCancelCutoffMinutes: number
  requireCancelReason?: boolean
  requireApprovalForStaff: boolean
  requireApprovalForExternal: boolean
  appointmentTypes: AppointmentTypeRule[]
}

export interface AppointmentAvailability extends Availability {
  appointmentType: string | null
}

export interface AppointmentHold {
  id: string
  startsAt: string
  endsAt: string
  expiresAt: string
}

export interface AppointmentRescheduleRequest {
  id: string
  status: string
  previousStatus: AppointmentStatus
  initiatedByRole: string
  requestedBy: string | null
  previousStartsAt: string
  previousEndsAt: string
  proposedStartsAt: string
  proposedEndsAt: string
  reason: string | null
  decidedBy: string | null
  decidedAt: string | null
  decisionNote: string | null
  expiresAt: string | null
  createdAt: string
  updatedAt: string
  previousBranch: { id: string; name: string }
  proposedBranch: { id: string; name: string }
  previousDoctor?: { id: string; displayName: string } | null
  proposedDoctor?: { id: string; displayName: string } | null
}

export interface AppointmentCancellation {
  id: string
  cancelledByRole: string
  cancelledBy: string | null
  reason: string
  createdAt: string
}

export interface AppointmentStatusLog {
  id: string
  fromStatus: AppointmentStatus | null
  toStatus: AppointmentStatus
  actorType: 'USER' | 'PLATFORM' | 'SYSTEM'
  actorId: string | null
  actorName: string | null
  reason: string | null
  metadata: Record<string, unknown> | null
  createdAt: string
}

export interface AppointmentListItem {
  id: string
  appointmentNumber: string
  status: AppointmentStatus
  source: AppointmentSource
  appointmentType: string | null
  notes: string | null
  startsAt: string
  endsAt: string
  approvalExpiresAt: string | null
  decidedBy: string | null
  decidedAt: string | null
  decisionReason: string | null
  cancelledBy: string | null
  cancelledAt: string | null
  cancellationReason: string | null
  completedAt: string | null
  noShowAt: string | null
  rescheduleCount: number
  isWalkIn?: boolean
  priority?: QueuePriority
  visitReason?: string | null
  waitlistEntryId?: string | null
  checkIn?: { id: string; method: string; checkedInAt: string; checkedOutAt: string | null; isEarly: boolean; isLate: boolean } | null
  queueEntry?: { id: string; queueNumber: number; queueLabel: string; status: QueueStatus; priority: QueuePriority; arrivalAt: string; calledAt: string | null; consultationStartedAt: string | null; completedAt: string | null } | null
  noShowReview?: { id: string; status: string; reason: string | null; notes: string | null; eligibleAt: string; gracePeriodMinutes: number; reviewedAt: string | null } | null
  createdAt: string
  updatedAt: string
  canApprove: boolean
  activeDuplicateCount?: number
  doctor: { id: string; displayName: string }
  branch: { id: string; name: string }
  /** Masked phone in list responses */
  patient: { id: string; fullName: string; familyRelationship?: FamilyRelationship | null; isVerified?: boolean; phone: string | null }
}

export interface AppointmentNotificationDelivery {
  id: string
  channel: 'IN_APP' | 'WHATSAPP' | 'EMAIL' | 'SMS'
  eventType: string
  language: string | null
  recipientMasked: string | null
  status: 'QUEUED' | 'ACCEPTED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'SKIPPED' | 'SUPPRESSED' | 'CANCELLED'
  providerName: string | null
  providerMessageId: string | null
  attemptCount: number
  maxAttempts: number
  scheduledFor: string
  acceptedAt: string | null
  sentAt: string | null
  deliveredAt: string | null
  readAt: string | null
  failureCode: string | null
  failureReason: string | null
  createdAt: string
}

export interface AppointmentDetail extends Omit<AppointmentListItem, 'patient'> {
  createdBy: string | null
  createdByName?: string | null
  lastModifiedByName?: string | null
  lastModifiedAt?: string | null
  canRetryNotifications?: boolean
  activeDuplicateCount?: number
  patient: { id: string; fullName: string; familyRelationship?: FamilyRelationship | null; isVerified?: boolean; phone: string | null; email: string | null; isActive: boolean }
  rescheduleRequests: AppointmentRescheduleRequest[]
  cancellation: AppointmentCancellation | null
  notificationDeliveries?: AppointmentNotificationDelivery[]
}

export interface AppointmentHistory {
  appointmentId: string
  appointmentNumber: string
  status: AppointmentStatus
  statusLogs: AppointmentStatusLog[]
  rescheduleRequests: AppointmentRescheduleRequest[]
  cancellation: AppointmentCancellation | null
}

export interface AppointmentSummary {
  today: number
  total: number
  pendingApproval: number
  approvablePendingApproval?: number
  confirmed: number
  cancelled: number
  completed: number
  noShow: number
  upcoming: number
}

export type CalendarView = 'day' | 'week' | 'month'
export interface CalendarAppointment {
  id: string
  appointmentNumber: string
  status: AppointmentStatus
  source: AppointmentSource
  branchId: string
  start: Time
  end: Time
}
export interface CalendarExternalBusy {
  id: string
  externalEventId: string
  start: Time
  end: Time
  isAllDay: boolean
  label: string
}
export interface CalendarConflictOverlay {
  id: string
  appointmentId: string
  externalEventId: string | null
  kind: 'EXTERNAL_EVENT_OVERLAP' | 'EXTERNAL_EVENT_MOVED' | 'SYNC_FAILURE'
  status: 'OPEN' | 'RESOLVED' | 'DISMISSED'
  externalStart: Time | null
  externalEnd: Time | null
}
export interface CalendarDay {
  date: Day
  status: DayStatus
  override: { note: string | null } | null
  sessions: { start: Time; end: Time; branch: { id: string; name: string }; holiday: string | null; breaks: { start: Time; end: Time; kind: BreakKind; label: string | null }[] }[]
  leaves: { start: Time; end: Time }[]
  appointmentCount: number
  externalBusyCount?: number
  conflictCount?: number
  externalBusy?: CalendarExternalBusy[]
  conflicts?: CalendarConflictOverlay[]
  /** Empty in the month view */
  appointments: CalendarAppointment[]
}
export interface CalendarDoctor {
  id: string
  displayName: string
  specialization: string | null
  googleSync?: {
    status: GoogleIntegrationState
    lastSyncAt: string | null
    isStale: boolean
    warning: string | null
  } | null
  days: CalendarDay[]
}
export interface Calendar {
  from: Day
  to: Day
  today: Day
  holidays: { id: string; date: Day; name: string; description: string | null; branch: { id: string; name: string } | null }[]
  doctors: Page<CalendarDoctor>
}

export type GoogleIntegrationState =
  | 'NOT_CONNECTED'
  | 'PENDING'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'SYNCING'
  | 'AUTH_EXPIRED'
  | 'PERMISSION_REVOKED'
  | 'ERROR'
  | 'DISCONNECTED'

export type CalendarEventPrivacy = 'REFERENCE_ONLY' | 'INCLUDE_TYPE' | 'INCLUDE_PATIENT_FIRST_NAME'
export type CalendarCancelPolicy = 'DELETE' | 'MARK_CANCELLED'
export type CalendarUnavailablePolicy = 'WARN' | 'BLOCK'
export type CalendarConflictStatus = 'OPEN' | 'RESOLVED' | 'DISMISSED'
export type CalendarJobStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'DEAD'

export interface GoogleIntegrationStatus {
  configured: boolean
  webhookEnabled: boolean
  doctorId: string
  isOwner: boolean
  status: GoogleIntegrationState
  googleEmail: string | null
  calendarId: string | null
  calendarName: string | null
  calendarTimezone: string | null
  autoSyncEnabled: boolean
  eventPrivacyMode: CalendarEventPrivacy
  cancelPolicy: CalendarCancelPolicy
  unavailablePolicy: CalendarUnavailablePolicy
  lastSyncAt: string | null
  lastSyncError: string | null
  lastSyncErrorCode: string | null
  connectedAt: string | null
  disconnectedAt: string | null
  revokedAt: string | null
  isStale: boolean
  staleThresholdMinutes: number
  openConflicts: number
}

export interface GoogleCalendarOption {
  id: string
  summary: string
  timeZone: string | null
  accessRole: string
  primary: boolean
  selected: boolean
}

export interface GoogleSyncLogItem {
  id: string
  direction: 'OUTBOUND' | 'INBOUND' | 'FULL' | 'WATCH_RENEW' | 'TOKEN_REFRESH'
  action: string
  status: string
  itemsProcessed: number
  errorCode: string | null
  errorMessage: string | null
  durationMs: number | null
  createdAt: string
  doctor?: { id: string; displayName: string }
}

export interface GoogleSyncJobItem {
  id: string
  jobType: string
  direction: string
  status: CalendarJobStatus
  attempts: number
  maxAttempts: number
  lastError: string | null
  appointmentId: string | null
  scheduledAt: string
  startedAt: string | null
  completedAt: string | null
  createdAt: string
  doctor: { id: string; displayName: string }
}

export interface GoogleSyncStatus {
  status: GoogleIntegrationState
  lastSyncAt: string | null
  lastSyncError: string | null
  lastFullSyncAt: string | null
  lastIncrementalSyncAt: string | null
  consecutiveFailures: number
  hasSyncToken: boolean
  watchChannelActive: boolean
  watchChannelExpiresAt: string | null
  lastWebhookAt?: string | null
  pendingJobs: number
  failedJobs: number
  deadJobs: number
  openConflicts: number
  recentLogs: GoogleSyncLogItem[]
}

export interface CalendarConflictItem {
  id: string
  kind: 'EXTERNAL_EVENT_OVERLAP' | 'EXTERNAL_EVENT_MOVED' | 'SYNC_FAILURE'
  status: CalendarConflictStatus
  appointmentStartsAt: string
  appointmentEndsAt: string
  externalStartsAt: string | null
  externalEndsAt: string | null
  isAllDayExternal: boolean
  resolutionNote: string | null
  resolvedBy: string | null
  resolvedAt: string | null
  createdAt: string
  doctor: { id: string; displayName: string }
  appointment: {
    id: string
    appointmentNumber: string
    status: AppointmentStatus
    branch: { id: string; name: string }
  }
  canResolve: boolean
}

export interface GoogleAdminDoctorRow {
  doctorId: string
  displayName: string
  specialization: string | null
  isActive: boolean
  status: GoogleIntegrationState
  googleEmail: string | null
  autoSyncEnabled: boolean
  unavailablePolicy: CalendarUnavailablePolicy
  lastSyncAt: string | null
  lastSyncError: string | null
  lastSyncErrorCode: string | null
  isStale: boolean
}

export interface GoogleAdminOverview {
  configured: boolean
  webhookEnabled: boolean
  summary: {
    totalDoctors: number
    connectedDoctors: number
    disconnectedDoctors: number
    authFailures: number
    syncErrors: number
    lastSuccessfulSync: string | null
    pendingSyncJobs: number
    failedJobs: number
    deadJobs: number
    openConflicts: number
  }
  doctors: GoogleAdminDoctorRow[]
  recentLogs: GoogleSyncLogItem[]
}

export interface ScheduleChange { id: string; action: string; actorName: string; snapshot: Partial<Omit<Schedule, 'status'> & Leave> & { weekday?: number }; createdAt: string }

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PageQuery } from '../../common/pagination.js';
import {
  NotificationChannel,
  NotificationDeliveryStatus,
  NotificationSeverity,
  ReminderKind,
  TemplateApprovalStatus,
} from '../../generated/prisma/enums.js';
import { NOTIFICATION_EVENT_TYPES } from './notification-events.js';

export class NotificationListQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Filter to unread notifications only' })
  @IsOptional()
  @IsIn(['true', 'false'])
  unreadOnly?: 'true' | 'false';

  @ApiPropertyOptional({ enum: NotificationSeverity })
  @IsOptional()
  @IsEnum(NotificationSeverity)
  severity?: NotificationSeverity;

  @ApiPropertyOptional({ description: 'Filter by event type prefix or exact match' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  eventType?: string;
}

export class NotificationPreferenceQuery {
  @ApiPropertyOptional({ description: 'Optional patient UUID (Clinic Admin/Receptionist only)' })
  @IsOptional()
  @IsUUID()
  patientId?: string;
}

export class UpdateNotificationPreferencesDto {
  @ApiPropertyOptional({ description: 'Optional patient UUID (Clinic Admin/Receptionist only)' })
  @IsOptional()
  @IsUUID()
  patientId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  inAppEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  emailEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  whatsappEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  smsEnabled?: boolean;

  @ApiPropertyOptional({ example: '21:00', nullable: true })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  quietHoursStart?: string | null;

  @ApiPropertyOptional({ example: '08:00', nullable: true })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  quietHoursEnd?: string | null;

  @ApiPropertyOptional({ example: 'en' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  locale?: string;
}

export class TemplateQuery {
  @ApiPropertyOptional({ enum: NotificationChannel })
  @IsOptional()
  @IsEnum(NotificationChannel)
  channel?: NotificationChannel;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  eventType?: string;

  @ApiPropertyOptional({ enum: TemplateApprovalStatus })
  @IsOptional()
  @IsEnum(TemplateApprovalStatus)
  approvalStatus?: TemplateApprovalStatus;

  @ApiPropertyOptional({ enum: ['en', 'hi'] })
  @IsOptional()
  @IsIn(['en', 'hi'])
  language?: string;
}

export class CreateTemplateDto {
  @ApiProperty({ enum: NotificationChannel })
  @IsEnum(NotificationChannel)
  channel!: NotificationChannel;

  @ApiProperty({ enum: NOTIFICATION_EVENT_TYPES })
  @IsIn(NOTIFICATION_EVENT_TYPES)
  eventType!: string;

  @ApiProperty({ example: 'appointment_confirmed_v2' })
  @Matches(/^[a-z0-9_.-]{2,80}$/)
  code!: string;

  @ApiProperty({ example: 'Appointment Confirmed (English)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ example: 'en', default: 'en', enum: ['en', 'hi'] })
  @IsOptional()
  @IsIn(['en', 'hi'])
  language?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  subject?: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  bodyText!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  bodyHtml?: string;

  @ApiPropertyOptional({ description: 'Meta-approved template name for WhatsApp Cloud API' })
  @IsOptional()
  @Matches(/^[a-z0-9_]{2,80}$/)
  whatsappTemplateName?: string;

  @ApiPropertyOptional({ enum: TemplateApprovalStatus })
  @IsOptional()
  @IsEnum(TemplateApprovalStatus)
  approvalStatus?: TemplateApprovalStatus;
}

export class UpdateTemplateDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  subject?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  bodyText?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  bodyHtml?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^[a-z0-9_]{2,80}$/)
  whatsappTemplateName?: string | null;

  @ApiPropertyOptional({ enum: TemplateApprovalStatus })
  @IsOptional()
  @IsEnum(TemplateApprovalStatus)
  approvalStatus?: TemplateApprovalStatus;

  @ApiPropertyOptional({ enum: ['en', 'hi'] })
  @IsOptional()
  @IsIn(['en', 'hi'])
  language?: string;
}

export class ActivateTemplateDto {
  @ApiPropertyOptional({ description: 'Required to confirm Meta approval when activating a WhatsApp template' })
  @IsOptional()
  @IsBoolean()
  markApproved?: boolean;
}

export class PreviewTemplateDto {
  @ApiPropertyOptional({ description: 'Optional sample variable overrides (allow-listed keys only)' })
  @IsOptional()
  @IsObject()
  variables?: Record<string, string>;
}

export class AutomationRuleConditionsDto {
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  sources?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  appointmentTypes?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID(undefined, { each: true })
  branchIds?: string[];
}

export class ReminderSpecDto {
  @ApiProperty({ enum: ReminderKind })
  @IsEnum(ReminderKind)
  kind!: ReminderKind;

  @ApiProperty({ minimum: 5, maximum: 43200 })
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(43200)
  offsetMinutes!: number;

  @ApiProperty({ enum: NotificationChannel, isArray: true })
  @IsArray()
  @ArrayMaxSize(4)
  @IsEnum(NotificationChannel, { each: true })
  channels!: NotificationChannel[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  templateCode?: string;
}

export class AutomationActionDto {
  @ApiProperty({
    enum: ['notify_patient', 'notify_doctor', 'notify_admins', 'notify_receptionists', 'schedule_reminders', 'cancel_reminders'],
  })
  @IsIn(['notify_patient', 'notify_doctor', 'notify_admins', 'notify_receptionists', 'schedule_reminders', 'cancel_reminders'])
  type!: 'notify_patient' | 'notify_doctor' | 'notify_admins' | 'notify_receptionists' | 'schedule_reminders' | 'cancel_reminders';

  @ApiPropertyOptional({ enum: NotificationChannel, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsEnum(NotificationChannel, { each: true })
  channels?: NotificationChannel[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  templateCode?: string;

  @ApiPropertyOptional({ enum: NotificationSeverity })
  @IsOptional()
  @IsEnum(NotificationSeverity)
  severity?: NotificationSeverity;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  body?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  reason?: string;

  @ApiPropertyOptional({ type: [ReminderSpecDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => ReminderSpecDto)
  reminders?: ReminderSpecDto[];
}

export class CreateAutomationRuleDto {
  @ApiProperty({ example: 'custom_reminder_12h' })
  @Matches(/^[a-z0-9_.-]{2,80}$/)
  code!: string;

  @ApiProperty({ example: '12-hour reminder rule' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiProperty({ enum: NOTIFICATION_EVENT_TYPES })
  @IsIn(NOTIFICATION_EVENT_TYPES)
  eventType!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiProperty({ enum: NotificationChannel, isArray: true })
  @IsArray()
  @ArrayMaxSize(4)
  @IsEnum(NotificationChannel, { each: true })
  channels!: NotificationChannel[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  templateCode?: string;

  @ApiPropertyOptional({ minimum: 5, maximum: 43200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(43200)
  reminderOffsetMinutes?: number;

  @ApiPropertyOptional({ example: '21:00' })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  quietHoursStart?: string | null;

  @ApiPropertyOptional({ example: '08:00' })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  quietHoursEnd?: string | null;

  @ApiPropertyOptional({ type: AutomationRuleConditionsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AutomationRuleConditionsDto)
  conditions?: AutomationRuleConditionsDto;

  @ApiProperty({ type: [AutomationActionDto] })
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => AutomationActionDto)
  actions!: AutomationActionDto[];
}

export class UpdateAutomationRuleDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ enum: NotificationChannel, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsEnum(NotificationChannel, { each: true })
  channels?: NotificationChannel[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  templateCode?: string | null;

  @ApiPropertyOptional({ minimum: 5, maximum: 43200, nullable: true })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(43200)
  reminderOffsetMinutes?: number | null;

  @ApiPropertyOptional({ example: '21:00', nullable: true })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  quietHoursStart?: string | null;

  @ApiPropertyOptional({ example: '08:00', nullable: true })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  quietHoursEnd?: string | null;

  @ApiPropertyOptional({ type: AutomationRuleConditionsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AutomationRuleConditionsDto)
  conditions?: AutomationRuleConditionsDto;

  @ApiPropertyOptional({ type: [AutomationActionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => AutomationActionDto)
  actions?: AutomationActionDto[];
}

export const FAILURE_CATEGORIES = ['TEMPORARY', 'PERMANENT', 'CONSENT'] as const;
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

export const ESCALATION_STATUSES = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'] as const;
export type EscalationStatus = (typeof ESCALATION_STATUSES)[number];

export class DeliveryLogQuery extends PageQuery {
  @ApiPropertyOptional({ enum: NotificationChannel })
  @IsOptional()
  @IsEnum(NotificationChannel)
  channel?: NotificationChannel;

  @ApiPropertyOptional({ enum: NotificationDeliveryStatus })
  @IsOptional()
  @IsEnum(NotificationDeliveryStatus)
  status?: NotificationDeliveryStatus;

  @ApiPropertyOptional({ enum: FAILURE_CATEGORIES })
  @IsOptional()
  @IsIn(FAILURE_CATEGORIES)
  failureCategory?: FailureCategory;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  provider?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  eventType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  appointmentId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  to?: string;
}

export class EscalationQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ESCALATION_STATUSES })
  @IsOptional()
  @IsIn(ESCALATION_STATUSES)
  status?: EscalationStatus;

  @ApiPropertyOptional({ enum: FAILURE_CATEGORIES })
  @IsOptional()
  @IsIn(FAILURE_CATEGORIES)
  failureCategory?: FailureCategory;
}

export class ResolveEscalationDto {
  @ApiPropertyOptional({ enum: ['ACKNOWLEDGED', 'RESOLVED'], default: 'RESOLVED' })
  @IsOptional()
  @IsIn(['ACKNOWLEDGED', 'RESOLVED'])
  status?: 'ACKNOWLEDGED' | 'RESOLVED';

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  internalNote?: string;
}

export class ConfigureProviderDto {
  @ApiProperty({ example: 'smtp' })
  @IsIn(['smtp', 'http_sms', 'msg91', 'twilio'])
  providerType!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;

  @ApiPropertyOptional({ description: 'Sender email address (EMAIL) or DLT sender ID (SMS)' })
  @IsOptional()
  @IsString()
  @MaxLength(254)
  senderAddress?: string;

  @ApiPropertyOptional({ description: 'Indian TRAI DLT principal entity ID (SMS)' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  dltEntityId?: string;

  @ApiPropertyOptional({ description: 'SMTP host (EMAIL)' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  smtpHost?: string;

  @ApiPropertyOptional({ description: 'SMTP port (EMAIL)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  smtpPort?: number;

  @ApiPropertyOptional({ enum: ['starttls', 'tls', 'none'] })
  @IsOptional()
  @IsIn(['starttls', 'tls', 'none'])
  smtpSecurity?: 'starttls' | 'tls' | 'none';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(254)
  smtpUser?: string;

  @ApiPropertyOptional({ description: 'Write-only SMTP password' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  smtpPassword?: string;

  @ApiPropertyOptional({ description: 'From email address (EMAIL)' })
  @IsOptional()
  @IsEmail()
  fromEmail?: string;

  @ApiPropertyOptional({ description: 'SMS gateway endpoint URL' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  apiUrl?: string;

  @ApiPropertyOptional({ description: 'Write-only SMS gateway API key' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  apiKey?: string;

  @ApiPropertyOptional({ description: 'Optional SMS auth header name (default Authorization)' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  authHeader?: string;

  @ApiPropertyOptional({ description: 'Rotate and return a one-time webhook signing secret' })
  @IsOptional()
  @IsBoolean()
  rotateWebhookSecret?: boolean;
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { PageQuery } from '../../common/pagination.js';
import { RequiredText } from '../../common/validators.js';
import { WhatsappDirection, WhatsappMessageStatus } from '../../generated/prisma/enums.js';

export class ConfigureWhatsappDto {
  @RequiredText(4, 64)
  wabaId!: string;

  @RequiredText(4, 64)
  phoneNumberId!: string;

  @RequiredText(7, 20)
  @Matches(/^\+?[\d\s()-]{7,20}$/, { message: 'Enter a valid WhatsApp business phone number' })
  displayPhone!: string;

  @ApiPropertyOptional({ description: 'Meta permanent system user access token (write-only, encrypted at rest)' })
  @IsOptional() @IsString() @MinLength(16) @MaxLength(2048)
  accessToken?: string;

  @ApiPropertyOptional({ description: 'Meta app secret for X-Hub-Signature-256 verification (write-only, encrypted at rest)' })
  @IsOptional() @IsString() @MinLength(8) @MaxLength(512)
  appSecret?: string;

  @ApiPropertyOptional({ description: 'Custom webhook verify token; hashed before storage (leave blank to keep existing)' })
  @IsOptional() @IsString() @MinLength(12) @MaxLength(128)
  verifyToken?: string;

  @ApiPropertyOptional({ description: 'Generate and return a new one-time webhook verify token' })
  @IsOptional() @IsBoolean()
  rotateVerifyToken?: boolean;

  @ApiPropertyOptional({ example: 'v22.0' })
  @IsOptional() @Matches(/^v\d{1,2}\.\d{1,2}$/, { message: 'apiVersion must look like v22.0' })
  apiVersion?: string;
}

export class SendWhatsappTestDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  patientId!: string;

  @RequiredText(1, 80)
  template!: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  @IsOptional() @IsObject()
  variables?: Record<string, string>;
}

export class WhatsappMessageQuery extends PageQuery {
  @ApiPropertyOptional({ enum: WhatsappDirection })
  @IsOptional() @IsIn(Object.values(WhatsappDirection))
  direction?: WhatsappDirection;

  @ApiPropertyOptional({ enum: WhatsappMessageStatus })
  @IsOptional() @IsIn(Object.values(WhatsappMessageStatus))
  status?: WhatsappMessageStatus;
}

export class StartOpenWaSessionDto {
  @ApiPropertyOptional({ description: 'Optional alphanumeric/hyphen OpenWA session name (3-50 chars)' })
  @IsOptional() @IsString() @MinLength(3) @MaxLength(50) @Matches(/^[a-zA-Z0-9-]+$/)
  sessionName?: string;
}

export class DisconnectOpenWaSessionDto {
  @ApiPropertyOptional({ default: false, description: 'When true, unlinks the WhatsApp device via /logout' })
  @IsOptional() @IsBoolean()
  logout?: boolean;
}

export const WHATSAPP_CONVERSATION_STATUSES = ['OPEN', 'PENDING', 'HANDED_OVER', 'RESOLVED', 'CLOSED', 'EXPIRED'] as const;
export type WhatsappConversationStatus = (typeof WHATSAPP_CONVERSATION_STATUSES)[number];

export const WHATSAPP_OWNER_TYPES = ['BOT', 'HUMAN'] as const;
export type WhatsappOwnerType = (typeof WHATSAPP_OWNER_TYPES)[number];

export class WhatsappConversationQuery extends PageQuery {
  @ApiPropertyOptional({ enum: WHATSAPP_CONVERSATION_STATUSES })
  @IsOptional() @IsIn(WHATSAPP_CONVERSATION_STATUSES)
  status?: WhatsappConversationStatus;

  @ApiPropertyOptional({ enum: WHATSAPP_OWNER_TYPES })
  @IsOptional() @IsIn(WHATSAPP_OWNER_TYPES)
  ownerType?: WhatsappOwnerType;

  @ApiPropertyOptional({ description: 'Search by patient name or last 4 phone digits' })
  @IsOptional() @IsString() @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional() @IsIn(['true', 'false'])
  unreadOnly?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional() @IsIn(['true', 'false'])
  assignedToMe?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional() @IsIn(['true', 'false'])
  unassignedOnly?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional() @IsIn(['true', 'false'])
  waitingOnly?: string;
}

export class ConversationOwnershipActionDto {
  @ApiPropertyOptional({ description: 'Optional optimistic locking version from the last conversation read' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  expectedVersion?: number;

  @ApiPropertyOptional({ maxLength: 240 })
  @IsOptional() @IsString() @MaxLength(240)
  reason?: string;
}

export class AssignConversationDto extends ConversationOwnershipActionDto {
  @ApiPropertyOptional({ nullable: true, format: 'uuid' })
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsUUID()
  assignedMembershipId!: string | null;
}

export class AddConversationNoteDto {
  @RequiredText(1, 1000)
  note!: string;
}

export class UpdateWhatsappConversationDto {
  @ApiPropertyOptional({ enum: WHATSAPP_CONVERSATION_STATUSES })
  @IsOptional() @IsIn(WHATSAPP_CONVERSATION_STATUSES)
  status?: WhatsappConversationStatus;

  @ApiPropertyOptional({ description: 'Pause or resume automated booking bot replies' })
  @IsOptional() @IsBoolean()
  automationPaused?: boolean;

  @ApiPropertyOptional({ nullable: true, format: 'uuid', description: 'Assign conversation to an active clinic staff member (null clears)' })
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsUUID()
  assignedMembershipId?: string | null;

  @ApiPropertyOptional({ description: 'Mark all unread inbound messages in this conversation as read' })
  @IsOptional() @IsBoolean()
  markRead?: boolean;
}

export class SendWhatsappReplyDto {
  @RequiredText(1, 2000)
  text!: string;
}

export class UpdateWhatsappAutomationDto {
  @ApiPropertyOptional({ enum: ['en', 'hi'], description: 'Default WhatsApp communication language when patient has not yet chosen one' })
  @IsOptional() @IsIn(['en', 'hi'])
  defaultLanguage?: 'en' | 'hi';

  @ApiPropertyOptional({ description: 'Enable interactive button/list menus (uses clean numbered plain-text fallback on OpenWA v0.42.1; never polls)' })
  @IsOptional() @IsBoolean()
  interactiveBookingEnabled?: boolean;

  @ApiPropertyOptional({ description: 'Enable automatic WhatsApp appointment confirmation when admin approves' })
  @IsOptional() @IsBoolean()
  approvalConfirmationEnabled?: boolean;

  @ApiPropertyOptional({ description: 'Enable automatic WhatsApp reminder before confirmed appointments' })
  @IsOptional() @IsBoolean()
  reminder2hEnabled?: boolean;

  @ApiPropertyOptional({ minimum: 15, maximum: 1440, description: 'Minutes before appointment start to send the primary reminder (default 120)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(15) @Max(1440)
  reminderLeadMinutes?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 120, description: 'Minutes of inactivity before prompting conversation resume (default 20)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(120)
  inactivityWarningMinutes?: number;

  @ApiPropertyOptional({ minimum: 15, maximum: 10080, description: 'Minutes before an active conversation expires (default 1440)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(15) @Max(10080)
  conversationExpiryMinutes?: number;

  @ApiPropertyOptional({ minimum: 15, maximum: 10080, description: 'Minutes after inactivity within which resume is offered (default 1440)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(15) @Max(10080)
  resumeWindowMinutes?: number;
}

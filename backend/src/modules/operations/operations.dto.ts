import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min,
} from 'class-validator';
import { PageQuery } from '../../common/pagination.js';
import { RequiredText } from '../../common/validators.js';
import { OptionalDay } from '../scheduling/time.js';
import {
  CheckInMethod, NoShowReason, NoShowReviewStatus, QueuePriority, QueueStatus, WaitlistStatus,
} from '../../generated/prisma/enums.js';

export const WAITLIST_TIME_WINDOWS = ['ANY', 'MORNING', 'AFTERNOON', 'EVENING'] as const;
export type WaitlistTimeWindow = (typeof WAITLIST_TIME_WINDOWS)[number];

export class CreateWaitlistDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() branchId!: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() doctorId?: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() patientId!: string;
  @ApiPropertyOptional({ maxLength: 120 }) @IsOptional() @IsString() @MaxLength(120) specialty?: string;
  @ApiProperty({ example: '2027-01-05' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) preferredDate!: string;
  @ApiPropertyOptional({ enum: WAITLIST_TIME_WINDOWS, default: 'ANY' })
  @IsOptional() @IsIn(WAITLIST_TIME_WINDOWS) preferredTimeWindow?: WaitlistTimeWindow;
  @ApiPropertyOptional({ enum: ['en', 'hi'], default: 'en' })
  @IsOptional() @IsIn(['en', 'hi']) preferredLanguage?: 'en' | 'hi';
  @ApiPropertyOptional({ enum: QueuePriority, default: QueuePriority.NORMAL })
  @IsOptional() @IsEnum(QueuePriority) priority?: QueuePriority;
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @ApiPropertyOptional({ description: 'Optional expiration timestamp (defaults to end of preferred date)' })
  @IsOptional() @IsDateString() expiresAt?: string;
}

export class UpdateWaitlistDto {
  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional() @IsUUID() doctorId?: string;
  @ApiPropertyOptional({ example: '2027-01-06' })
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) preferredDate?: string;
  @ApiPropertyOptional({ enum: WAITLIST_TIME_WINDOWS })
  @IsOptional() @IsIn(WAITLIST_TIME_WINDOWS) preferredTimeWindow?: WaitlistTimeWindow;
  @ApiPropertyOptional({ enum: ['en', 'hi'] })
  @IsOptional() @IsIn(['en', 'hi']) preferredLanguage?: 'en' | 'hi';
  @ApiPropertyOptional({ enum: QueuePriority })
  @IsOptional() @IsEnum(QueuePriority) priority?: QueuePriority;
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class WaitlistQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() doctorId?: string;
  @ApiPropertyOptional({ enum: WaitlistStatus }) @IsOptional() @IsEnum(WaitlistStatus) status?: WaitlistStatus;
  @ApiPropertyOptional({ enum: QueuePriority }) @IsOptional() @IsEnum(QueuePriority) priority?: QueuePriority;
  @OptionalDay() date?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) search?: string;
}

export class ManualOfferDto {
  @ApiProperty({ description: 'Slot start timestamp (ISO-8601 UTC)' }) @IsDateString() startsAt!: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() doctorId?: string;
  @ApiPropertyOptional({ minimum: 5, maximum: 240 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(240) durationMinutes?: number;
}

export class DeclineOfferDto {
  @ApiPropertyOptional({ maxLength: 240 }) @IsOptional() @IsString() @MaxLength(240) reason?: string;
}

export class CreateWalkInDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() branchId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() doctorId!: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'Use an existing patient record' })
  @IsOptional() @IsUUID() patientId?: string;
  @ApiPropertyOptional({ description: 'Full name when registering a new walk-in patient' })
  @IsOptional() @IsString() @MaxLength(160) patientName?: string;
  @ApiPropertyOptional({ description: 'Phone number for new patient or lookup' })
  @IsOptional() @IsString() @MaxLength(24) patientPhone?: string;
  @ApiPropertyOptional({ enum: ['SELF', 'FATHER', 'MOTHER', 'SPOUSE', 'CHILD', 'OTHER'] })
  @IsOptional() @IsIn(['SELF', 'FATHER', 'MOTHER', 'SPOUSE', 'CHILD', 'OTHER'])
  familyRelationship?: 'SELF' | 'FATHER' | 'MOTHER' | 'SPOUSE' | 'CHILD' | 'OTHER';
  @ApiPropertyOptional({ description: 'Create a separate family record even if phone matches an existing patient' })
  @IsOptional() @IsBoolean() allowSharedPhone?: boolean;
  @ApiPropertyOptional({ description: 'Optional requested slot start time; defaults to next free slot today' })
  @IsOptional() @IsDateString() startsAt?: string;
  @ApiPropertyOptional({ maxLength: 60 }) @IsOptional() @IsString() @MaxLength(60) appointmentType?: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) visitReason?: string;
  @ApiPropertyOptional({ enum: QueuePriority, default: QueuePriority.NORMAL })
  @IsOptional() @IsEnum(QueuePriority) priority?: QueuePriority;
  @ApiPropertyOptional({ default: true, description: 'Immediately check in and assign a queue number' })
  @IsOptional() @IsBoolean() autoCheckIn?: boolean;
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class WalkInQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() doctorId?: string;
  @OptionalDay() date?: string;
}

export class CheckInDto {
  @ApiPropertyOptional({ enum: CheckInMethod, default: CheckInMethod.RECEPTION })
  @IsOptional() @IsEnum(CheckInMethod) method?: CheckInMethod;
  @ApiPropertyOptional({ default: false, description: 'Allow authorized late arrival check-in past grace window' })
  @IsOptional() @IsBoolean() allowLate?: boolean;
  @ApiPropertyOptional({ maxLength: 240 }) @IsOptional() @IsString() @MaxLength(240) notes?: string;
}

export class CheckOutDto {
  @ApiPropertyOptional({ maxLength: 240 }) @IsOptional() @IsString() @MaxLength(240) notes?: string;
}

export class SelfCheckInDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() appointmentId!: string;
  @ApiProperty({ description: 'One-time check-in token issued by the clinic' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString() @IsNotEmpty() @MaxLength(128) token!: string;
  @ApiPropertyOptional({ enum: [CheckInMethod.QR_CODE, CheckInMethod.SELF_LINK], default: CheckInMethod.SELF_LINK })
  @IsOptional() @IsIn([CheckInMethod.QR_CODE, CheckInMethod.SELF_LINK]) method?: 'QR_CODE' | 'SELF_LINK';
}

export class QueueQuery {
  @OptionalDay() date?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() doctorId?: string;
  @ApiPropertyOptional({ enum: QueueStatus }) @IsOptional() @IsEnum(QueueStatus) status?: QueueStatus;
  @ApiPropertyOptional({ enum: QueuePriority }) @IsOptional() @IsEnum(QueuePriority) priority?: QueuePriority;
  @ApiPropertyOptional({ enum: ['ALL', 'WALK_IN', 'BOOKED'], default: 'ALL' })
  @IsOptional() @IsIn(['ALL', 'WALK_IN', 'BOOKED']) appointmentType?: 'ALL' | 'WALK_IN' | 'BOOKED';
  @ApiPropertyOptional({ maxLength: 100, description: 'Search by token code, patient name, or appointment number' })
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}

export class QueueSummaryQuery {
  @OptionalDay() date?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() doctorId?: string;
}

export class QueueEligibleQuery {
  @OptionalDay() date?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() doctorId?: string;
}

export class CallNextDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() branchId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() doctorId!: string;
  @OptionalDay() date?: string;
}

export class QueueActionDto {
  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) expectedVersion?: number;
  @ApiPropertyOptional({ maxLength: 240 })
  @IsOptional() @IsString() @MaxLength(240) reason?: string;
}

export class ReorderQueueDto {
  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) expectedVersion?: number;
  @ApiProperty({ minimum: -100, maximum: 100, description: 'Lower offset moves the token earlier within the same priority tier' })
  @Type(() => Number) @IsInt() @Min(-100) @Max(100) manualOrderOffset!: number;
  @RequiredText(3, 240) reason!: string;
}

export class ChangeQueuePriorityDto extends QueueActionDto {
  @ApiProperty({ enum: QueuePriority }) @IsEnum(QueuePriority) priority!: QueuePriority;
  @RequiredText(3, 240) priorityReason!: string;
}

export class NoShowReviewQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() doctorId?: string;
  @ApiPropertyOptional({ enum: NoShowReviewStatus }) @IsOptional() @IsEnum(NoShowReviewStatus) status?: NoShowReviewStatus;
  @OptionalDay() date?: string;
}

export class ConfirmNoShowDto {
  @ApiProperty({ enum: NoShowReason }) @IsEnum(NoShowReason) reason!: NoShowReason;
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class ExcuseNoShowDto {
  @RequiredText(3, 500) notes!: string;
}

export class NoShowAnalyticsQuery {
  @OptionalDay() from?: string;
  @OptionalDay() to?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() doctorId?: string;
}

import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean, IsEnum, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min,
} from 'class-validator';
import { PageQuery } from '../../common/pagination.js';
import { IfPresent, NullableText } from '../../common/validators.js';
import { AppointmentSource, AppointmentStatus } from '../../generated/prisma/enums.js';
import { OptionalDay } from '../scheduling/time.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

const IsInstant = () =>
  applyDecorators(
    ApiProperty({ example: '2030-01-07T04:30:00.000Z', description: 'ISO 8601 timestamp with timezone offset' }),
    IsISO8601({ strict: true }),
    Matches(/T\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/, {
      message: '$property must include a time and timezone offset',
    }),
  );

export class AppointmentAvailabilityQuery {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  doctorId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID()
  branchId?: string;

  @OptionalDay()
  from?: string;

  @OptionalDay()
  to?: string;

  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional() @Transform(trim) @IsString() @Length(1, 60)
  appointmentType?: string;

  @ApiPropertyOptional({ minimum: 5, maximum: 240, description: 'Minutes, if no appointmentType is given' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(240)
  duration?: number;
}

export class CreateHoldDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  doctorId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @IsInstant()
  startsAt!: string;

  @NullableText(60)
  appointmentType?: string | null;
}

export const STAFF_APPOINTMENT_SOURCES = ['ADMIN', 'RECEPTIONIST', 'INTERNAL_API'] as const;
export type StaffAppointmentSource = (typeof STAFF_APPOINTMENT_SOURCES)[number];

export class CreateAppointmentDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  doctorId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  patientId!: string;

  @IsInstant()
  startsAt!: string;

  @NullableText(60)
  appointmentType?: string | null;

  @NullableText(500)
  notes?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IfPresent() @IsUUID()
  holdId?: string;

  @ApiPropertyOptional({ enum: STAFF_APPOINTMENT_SOURCES })
  @IfPresent() @IsIn(STAFF_APPOINTMENT_SOURCES)
  source?: StaffAppointmentSource;
}

export class AppointmentListQuery extends PageQuery {
  @OptionalDay()
  from?: string;

  @OptionalDay()
  to?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID()
  doctorId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ enum: AppointmentStatus })
  @IsOptional() @IsEnum(AppointmentStatus)
  status?: AppointmentStatus;

  @ApiPropertyOptional({ enum: AppointmentSource })
  @IsOptional() @IsEnum(AppointmentSource)
  source?: AppointmentSource;

  @ApiPropertyOptional({ description: 'Search by patient name, appointment number, or full phone number' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  search?: string;
}

export class AppointmentSummaryQuery {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID()
  doctorId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID()
  branchId?: string;
}

export class PendingApprovalQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID()
  doctorId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID()
  branchId?: string;
}

export class RejectAppointmentDto {
  @ApiProperty({ maxLength: 500 })
  @Transform(trim) @IsString() @Length(1, 500)
  reason!: string;
}

export class SuggestAlternativeDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Optional doctor reassignment (admin or authorized receptionist only)' })
  @IfPresent() @IsUUID()
  doctorId?: string;

  @IsInstant()
  startsAt!: string;

  @NullableText(60)
  appointmentType?: string | null;

  @NullableText(500)
  reason?: string | null;
}

export class RescheduleRequestDto extends SuggestAlternativeDto {
  @ApiPropertyOptional({ description: 'Evaluate patient-facing reschedule policy and limits' })
  @IfPresent() @IsBoolean()
  asPatient?: boolean;

  @ApiPropertyOptional({ description: 'For admins/receptionists: true to swap immediately, false to propose a pending request' })
  @IfPresent() @IsBoolean()
  direct?: boolean;
}

export class ApproveRescheduleDto {
  @NullableText(500)
  note?: string | null;
}

export class CancelAppointmentDto {
  @ApiProperty({ maxLength: 500 })
  @Transform(trim) @IsString() @Length(1, 500)
  reason!: string;

  @ApiPropertyOptional({ description: 'Enforce patientCancelCutoffMinutes' })
  @IfPresent() @IsBoolean()
  asPatient?: boolean;
}

export class ReassignAppointmentPatientDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  patientId!: string;

  @NullableText(500)
  reason?: string | null;

  @ApiPropertyOptional({ default: false, description: 'Allow reassigning even when target patient has another active appointment' })
  @IfPresent() @IsBoolean()
  allowDuplicateActive?: boolean;
}

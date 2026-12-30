import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean, IsEmail, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf,
} from 'class-validator';
import { PageQuery } from '../../common/pagination.js';
import { IfPresent, NullablePhone, NullableText, PatchText, RequiredText } from '../../common/validators.js';
import {
  ConsentAction, ConsentGiver, ConsentMethod, ConsentPurpose, ErasureStatus, PatientGender, PatientRegistrationSource,
} from '../../generated/prisma/enums.js';

const hasValue = (_o: unknown, v: unknown) => v !== undefined && v !== null;
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const parseQueryBool = ({ value }: { value: unknown }) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

const NullableEmail = () =>
  applyDecorators(
    ApiPropertyOptional({ nullable: true, type: String }),
    Transform(({ value }: { value: unknown }) => {
      if (typeof value !== 'string') return value;
      const normalized = value.trim().toLowerCase();
      return normalized === '' ? null : normalized;
    }),
    ValidateIf(hasValue),
    IsEmail(),
    MaxLength(254),
  );

const NullableDate = () =>
  applyDecorators(
    ApiPropertyOptional({ nullable: true, type: String, example: '1990-05-20', format: 'date' }),
    Transform(({ value }: { value: unknown }) => {
      if (typeof value !== 'string') return value;
      const trimmed = value.trim();
      return trimmed === '' ? null : trimmed;
    }),
    ValidateIf(hasValue),
    Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'dateOfBirth must be a date such as 1990-05-20' }),
    IsISO8601({ strict: true }, { message: 'dateOfBirth must be a date that exists' }),
  );

const NullableGender = () =>
  applyDecorators(
    ApiPropertyOptional({ nullable: true, enum: PatientGender }),
    Transform(({ value }: { value: unknown }) => (value === '' ? null : value)),
    ValidateIf(hasValue),
    IsIn(Object.values(PatientGender)),
  );

export class PatientQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Part of the name' }) @IsOptional() @IsString() @Matches(/^.{2,100}$/)
  search?: string;

  /** Exact match only: numbers are stored encrypted. */
  @NullablePhone() phone?: string | null;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional() @Transform(parseQueryBool) @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ enum: PatientRegistrationSource })
  @IsOptional() @IsIn(Object.values(PatientRegistrationSource))
  registrationSource?: PatientRegistrationSource;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional() @Transform(parseQueryBool) @IsBoolean()
  isVerified?: boolean;
}

export class PatientSearchQuery {
  @ApiPropertyOptional({ description: 'Part of the name (min 2 chars) or complete phone number' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ default: 10, minimum: 1, maximum: 50 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50)
  limit = 10;
}

export const FAMILY_RELATIONSHIPS = ['SELF', 'FATHER', 'MOTHER', 'SPOUSE', 'CHILD', 'OTHER'] as const;
export type FamilyRelationship = (typeof FAMILY_RELATIONSHIPS)[number];

const NullableFamilyRelationship = () =>
  applyDecorators(
    ApiPropertyOptional({ nullable: true, enum: FAMILY_RELATIONSHIPS }),
    Transform(({ value }: { value: unknown }) => (value === '' ? null : value)),
    ValidateIf(hasValue),
    IsIn(FAMILY_RELATIONSHIPS),
  );

export class CreatePatientDto {
  @RequiredText(2, 160) fullName!: string;
  @NullablePhone() phone?: string | null;
  @NullableEmail() email?: string | null;
  @NullableDate() dateOfBirth?: string | null;
  @NullableGender() gender?: PatientGender | null;
  @NullableFamilyRelationship() familyRelationship?: FamilyRelationship | null;
  @NullableText(255) addressLine?: string | null;
  @NullableText(100) city?: string | null;
  @NullableText(100) state?: string | null;
  @NullableText(12) postalCode?: string | null;
  @ApiPropertyOptional() @IfPresent() @IsBoolean() isMinor?: boolean;
  @ApiPropertyOptional({ description: 'Whether staff verified identity at registration (defaults to true for manual desk registration)' })
  @IfPresent() @IsBoolean() isVerified?: boolean;
  @NullableText(2000) internalNotes?: string | null;
  @ApiPropertyOptional({ default: false, description: 'Allow registering even when another active patient has the same phone number' })
  @IfPresent() @IsBoolean() allowDuplicatePhone?: boolean;
}

export class UpdatePatientDto {
  @PatchText(2, 160) fullName?: string;
  @NullablePhone() phone?: string | null;
  @NullableEmail() email?: string | null;
  @NullableDate() dateOfBirth?: string | null;
  @NullableGender() gender?: PatientGender | null;
  @NullableFamilyRelationship() familyRelationship?: FamilyRelationship | null;
  @NullableText(255) addressLine?: string | null;
  @NullableText(100) city?: string | null;
  @NullableText(100) state?: string | null;
  @NullableText(12) postalCode?: string | null;
  @NullableText(2000) internalNotes?: string | null;
  @ApiPropertyOptional() @IfPresent() @IsBoolean() isMinor?: boolean;
  @ApiPropertyOptional() @IfPresent() @IsBoolean() isActive?: boolean;
}

export class VerifyPatientDto {
  @ApiPropertyOptional({ default: true })
  @IfPresent() @IsBoolean()
  verified?: boolean;
}

export const PATIENT_APPOINTMENT_BUCKETS = ['upcoming', 'history', 'cancelled', 'all'] as const;
export type PatientAppointmentBucket = (typeof PATIENT_APPOINTMENT_BUCKETS)[number];

export class PatientAppointmentsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: [...PATIENT_APPOINTMENT_BUCKETS], default: 'all' })
  @IsOptional() @IsIn(PATIENT_APPOINTMENT_BUCKETS)
  bucket: PatientAppointmentBucket = 'all';
}

export class MergePatientDto {
  @ApiProperty({ format: 'uuid', description: 'Surviving patient record to merge into' })
  @IsUUID() targetPatientId!: string;

  @RequiredText(3, 500) reason!: string;
}

export class RecordConsentDto {
  @ApiProperty({ enum: ConsentPurpose }) @IsIn(Object.values(ConsentPurpose)) purpose!: ConsentPurpose;
  @ApiProperty({ enum: ConsentAction }) @IsIn(Object.values(ConsentAction)) action!: ConsentAction;
  @ApiProperty({ enum: ConsentMethod }) @IsIn(Object.values(ConsentMethod)) method!: ConsentMethod;
  @ApiProperty({ enum: ConsentGiver }) @IsIn(Object.values(ConsentGiver)) givenBy!: ConsentGiver;
  @ApiPropertyOptional({ description: 'Notice that was shown. Required to grant.' }) @IfPresent() @IsUUID() noticeId?: string;
  @NullableText(160) guardianName?: string | null;
}

export class PublishNoticeDto {
  @ApiProperty({ example: 'en' }) @Matches(/^[a-z]{2,3}(-[A-Z]{2})?$/) language!: string;
  @RequiredText(50, 20_000) body!: string;
}

export class RetentionDto {
  @ApiProperty({ minimum: 365, maximum: 36_500 }) @IsInt() @Min(365) @Max(36_500) patientDays!: number;
  @ApiProperty({ description: 'Erase automatically when the period ends' }) @IsBoolean() autoErase!: boolean;
}

export class ErasureQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ErasureStatus }) @IsOptional() @IsIn(Object.values(ErasureStatus)) status?: ErasureStatus;
}

export class CompleteErasureDto {
  @ApiPropertyOptional({ description: 'Required when the retention period has not ended yet' })
  @PatchText(10, 500) reason?: string;
}

export class RejectErasureDto {
  @RequiredText(10, 500) reason!: string;
}

export class NoticeQuery {
  @ApiPropertyOptional({ default: 'en' }) @IsOptional() @Matches(/^[a-z]{2,3}(-[A-Z]{2})?$/) language = 'en';
}

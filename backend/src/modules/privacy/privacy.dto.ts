import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min } from 'class-validator';
import { PageQuery } from '../../common/pagination.js';
import { IfPresent, NullablePhone, NullableText, PatchText, RequiredText } from '../../common/validators.js';
import { ConsentAction, ConsentGiver, ConsentMethod, ConsentPurpose, ErasureStatus } from '../../generated/prisma/enums.js';

export class PatientQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Part of the name' }) @IsOptional() @IsString() @Matches(/^.{2,100}$/)
  search?: string;

  /** Exact match only: numbers are stored encrypted. */
  @NullablePhone() phone?: string | null;
}

export class CreatePatientDto {
  @RequiredText(2, 160) fullName!: string;
  @NullablePhone() phone?: string | null;
  @ApiPropertyOptional() @IfPresent() @IsBoolean() isMinor?: boolean;
}

export class UpdatePatientDto {
  @PatchText(2, 160) fullName?: string;
  @NullablePhone() phone?: string | null;
  @ApiPropertyOptional() @IfPresent() @IsBoolean() isMinor?: boolean;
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

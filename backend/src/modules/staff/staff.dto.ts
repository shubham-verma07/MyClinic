import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsBoolean, IsEmail, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength,
  Min, ValidateNested,
} from 'class-validator';
import { PageQuery } from '../../common/pagination.js';
import { IfPresent, NormalizeEmail, NullablePhone, NullableText, PatchText, RequiredText } from '../../common/validators.js';
import { ClinicRole, MembershipStatus } from '../../generated/prisma/enums.js';

const Roles = () => ApiProperty({ enum: ClinicRole, isArray: true });

export class DoctorProfileDto {
  @NullableText(120) specialization?: string | null;
  @NullableText(200) qualification?: string | null;
  @NullableText(60) registrationNumber?: string | null;
  @NullableText(2000) description?: string | null;

  @ApiPropertyOptional({ minimum: 5, maximum: 240, default: 15 })
  @IfPresent() @IsInt() @Min(5) @Max(240)
  consultationMinutes?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 120, default: 0, description: 'Kept free after each appointment' })
  @IfPresent() @IsInt() @Min(0) @Max(120)
  bufferMinutes?: number;

  @ApiPropertyOptional({ minimum: 5, maximum: 480, nullable: true, type: Number, description: 'From one slot start to the next. null: consultation plus buffer' })
  @IsOptional() @IsInt() @Min(5) @Max(480)
  slotIntervalMinutes?: number | null;
}

export class InviteStaffDto {
  @ApiProperty({ example: 'doctor@example.com' })
  @NormalizeEmail() @IsEmail() @MaxLength(254)
  email!: string;

  @RequiredText(2, 160) displayName!: string;
  @NullablePhone() phone?: string | null;

  @Roles() @IsArray() @ArrayNotEmpty() @ArrayUnique() @IsEnum(ClinicRole, { each: true })
  roles!: ClinicRole[];

  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IfPresent() @IsArray() @ArrayMaxSize(100) @ArrayUnique() @IsUUID(undefined, { each: true })
  branchIds?: string[];

  @ApiPropertyOptional({ type: DoctorProfileDto, description: 'Used only with the DOCTOR role' })
  @IfPresent() @ValidateNested() @Type(() => DoctorProfileDto)
  doctorProfile?: DoctorProfileDto;

  @ApiPropertyOptional({ description: 'Lets a receptionist change doctors\' schedules, breaks and leave' })
  @IfPresent() @IsBoolean()
  managesSchedules?: boolean;

  @ApiPropertyOptional({ description: 'Lets a receptionist approve, reject, or propose times for appointments' })
  @IfPresent() @IsBoolean()
  approvesAppointments?: boolean;
}

export class UpdateStaffDto {
  @PatchText(2, 160) displayName?: string;
  @NullablePhone() phone?: string | null;

  @ApiPropertyOptional({ enum: ClinicRole, isArray: true })
  @IfPresent() @IsArray() @ArrayNotEmpty() @ArrayUnique() @IsEnum(ClinicRole, { each: true })
  roles?: ClinicRole[];

  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IfPresent() @IsArray() @ArrayMaxSize(100) @ArrayUnique() @IsUUID(undefined, { each: true })
  branchIds?: string[];

  @ApiPropertyOptional({ type: DoctorProfileDto })
  @IfPresent() @ValidateNested() @Type(() => DoctorProfileDto)
  doctorProfile?: DoctorProfileDto;

  @ApiPropertyOptional({ description: 'Lets a receptionist change doctors\' schedules, breaks and leave' })
  @IfPresent() @IsBoolean()
  managesSchedules?: boolean;

  @ApiPropertyOptional({ description: 'Lets a receptionist approve, reject, or propose times for appointments' })
  @IfPresent() @IsBoolean()
  approvesAppointments?: boolean;
}

export class StaffQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ enum: ClinicRole }) @IsOptional() @IsEnum(ClinicRole) role?: ClinicRole;
  @ApiPropertyOptional({ enum: MembershipStatus }) @IsOptional() @IsEnum(MembershipStatus) status?: MembershipStatus;
}

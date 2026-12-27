import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsEmail, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PageQuery } from '../../common/pagination.js';
import { IfPresent, NormalizeEmail, NullablePhone, PatchText } from '../../common/validators.js';
import { DoctorProfileDto } from '../staff/staff.dto.js';

/** The web app sends a 256-pixel square, far below this. */
export const PHOTO_MAX_BYTES = 300 * 1024;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const BranchIds = () => (target: object, key: string) => {
  ArrayNotEmpty({ message: 'branchIds must name at least one branch' })(target, key);
  for (const rule of [IsArray(), ArrayMaxSize(100), ArrayUnique(), IsUUID(undefined, { each: true })]) rule(target, key);
};

export class CreateDoctorDto extends DoctorProfileDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Somebody who is already on the staff list. Otherwise send email and displayName.' })
  @IfPresent() @IsUUID() membershipId?: string;

  @ApiPropertyOptional({ example: 'doctor@example.com', description: 'Invites this person. An existing account is linked by its address.' })
  @IfPresent() @NormalizeEmail() @IsEmail() @MaxLength(254) email?: string;

  @PatchText(2, 160) displayName?: string;
  @NullablePhone() phone?: string | null;
  @ApiProperty({ type: [String], format: 'uuid' }) @BranchIds() branchIds!: string[];
}

export class UpdateDoctorDto extends DoctorProfileDto {
  @PatchText(2, 160) displayName?: string;
  @NullablePhone() phone?: string | null;
  @ApiPropertyOptional({ type: [String], format: 'uuid' }) @IfPresent() @BranchIds() branchIds?: string[];
}

export class DoctorQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Part of the name, email address or registration number' }) @IsOptional() @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) specialization?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ enum: ['ACTIVE', 'INACTIVE'] }) @IsOptional() @IsIn(['ACTIVE', 'INACTIVE']) status?: 'ACTIVE' | 'INACTIVE';
}

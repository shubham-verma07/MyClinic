import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsDefined, IsEmail, IsEnum, IsOptional, IsString, IsUrl, Length, Matches, MaxLength, ValidateIf, ValidateNested } from 'class-validator';
import { PageQuery } from '../../common/pagination.js';
import {
  IfPresent, NormalizeEmail, NullablePhone, NullableText, PatchText, PatchTimeZone, RequiredText,
} from '../../common/validators.js';
import { ClinicStatus } from '../../generated/prisma/enums.js';

const hasValue = (_o: unknown, v: unknown) => v !== undefined && v !== null;

const PatchClinicCode = () =>
  applyDecorators(
    ApiPropertyOptional({ example: 'SUNRISE', description: '2 to 10 uppercase letters or digits; locked once an appointment exists' }),
    Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value)),
    IfPresent(), IsString(), Matches(/^[A-Z0-9]{2,10}$/, { message: 'code must be 2 to 10 uppercase letters or digits' }),
  );

/** Contact fields shared by registration, platform edits and the clinic's own profile form. */
export class ClinicContactDto {
  @PatchTimeZone() timezone?: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @NormalizeEmail() @ValidateIf(hasValue) @IsEmail() @MaxLength(254)
  email?: string | null;

  @NullablePhone() phone?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, example: 'https://example.com' })
  @ValidateIf(hasValue) @IsUrl({ protocols: ['http', 'https'], require_protocol: true }) @MaxLength(255)
  website?: string | null;

  @NullableText(255) addressLine?: string | null;
  @NullableText(100) city?: string | null;
  @NullableText(100) state?: string | null;
  @NullableText(12) postalCode?: string | null;
}

export class UpdateClinicDto extends ClinicContactDto {
  @PatchText(2, 160) name?: string;
  @PatchClinicCode() code?: string;
}

export class ClinicAdminDto {
  @RequiredText(2, 160) displayName!: string;

  @ApiProperty() @NormalizeEmail() @IsEmail() @MaxLength(254)
  email!: string;
}

export class CreateClinicDto extends ClinicContactDto {
  @RequiredText(2, 160) name!: string;

  @ApiProperty({ example: 'sunrise-clinic', description: 'Permanent short name' })
  @IsString() @Length(3, 63)
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: 'slug may contain lower-case letters, digits and single hyphens' })
  slug!: string;

  @PatchClinicCode() code?: string;

  @ApiProperty({ type: ClinicAdminDto, description: 'First Clinic Admin; receives an invitation link' })
  @IsDefined() @ValidateNested() @Type(() => ClinicAdminDto)
  admin!: ClinicAdminDto;
}

export class ClinicQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ enum: ClinicStatus }) @IsOptional() @IsEnum(ClinicStatus) status?: ClinicStatus;
}

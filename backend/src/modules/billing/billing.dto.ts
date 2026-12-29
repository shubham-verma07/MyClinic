import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsUUID, Matches, Max, Min, ValidateIf } from 'class-validator';
import { IfPresent, NullableText, PatchText, RequiredText } from '../../common/validators.js';
import { SubscriptionStatus } from '../../generated/prisma/enums.js';

const OptionalPositiveLimit = () =>
  applyDecorators(
    ApiPropertyOptional({ nullable: true, type: Number, minimum: 1, maximum: 10_000 }),
    ValidateIf((_o: unknown, v: unknown) => v !== undefined && v !== null),
    Type(() => Number),
    IsInt(),
    Min(1),
    Max(10_000),
  );

export class CreatePlanDto {
  @ApiProperty({ example: 'starter' })
  @Matches(/^[a-z0-9][a-z0-9_-]{1,39}$/, { message: 'code must be lowercase letters, digits, _ or - (2-40 chars)' })
  code!: string;

  @RequiredText(2, 80)
  name!: string;

  @NullableText(300)
  description?: string | null;

  @ApiProperty({ description: 'Monthly price in minor units (paise)', minimum: 0 })
  @Type(() => Number) @IsInt() @Min(0) @Max(100_000_000)
  monthlyPrice!: number;

  @ApiPropertyOptional({ default: 'INR' })
  @IsOptional() @Matches(/^[A-Z]{3}$/)
  currency?: string;

  @OptionalPositiveLimit()
  maxBranches?: number | null;

  @OptionalPositiveLimit()
  maxStaff?: number | null;

  @OptionalPositiveLimit()
  maxDoctors?: number | null;
}

export class UpdatePlanDto {
  @PatchText(2, 80)
  name?: string;

  @NullableText(300)
  description?: string | null;

  @ApiPropertyOptional({ minimum: 0 })
  @IfPresent() @Type(() => Number) @IsInt() @Min(0) @Max(100_000_000)
  monthlyPrice?: number;

  @OptionalPositiveLimit()
  maxBranches?: number | null;

  @OptionalPositiveLimit()
  maxStaff?: number | null;

  @OptionalPositiveLimit()
  maxDoctors?: number | null;

  @ApiPropertyOptional()
  @IfPresent() @IsBoolean()
  isActive?: boolean;
}

export class AssignSubscriptionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  planId!: string;

  @ApiProperty({ enum: SubscriptionStatus })
  @IsIn(Object.values(SubscriptionStatus))
  status!: SubscriptionStatus;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  @ValidateIf((_o: unknown, v: unknown) => v !== undefined && v !== null)
  @IsISO8601()
  currentPeriodEnd?: string | null;
}

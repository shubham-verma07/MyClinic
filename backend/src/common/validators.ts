import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, IsTimeZone, Length, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimToNull = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  return value.trim() === '' ? null : value.trim();
};

/** Absent = leave unchanged. `null` is rejected, unlike with @IsOptional(). */
export const IfPresent = () => ValidateIf((_obj, value) => value !== undefined);

export const RequiredText = (min: number, max: number) =>
  applyDecorators(ApiProperty({ minLength: min, maxLength: max }), Transform(trim), IsString(), Length(min, max));

export const PatchText = (min: number, max: number) =>
  applyDecorators(
    ApiProperty({ required: false, minLength: min, maxLength: max }),
    Transform(trim), IfPresent(), IsString(), Length(min, max),
  );

/** Optional field that an empty string or null clears. */
export const NullableText = (max: number) =>
  applyDecorators(
    ApiProperty({ required: false, nullable: true, type: String, maxLength: max }),
    Transform(trimToNull), ValidateIf((_o, v) => v !== undefined && v !== null), IsString(), MaxLength(max),
  );

export function compactPhone(value: string): string {
  const compact = value.replace(/[\s()-]/g, '');
  return /^[6-9]\d{9}$/.test(compact) ? `+91${compact}` : compact;
}

export function normalizeValidPhone(value: string): string | null {
  const compact = compactPhone(value);
  return /^\+[1-9]\d{7,14}$/.test(compact) ? compact : null;
}

export const NullablePhone = () =>
  applyDecorators(
    ApiProperty({ required: false, nullable: true, type: String, example: '+919876543210' }),
    Transform(({ value }: { value: unknown }) => {
      if (typeof value !== 'string') return value;
      const compact = value.replace(/[\s()-]/g, '');
      if (compact === '') return null;
      return compactPhone(compact);
    }),
    ValidateIf((_o, v) => v !== undefined && v !== null),
    Matches(/^\+[1-9]\d{7,14}$/, { message: 'phone must be a valid number, for example +919876543210' }),
  );

export const PatchTimeZone = () =>
  applyDecorators(
    ApiProperty({ required: false, example: 'Asia/Kolkata' }),
    IfPresent(), IsString(), MaxLength(64), IsTimeZone({ message: 'timezone must be a valid IANA time zone' }),
  );

export const NormalizeEmail = () =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value));

/** Length over composition rules (NIST SP 800-63B). Upper bound caps hashing cost. */
export const NewPassword = () =>
  applyDecorators(
    ApiProperty({ minLength: 12, maxLength: 128 }),
    IsString(),
    MinLength(12, { message: 'password must be at least 12 characters' }),
    MaxLength(128, { message: 'password must be at most 128 characters' }),
  );

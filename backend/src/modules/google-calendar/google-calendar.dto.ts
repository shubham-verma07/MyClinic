import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsOptional, IsString, IsUUID, Length, MaxLength } from 'class-validator';
import { PageQuery } from '../../common/pagination.js';
import { IfPresent, NullableText } from '../../common/validators.js';
import {
  CalendarCancelPolicy,
  CalendarConflictStatus,
  CalendarEventPrivacy,
  CalendarJobStatus,
  CalendarUnavailablePolicy,
} from '../../generated/prisma/enums.js';

const parseQueryBool = ({ value }: { value: unknown }) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

export class SelectGoogleCalendarDto {
  @ApiProperty({ description: 'Google Calendar ID (e.g. "primary" or secondary calendar ID)' })
  @IsString() @Length(1, 255)
  calendarId!: string;

  @ApiPropertyOptional({ description: 'Display name of the calendar' })
  @IfPresent() @IsString() @MaxLength(255)
  calendarName?: string;

  @ApiPropertyOptional()
  @IfPresent() @IsBoolean()
  autoSyncEnabled?: boolean;

  @ApiPropertyOptional({ enum: CalendarEventPrivacy, default: CalendarEventPrivacy.REFERENCE_ONLY })
  @IfPresent() @IsEnum(CalendarEventPrivacy)
  eventPrivacyMode?: CalendarEventPrivacy;

  @ApiPropertyOptional({ enum: CalendarCancelPolicy, default: CalendarCancelPolicy.DELETE })
  @IfPresent() @IsEnum(CalendarCancelPolicy)
  cancelPolicy?: CalendarCancelPolicy;

  @ApiPropertyOptional({ enum: CalendarUnavailablePolicy, default: CalendarUnavailablePolicy.WARN })
  @IfPresent() @IsEnum(CalendarUnavailablePolicy)
  unavailablePolicy?: CalendarUnavailablePolicy;
}

export class UpdateGoogleSettingsDto {
  @ApiPropertyOptional()
  @IfPresent() @IsBoolean()
  autoSyncEnabled?: boolean;

  @ApiPropertyOptional({ enum: CalendarEventPrivacy })
  @IfPresent() @IsEnum(CalendarEventPrivacy)
  eventPrivacyMode?: CalendarEventPrivacy;

  @ApiPropertyOptional({ enum: CalendarCancelPolicy })
  @IfPresent() @IsEnum(CalendarCancelPolicy)
  cancelPolicy?: CalendarCancelPolicy;

  @ApiPropertyOptional({ enum: CalendarUnavailablePolicy })
  @IfPresent() @IsEnum(CalendarUnavailablePolicy)
  unavailablePolicy?: CalendarUnavailablePolicy;
}

export class TriggerSyncQuery {
  @ApiPropertyOptional({ type: Boolean, description: 'Force a full resynchronization instead of incremental sync' })
  @IsOptional() @Transform(parseQueryBool) @IsBoolean()
  full?: boolean;
}

export class ConflictListQuery extends PageQuery {
  @ApiPropertyOptional({ enum: CalendarConflictStatus })
  @IsOptional() @IsEnum(CalendarConflictStatus)
  status?: CalendarConflictStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID()
  doctorId?: string;
}

export class ResolveConflictDto {
  @NullableText(500)
  note?: string | null;
}

export class SyncLogListQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID()
  doctorId?: string;

  @ApiPropertyOptional({ description: 'Filter by log status (SUCCESS, ERROR, SKIPPED, CONFLICT)' })
  @IsOptional() @IsString() @MaxLength(20)
  status?: string;
}

export class SyncJobListQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID()
  doctorId?: string;

  @ApiPropertyOptional({ enum: CalendarJobStatus })
  @IsOptional() @IsEnum(CalendarJobStatus)
  status?: CalendarJobStatus;
}

import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Sse,
  type MessageEvent,
} from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { Observable, filter } from 'rxjs';
import { CurrentClinic, Public, RequirePermission } from '../../common/access.js';
import type { ClinicContext } from '../../common/access.js';
import { RequiredText } from '../../common/validators.js';
import { QueueResetPolicy, QueueSessionStatus, TvDisplayTheme } from '../../generated/prisma/enums.js';
import { OptionalDay } from '../scheduling/time.js';
import { QueueConfigService } from './queue-config.service.js';
import { QueueEventsService } from './queue-events.service.js';
import { QueueViewsService } from './queue-views.service.js';

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

class DoctorRoomDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() branchId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() doctorProfileId!: string;
  @RequiredText(1, 60) consultationRoom!: string;
  @ApiPropertyOptional({ maxLength: 12, nullable: true }) @IsOptional() @IsString() @MaxLength(12) tokenPrefix?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

class UpdateQueueSettingsDto {
  @ApiPropertyOptional({ format: 'uuid', nullable: true }) @IsOptional() @IsUUID() branchId?: string | null;
  @ApiPropertyOptional({ maxLength: 12 }) @IsOptional() @IsString() @MaxLength(12) tokenPrefix?: string;
  @ApiPropertyOptional({ minimum: 2, maximum: 5 }) @IsOptional() @Type(() => Number) @IsInt() @Min(2) @Max(5) numberPadding?: number;
  @ApiPropertyOptional({ enum: QueueResetPolicy }) @IsOptional() @IsEnum(QueueResetPolicy) resetPolicy?: QueueResetPolicy;
  @ApiPropertyOptional({ minimum: 5, maximum: 240 }) @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(240) defaultConsultationMinutes?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() useObservedDuration?: boolean;
  @ApiPropertyOptional({ minimum: 1, maximum: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) minObservedSamples?: number;
  @ApiPropertyOptional({ example: '09:00' }) @IsOptional() @Matches(/^([01]\d|2[0-3]):([0-5]\d)$/) operatingHoursStart?: string;
  @ApiPropertyOptional({ example: '20:00' }) @IsOptional() @Matches(/^([01]\d|2[0-3]):([0-5]\d)$/) operatingHoursEnd?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() syncAppointmentOnComplete?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() patientAccessEnabled?: boolean;
  @ApiPropertyOptional({ minimum: 1, maximum: 12 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12) tvShowNextCount?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() tvShowDoctorNames?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() tvAudioEnabled?: boolean;
  @ApiPropertyOptional({ minimum: 3, maximum: 120 }) @IsOptional() @Type(() => Number) @IsInt() @Min(3) @Max(120) tvRotationSeconds?: number;
  @ApiPropertyOptional({ enum: TvDisplayTheme }) @IsOptional() @IsEnum(TvDisplayTheme) tvTheme?: TvDisplayTheme;
  @ApiPropertyOptional({ maxLength: 240, nullable: true }) @IsOptional() @IsString() @MaxLength(240) tvAnnouncementText?: string | null;
  @ApiPropertyOptional({ type: [DoctorRoomDto] })
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => DoctorRoomDto)
  doctorRooms?: DoctorRoomDto[];
}

class SetSessionStatusDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() branchId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() doctorId!: string;
  @OptionalDay() date?: string;
  @ApiProperty({ enum: QueueSessionStatus }) @IsEnum(QueueSessionStatus) status!: QueueSessionStatus;
  @ApiPropertyOptional({ maxLength: 60, nullable: true }) @IsOptional() @IsString() @MaxLength(60) consultationRoom?: string | null;
}

class CreateDisplayTokenDto {
  @RequiredText(2, 100) label!: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true }) @IsOptional() @IsUUID() branchId?: string | null;
  @ApiPropertyOptional({ format: 'uuid', nullable: true }) @IsOptional() @IsUUID() doctorProfileId?: string | null;
  @ApiPropertyOptional({ minimum: 1, maximum: 3650, nullable: true }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(3650) expiresInDays?: number | null;
}

class QueueSettingsQuery {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() branchId?: string;
}

@ApiTags('queue-settings')
@Controller('queue')
export class QueueSettingsController {
  constructor(private readonly config: QueueConfigService) {}

  @Get('settings')
  @RequirePermission('clinic:read')
  @ApiOperation({ summary: 'Read effective queue settings, doctor rooms, clinic timezone, and TV display tokens' })
  getSettings(@CurrentClinic() ctx: ClinicContext, @Query() q: QueueSettingsQuery) {
    return this.config.getSettings(ctx, q.branchId);
  }

  @Put('settings')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Update clinic or branch queue settings and doctor consultation rooms' })
  updateSettings(@CurrentClinic() ctx: ClinicContext, @Body() dto: UpdateQueueSettingsDto) {
    return this.config.updateSettings(ctx, dto);
  }

  @Post('sessions/status')
  @HttpCode(200)
  @RequirePermission('appointment:manage', 'appointment:approve')
  @ApiOperation({ summary: 'Open, pause, or close a daily doctor queue session' })
  setSessionStatus(@CurrentClinic() ctx: ClinicContext, @Body() dto: SetSessionStatusDto) {
    return this.config.setSessionStatus(ctx, dto);
  }

  @Post('display-tokens')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Create a revocable CSPRNG token for a waiting-room TV display (shown once)' })
  createDisplayToken(@CurrentClinic() ctx: ClinicContext, @Body() dto: CreateDisplayTokenDto) {
    return this.config.createDisplayToken(ctx, dto);
  }

  @Delete('display-tokens/:id')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Revoke a waiting-room TV display token immediately' })
  revokeDisplayToken(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.config.revokeDisplayToken(ctx, id);
  }
}

@ApiTags('public')
@Controller('public/queue')
export class PublicQueueController {
  constructor(
    private readonly views: QueueViewsService,
    private readonly config: QueueConfigService,
    private readonly events: QueueEventsService,
  ) {}

  @Get('track/:token')
  @Public()
  @ApiOperation({ summary: 'Public Mera Number patient queue tracking snapshot (opaque token, zero medical PII)' })
  track(@Param('token') token: string) {
    return this.views.getPublicTracking(token);
  }

  @Sse('track/:token/stream')
  @Public()
  @ApiOperation({ summary: 'Public SSE stream scoped strictly to one opaque patient queue token' })
  trackStream(@Param('token') token: string): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let unsub: (() => void) | undefined;
      let cancelled = false;
      void this.config.resolveTrackingToken(token).then((resolved) => {
        if (cancelled || !resolved) {
          subscriber.complete();
          return;
        }
        unsub = this.events.subscribe(resolved.tenantId, (event) => {
          if (
            event.event === 'queue.config_updated'
            || (event.branchId === resolved.branchId && event.doctorProfileId === resolved.doctorProfileId)
          ) {
            subscriber.next({ data: { event: event.event, at: event.at } });
          }
        });
      });
      return () => {
        cancelled = true;
        unsub?.();
      };
    }).pipe(filter(() => true));
  }

  @Get('display/:token')
  @Public()
  @ApiOperation({ summary: 'Public TV display queue board snapshot (revocable token, zero patient PII)' })
  display(@Param('token') token: string) {
    return this.views.getPublicDisplay(token);
  }

  @Sse('display/:token/stream')
  @Public()
  @ApiOperation({ summary: 'Public SSE stream scoped strictly to one revocable TV display token' })
  displayStream(@Param('token') token: string): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let unsub: (() => void) | undefined;
      let cancelled = false;
      void this.config.resolveDisplayToken(token).then((resolved) => {
        if (cancelled || !resolved) {
          subscriber.complete();
          return;
        }
        unsub = this.events.subscribe(resolved.tenantId, (event) => {
          const matchesBranch = !resolved.branchId || !event.branchId || event.branchId === resolved.branchId;
          const matchesDoc = !resolved.doctorProfileId || !event.doctorProfileId || event.doctorProfileId === resolved.doctorProfileId;
          if (matchesBranch && matchesDoc) {
            subscriber.next({ data: { event: event.event, at: event.at } });
          }
        });
      });
      return () => {
        cancelled = true;
        unsub?.();
      };
    }).pipe(filter(() => true));
  }
}

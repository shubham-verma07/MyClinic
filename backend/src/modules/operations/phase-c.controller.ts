import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query,
} from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsObject,
  IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { CurrentClinic, Public, RequirePermission } from '../../common/access.js';
import type { ClinicContext } from '../../common/access.js';
import { RequiredText } from '../../common/validators.js';
import { FeedbackSentiment } from '../../generated/prisma/enums.js';
import { OptionalDay } from '../scheduling/time.js';
import { AlternativesService } from './alternatives.service.js';
import { DoctorSubstitutionService } from './doctor-substitution.service.js';
import { FeedbackService } from './feedback.service.js';
import { WAITLIST_TIME_WINDOWS, type WaitlistTimeWindow } from './operations.dto.js';
import { RebookingService } from './rebooking.service.js';
import { WaitingListService } from './waiting-list.service.js';

const Id = (name = 'id') => Param(name, ParseUUIDPipe);
const parseBool = ({ value }: { value: unknown }) => value === true || value === 'true';

class AffectedQuery {
  @ApiProperty({ format: 'uuid' }) @IsUUID() doctorId!: string;
  @OptionalDay() from?: string;
  @OptionalDay() to?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() branchId?: string;
}

class CreateSubDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() appointmentId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() proposedDoctorId!: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() proposedStartsAt?: string;
  @RequiredText(3, 240) reason!: string;
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() forceApply?: boolean;
  @ApiPropertyOptional({ minimum: 1, maximum: 168 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(168) expiryHours?: number;
}

class BulkSubDto {
  @ApiProperty({ type: [CreateSubDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @IsObject({ each: true })
  @ValidateNested({ each: true }) @Type(() => CreateSubDto)
  items!: CreateSubDto[];
}

class AlternativesQueryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() doctorId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() branchId!: string;
  @OptionalDay() date?: string;
  @ApiPropertyOptional({ enum: WAITLIST_TIME_WINDOWS }) @IsOptional() @IsIn(WAITLIST_TIME_WINDOWS) preferredTimeWindow?: WaitlistTimeWindow;
  @ApiPropertyOptional() @IsOptional() @Transform(parseBool) @IsBoolean() allowAlternativeDoctor?: boolean;
  @ApiPropertyOptional() @IsOptional() @Transform(parseBool) @IsBoolean() allowAlternativeBranch?: boolean;
  @ApiPropertyOptional({ minimum: 1, maximum: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) limit?: number;
}

class PreferenceDto {
  @ApiPropertyOptional({ enum: WAITLIST_TIME_WINDOWS, nullable: true }) @IsOptional() @IsIn(WAITLIST_TIME_WINDOWS) preferredTimeWindow?: WaitlistTimeWindow | null;
  @ApiPropertyOptional({ format: 'uuid', nullable: true }) @IsOptional() @IsUUID() preferredDoctorId?: string | null;
  @ApiPropertyOptional({ format: 'uuid', nullable: true }) @IsOptional() @IsUUID() preferredBranchId?: string | null;
  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @IsInt({ each: true }) preferredWeekdays?: number[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allowAlternativeDoctor?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allowAlternativeBranch?: boolean;
}

class SubmitFeedbackDto {
  @ApiProperty({ minimum: 1, maximum: 5 }) @Type(() => Number) @IsInt() @Min(1) @Max(5) overallRating!: number;
  @ApiPropertyOptional({ enum: FeedbackSentiment }) @IsOptional() @IsEnum(FeedbackSentiment) sentiment?: FeedbackSentiment;
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) bookingRating?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) receptionRating?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) waitTimeRating?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) doctorRating?: number;
  @ApiPropertyOptional({ maxLength: 1000 }) @IsOptional() @IsString() @MaxLength(1000) comment?: string;
  @ApiPropertyOptional({ maxLength: 128 }) @IsOptional() @IsString() @MaxLength(128) token?: string;
}

class FeedbackFollowUpDto {
  @ApiProperty({ enum: ['REVIEWED', 'RESOLVED'] }) @IsIn(['REVIEWED', 'RESOLVED']) status!: 'REVIEWED' | 'RESOLVED';
  @ApiPropertyOptional({ maxLength: 1000 }) @IsOptional() @IsString() @MaxLength(1000) internalNote?: string;
}

class RebookDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() sourceAppointmentId!: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() doctorId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() branchId?: string;
  @ApiProperty() @IsDateString() startsAt!: string;
}

class ReleaseSlotDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() branchId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() doctorId!: string;
  @ApiProperty() @IsDateString() startsAt!: string;
  @ApiProperty() @IsDateString() endsAt!: string;
}

@ApiTags('doctor-substitutions')
@Controller('doctor-substitutions')
export class DoctorSubstitutionsController {
  constructor(private readonly subs: DoctorSubstitutionService) {}

  @Get('affected')
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'List active appointments affected by a doctor unavailability window' })
  affected(@CurrentClinic() ctx: ClinicContext, @Query() q: AffectedQuery) {
    return this.subs.findAffectedAppointments(ctx, q);
  }

  @Get('appointments/:appointmentId/suggest')
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Recommend eligible active substitute doctors for an appointment' })
  suggest(@CurrentClinic() ctx: ClinicContext, @Param('appointmentId', ParseUUIDPipe) appointmentId: string) {
    return this.subs.suggestSubstitutes(ctx, appointmentId);
  }

  @Get()
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'List doctor substitution requests and audit states' })
  list(@CurrentClinic() ctx: ClinicContext, @Query('status') status?: string, @Query('originalDoctorId') originalDoctorId?: string) {
    return this.subs.listRequests(ctx, status || undefined, originalDoctorId || undefined);
  }

  @Post('bulk-preview')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Preview conflicts for a batch of proposed doctor substitutions' })
  bulkPreview(@CurrentClinic() ctx: ClinicContext, @Body() dto: BulkSubDto) {
    return this.subs.bulkPreview(ctx, dto.items);
  }

  @Post('bulk')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Submit bulk doctor substitutions with isolated transactions and partial-success report' })
  bulkCreate(@CurrentClinic() ctx: ClinicContext, @Body() dto: BulkSubDto) {
    return this.subs.bulkCreate(ctx, dto.items);
  }

  @Post()
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Create a doctor substitution request (requires patient acceptance by default)' })
  create(@CurrentClinic() ctx: ClinicContext, @Body() dto: CreateSubDto) {
    return this.subs.createRequest(ctx, dto);
  }

  @Post(':id/accept')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Accept a pending doctor substitution and swap the doctor transactionally' })
  accept(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.subs.respond(ctx.tenantId, id, 'ACCEPT', { ctx });
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Reject a pending doctor substitution leaving original appointment intact' })
  reject(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.subs.respond(ctx.tenantId, id, 'REJECT', { ctx });
  }
}

@ApiTags('appointments')
@Controller('appointments')
export class AppointmentAutomationController {
  constructor(
    private readonly alternatives: AlternativesService,
    private readonly rebooking: RebookingService,
    private readonly waitlist: WaitingListService,
  ) {}

  // Registered before AppointmentsModule so static routes never match `:id`.
  @Get('alternatives')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Suggest smart ranked alternative slots using the canonical AvailabilityService' })
  getAlternatives(@CurrentClinic() ctx: ClinicContext, @Query() q: AlternativesQueryDto) {
    return this.alternatives.suggestAlternatives(ctx, q);
  }

  @Post('rebook')
  @RequirePermission('appointment:create')
  @ApiOperation({ summary: 'Quickly create a brand-new appointment from a previous visit (never reactivates old row)' })
  rebook(@CurrentClinic() ctx: ClinicContext, @Body() dto: RebookDto) {
    return this.rebooking.rebook(ctx, dto);
  }

  @Post('release-slot')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Manually trigger waiting-list matching for a newly released slot' })
  releaseSlot(@CurrentClinic() ctx: ClinicContext, @Body() dto: ReleaseSlotDto) {
    return this.waitlist.releaseSlot(ctx, dto);
  }
}

@ApiTags('patients')
@Controller('patients')
export class PatientAutomationController {
  constructor(
    private readonly alternatives: AlternativesService,
    private readonly rebooking: RebookingService,
  ) {}

  @Get(':id/rebooking-options')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'List eligible previous appointments and live availability for quick rebooking' })
  rebookingOptions(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.rebooking.getOptions(ctx, id);
  }

  @Get(':id/appointment-preferences')
  @RequirePermission('patient:read')
  @ApiOperation({ summary: 'Get optional saved scheduling preferences for a patient' })
  getPrefs(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.alternatives.getPreference(ctx, id);
  }

  @Put(':id/appointment-preferences')
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Save or update optional scheduling preferences for a patient' })
  putPrefs(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: PreferenceDto) {
    return this.alternatives.upsertPreference(ctx, id, dto);
  }

  @Delete(':id/appointment-preferences')
  @HttpCode(200)
  @RequirePermission('patient:manage')
  @ApiOperation({ summary: 'Clear saved scheduling preferences for a patient' })
  clearPrefs(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.alternatives.clearPreference(ctx, id);
  }
}

@ApiTags('feedback')
@Controller('feedback')
export class FeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @Get()
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'List post-appointment patient feedback entries (admin restricted)' })
  list(
    @CurrentClinic() ctx: ClinicContext,
    @Query('branchId') branchId?: string,
    @Query('doctorId') doctorId?: string,
    @Query('followUpStatus') followUpStatus?: string,
    @Query('status') status?: string,
  ) {
    return this.feedback.list(ctx, {
      branchId: branchId || undefined,
      doctorId: doctorId || undefined,
      followUpStatus: followUpStatus || undefined,
      status: status || undefined,
    });
  }

  @Get('analytics')
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Get aggregated feedback ratings, distribution, branch/doctor averages, and open follow-ups' })
  analytics(@CurrentClinic() ctx: ClinicContext) {
    return this.feedback.analytics(ctx);
  }

  @Post(':id/respond')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Record a patient feedback submission on behalf of an authorized desk workflow' })
  respond(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: SubmitFeedbackDto) {
    return this.feedback.submit(ctx.tenantId, id, dto, { ctx });
  }

  @Post(':id/follow-up')
  @HttpCode(200)
  @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Mark a negative feedback follow-up reviewed or resolved with a private internal note' })
  followUp(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: FeedbackFollowUpDto) {
    return this.feedback.followUp(ctx, id, dto.status, dto.internalNote);
  }
}

@ApiTags('public')
@Controller('public/clinics/:tenantId/feedback')
export class PublicFeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @Post(':id')
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Submit patient feedback using a one-time CSPRNG token' })
  submit(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Id() id: string, @Body() dto: SubmitFeedbackDto) {
    return this.feedback.submit(tenantId, id, dto, { requireToken: true });
  }
}

import {
  Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentClinic, RequirePermission } from '../../common/access.js';
import type { ClinicContext } from '../../common/access.js';
import { AppointmentsLifecycleService } from './appointments-lifecycle.service.js';
import {
  AppointmentAvailabilityQuery, AppointmentListQuery, AppointmentSummaryQuery, ApproveRescheduleDto,
  CancelAppointmentDto, CreateAppointmentDto, CreateHoldDto, PendingApprovalQuery, ReassignAppointmentPatientDto,
  RejectAppointmentDto, RescheduleRequestDto, SuggestAlternativeDto,
} from './appointments.dto.js';
import { AppointmentsService } from './appointments.service.js';

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

@ApiTags('appointments')
@Controller('appointments')
export class AppointmentsController {
  constructor(
    private readonly appointments: AppointmentsService,
    private readonly lifecycle: AppointmentsLifecycleService,
  ) {}

  // Static routes must stay above `:id` so Nest does not parse them as UUID params.
  @Get('availability')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Find available slots for a doctor and optional appointment type' })
  availability(@CurrentClinic() ctx: ClinicContext, @Query() q: AppointmentAvailabilityQuery) {
    return this.appointments.availability(ctx, q);
  }

  @Post('holds')
  @RequirePermission('appointment:create')
  @ApiOperation({ summary: 'Reserve a 10-minute checkout hold on a slot' })
  createHold(@CurrentClinic() ctx: ClinicContext, @Body() dto: CreateHoldDto) {
    return this.appointments.createHold(ctx, dto);
  }

  @Delete('holds/:id')
  @HttpCode(204)
  @RequirePermission('appointment:create')
  @ApiOperation({ summary: 'Release a checkout hold' })
  releaseHold(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.appointments.releaseHold(ctx, id);
  }

  @Get('summary')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'KPI counts for visible appointments' })
  summary(@CurrentClinic() ctx: ClinicContext, @Query() q: AppointmentSummaryQuery) {
    return this.appointments.summary(ctx, q);
  }

  @Get('pending-approval')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'List pending-approval appointments ordered soonest approval expiry first' })
  pendingApproval(@CurrentClinic() ctx: ClinicContext, @Query() q: PendingApprovalQuery) {
    return this.appointments.pendingApproval(ctx, q);
  }

  @Post()
  @RequirePermission('appointment:create')
  @ApiOperation({ summary: 'Book an appointment with optional hold consumption and idempotency key' })
  @ApiHeader({ name: 'Idempotency-Key', required: false, description: 'Replay-protection key (max 128 chars)' })
  create(
    @CurrentClinic() ctx: ClinicContext,
    @Body() dto: CreateAppointmentDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.appointments.create(ctx, dto, idempotencyKey);
  }

  @Get()
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'List visible appointments with masked patient phone numbers' })
  list(@CurrentClinic() ctx: ClinicContext, @Query() q: AppointmentListQuery) {
    return this.appointments.list(ctx, q);
  }

  @Get(':id')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Get appointment details with decrypted patient phone (logs VIEW access)' })
  get(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.appointments.get(ctx, id);
  }

  @Get(':id/history')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Get appointment status transitions, reschedule requests, and cancellation' })
  history(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.appointments.history(ctx, id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('appointment:approve')
  @ApiOperation({ summary: 'Approve a pending appointment after re-checking slot availability' })
  @ApiHeader({ name: 'Idempotency-Key', required: false, description: 'Replay-protection key (max 128 chars)' })
  approve(
    @CurrentClinic() ctx: ClinicContext,
    @Id() id: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.lifecycle.approve(ctx, id, idempotencyKey);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('appointment:approve')
  @ApiOperation({ summary: 'Reject a pending appointment or decline a pending reschedule request' })
  reject(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: RejectAppointmentDto) {
    return this.lifecycle.reject(ctx, id, dto);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermission('appointment:manage', 'appointment:approve')
  @ApiOperation({ summary: 'Mark a started confirmed appointment as completed' })
  complete(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.lifecycle.complete(ctx, id);
  }

  @Post(':id/no-show')
  @HttpCode(200)
  @RequirePermission('appointment:manage', 'appointment:approve')
  @ApiOperation({ summary: 'Mark a started confirmed appointment as no-show' })
  noShow(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.lifecycle.noShow(ctx, id);
  }

  @Post(':id/reschedule-request')
  @HttpCode(200)
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Request or directly perform a reschedule according to role and clinic policy' })
  rescheduleRequest(
    @CurrentClinic() ctx: ClinicContext,
    @Id() id: string,
    @Body() dto: RescheduleRequestDto,
  ) {
    return this.lifecycle.rescheduleRequest(ctx, id, dto);
  }

  @Post(':id/suggest-alternative')
  @HttpCode(200)
  @RequirePermission('appointment:approve')
  @ApiOperation({ summary: 'Suggest an alternative slot for a pending or confirmed appointment' })
  suggestAlternative(
    @CurrentClinic() ctx: ClinicContext,
    @Id() id: string,
    @Body() dto: SuggestAlternativeDto,
  ) {
    return this.lifecycle.suggestAlternative(ctx, id, dto);
  }

  @Post(':id/approve-reschedule')
  @HttpCode(200)
  @RequirePermission('appointment:approve')
  @ApiOperation({ summary: 'Approve a pending reschedule request and swap the appointment slot' })
  @ApiHeader({ name: 'Idempotency-Key', required: false, description: 'Replay-protection key (max 128 chars)' })
  approveReschedule(
    @CurrentClinic() ctx: ClinicContext,
    @Id() id: string,
    @Body() dto?: ApproveRescheduleDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.lifecycle.approveReschedule(ctx, id, dto ?? {}, idempotencyKey);
  }

  @Post(':id/reassign-patient')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Reassign an appointment to another active patient record with audit history' })
  reassignPatient(
    @CurrentClinic() ctx: ClinicContext,
    @Id() id: string,
    @Body() dto: ReassignAppointmentPatientDto,
  ) {
    return this.appointments.reassignPatient(ctx, id, dto);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Cancel an appointment with a required reason (never deletes the row)' })
  cancel(
    @CurrentClinic() ctx: ClinicContext,
    @Id() id: string,
    @Body() dto: CancelAppointmentDto,
  ) {
    return this.lifecycle.cancel(ctx, id, dto);
  }
}

import {
  Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Sse,
  type MessageEvent,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Observable, filter, map } from 'rxjs';
import { CurrentClinic, Public, RequirePermission } from '../../common/access.js';
import type { ClinicContext } from '../../common/access.js';
import { CheckInQueueService } from './check-in-queue.service.js';
import { NoShowService } from './no-show.service.js';
import {
  CallNextDto, ChangeQueuePriorityDto, CheckInDto, CheckOutDto, ConfirmNoShowDto, CreateWaitlistDto,
  CreateWalkInDto, DeclineOfferDto, ExcuseNoShowDto, ManualOfferDto, NoShowAnalyticsQuery,
  NoShowReviewQuery, QueueActionDto, QueueEligibleQuery, QueueQuery, QueueSummaryQuery, ReorderQueueDto,
  SelfCheckInDto, UpdateWaitlistDto, WaitlistQuery, WalkInQuery,
} from './operations.dto.js';
import { QueueEventsService } from './queue-events.service.js';
import { QueueViewsService } from './queue-views.service.js';
import { WaitingListService } from './waiting-list.service.js';
import { WalkInService } from './walk-in.service.js';

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

@ApiTags('waiting-list')
@Controller('waiting-list')
export class WaitingListController {
  constructor(private readonly waitlist: WaitingListService) {}

  @Post()
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Register a patient on the clinic waiting list' })
  create(@CurrentClinic() ctx: ClinicContext, @Body() dto: CreateWaitlistDto) {
    return this.waitlist.create(ctx, dto);
  }

  @Get()
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'List waiting-list entries with branch, doctor, status, date, and priority filters' })
  list(@CurrentClinic() ctx: ClinicContext, @Query() q: WaitlistQuery) {
    return this.waitlist.list(ctx, q);
  }

  @Post('offers/:id/accept')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Atomically accept a waiting-list slot offer and create the appointment' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  acceptOffer(
    @CurrentClinic() ctx: ClinicContext,
    @Id() id: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.waitlist.acceptOffer(ctx.tenantId, id, { ctx, idempotencyKey });
  }

  @Post('offers/:id/decline')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Decline a waiting-list slot offer and offer the slot to the next eligible patient' })
  declineOffer(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: DeclineOfferDto) {
    return this.waitlist.declineOffer(ctx.tenantId, id, dto, ctx);
  }

  @Get(':id')
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Get one waiting-list entry with offer history' })
  get(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.waitlist.get(ctx, id);
  }

  @Patch(':id')
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Update waiting-list preferences, priority, or notes' })
  update(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: UpdateWaitlistDto) {
    return this.waitlist.update(ctx, id, dto);
  }

  @Post(':id/pause')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Pause an active waiting-list entry' })
  pause(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.waitlist.setStatus(ctx, id, 'PAUSED');
  }

  @Post(':id/resume')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Resume a paused waiting-list entry' })
  resume(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.waitlist.setStatus(ctx, id, 'WAITING');
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Cancel/remove a waiting-list entry and release any active offer holds' })
  cancel(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.waitlist.setStatus(ctx, id, 'CANCELLED');
  }

  @Post(':id/offer')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Manually offer an available slot to a waiting-list entry' })
  manualOffer(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: ManualOfferDto) {
    return this.waitlist.manualOffer(ctx, id, dto);
  }
}

@ApiTags('appointments')
@Controller('appointments')
export class AppointmentOperationsController {
  constructor(
    private readonly walkIns: WalkInService,
    private readonly checkInQueue: CheckInQueueService,
    private readonly noShows: NoShowService,
  ) {}

  // Registered before AppointmentsModule so static `walk-in` never hits `:id`.
  @Post('walk-in')
  @RequirePermission('appointment:create')
  @ApiOperation({ summary: 'Register a walk-in appointment using the canonical scheduling engine' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  createWalkIn(
    @CurrentClinic() ctx: ClinicContext,
    @Body() dto: CreateWalkInDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.walkIns.create(ctx, dto, idempotencyKey);
  }

  @Get('walk-in')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'List walk-in appointments for a clinic day' })
  listWalkIns(@CurrentClinic() ctx: ClinicContext, @Query() q: WalkInQuery) {
    return this.walkIns.list(ctx, q);
  }

  @Post(':id/check-in')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Check in a confirmed appointment and assign an atomic daily queue number' })
  checkIn(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: CheckInDto) {
    return this.checkInQueue.checkIn(ctx, id, dto);
  }

  @Get(':id/check-in')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Get patient check-in and queue status for an appointment' })
  getCheckIn(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.checkInQueue.getCheckIn(ctx, id);
  }

  @Post(':id/check-in-token')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Issue a one-time self check-in token (SHA-256 hash persisted server-side)' })
  issueCheckInToken(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.checkInQueue.issueCheckInToken(ctx, id);
  }

  @Post(':id/check-out')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Record patient check-out timestamp for a checked-in appointment' })
  checkOut(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: CheckOutDto) {
    return this.checkInQueue.checkOut(ctx, id, dto);
  }

  @Post(':id/no-show/review')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Move an overdue confirmed appointment into pending no-show review' })
  reviewNoShow(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.noShows.markPendingReview(ctx, id);
  }

  @Post(':id/no-show/confirm')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Confirm a patient no-show with reason, audit entry, and consent-checked follow-up' })
  confirmNoShow(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: ConfirmNoShowDto) {
    return this.noShows.confirmNoShow(ctx, id, dto);
  }

  @Post(':id/no-show/excuse')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Mark an appointment absence as excused (excluded from confirmed no-show analytics)' })
  excuseNoShow(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: ExcuseNoShowDto) {
    return this.noShows.excuseNoShow(ctx, id, dto);
  }
}

@ApiTags('patient-queue')
@Controller('patient-queue')
export class PatientQueueController {
  constructor(
    private readonly queue: CheckInQueueService,
    private readonly views: QueueViewsService,
    private readonly events: QueueEventsService,
  ) {}

  @Get()
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Get the branch-wise / doctor-wise daily patient queue with positions and wait estimates' })
  list(@CurrentClinic() ctx: ClinicContext, @Query() q: QueueQuery) {
    return this.queue.listQueue(ctx, q);
  }

  @Get('summary')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Aaj Ka Hisaab: daily queue summary metrics by doctor, branch, status, and hour' })
  summary(@CurrentClinic() ctx: ClinicContext, @Query() q: QueueSummaryQuery) {
    return this.views.getDailySummary(ctx, q);
  }

  @Get('eligible-appointments')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Confirmed appointments for a day that do not yet have a queue token' })
  eligibleAppointments(@CurrentClinic() ctx: ClinicContext, @Query() q: QueueEligibleQuery) {
    return this.queue.eligibleAppointments(ctx, q);
  }

  @Sse('stream')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Server-Sent Events stream of tenant-scoped patient queue changes' })
  stream(@CurrentClinic() ctx: ClinicContext): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      const unsub = this.events.subscribe(ctx.tenantId, (event) => {
        subscriber.next({ data: event });
      });
      return () => unsub();
    }).pipe(
      filter(() => true),
      map((evt) => evt),
    );
  }

  @Get('doctor/:doctorId')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Get the daily queue for one authorized doctor' })
  byDoctor(
    @CurrentClinic() ctx: ClinicContext,
    @Param('doctorId', ParseUUIDPipe) doctorId: string,
    @Query() q: QueueQuery,
  ) {
    return this.queue.getDoctorQueue(ctx, doctorId, q);
  }

  @Post('call-next')
  @HttpCode(200)
  @RequirePermission('appointment:manage', 'appointment:approve')
  @ApiOperation({ summary: 'Atomically call the next waiting patient respecting clinic priority policy' })
  callNext(@CurrentClinic() ctx: ClinicContext, @Body() dto: CallNextDto) {
    return this.queue.callNext(ctx, dto);
  }

  @Post(':id/call')
  @HttpCode(200)
  @RequirePermission('appointment:manage', 'appointment:approve')
  @ApiOperation({ summary: 'Call a specific waiting queue entry' })
  call(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: QueueActionDto) {
    return this.queue.transition(ctx, id, 'CALLED', dto);
  }

  @Post(':id/start-consultation')
  @HttpCode(200)
  @RequirePermission('appointment:manage', 'appointment:approve')
  @ApiOperation({ summary: 'Mark a called queue entry as IN_CONSULTATION' })
  startConsultation(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: QueueActionDto) {
    return this.queue.transition(ctx, id, 'IN_CONSULTATION', dto);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermission('appointment:manage', 'appointment:approve')
  @ApiOperation({ summary: 'Complete consultation for a queue entry and update the appointment outcome' })
  complete(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: QueueActionDto) {
    return this.queue.transition(ctx, id, 'COMPLETED', dto);
  }

  @Post(':id/return-to-waiting')
  @HttpCode(200)
  @RequirePermission('appointment:manage', 'appointment:approve')
  @ApiOperation({ summary: 'Return a called or in-consultation patient back to WAITING' })
  returnToWaiting(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: QueueActionDto) {
    return this.queue.transition(ctx, id, 'WAITING', dto);
  }

  @Post(':id/priority')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Change queue entry priority with an audit reason while preserving original arrival time' })
  priority(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: ChangeQueuePriorityDto) {
    return this.queue.changePriority(ctx, id, dto);
  }

  @Get(':id/history')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Get immutable token status and adjustment audit history' })
  history(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.queue.history(ctx, id);
  }

  @Post(':id/recall')
  @HttpCode(200)
  @RequirePermission('appointment:manage', 'appointment:approve')
  @ApiOperation({ summary: 'Re-call a CALLED or SKIPPED token and notify live displays' })
  recall(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: QueueActionDto) {
    return this.queue.recall(ctx, id, dto);
  }

  @Post(':id/skip')
  @HttpCode(200)
  @RequirePermission('appointment:manage', 'appointment:approve')
  @ApiOperation({ summary: 'Mark a waiting or called token as SKIPPED (can be recalled later)' })
  skip(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: QueueActionDto) {
    return this.queue.transition(ctx, id, 'SKIPPED', dto);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('appointment:manage', 'appointment:approve')
  @ApiOperation({ summary: 'Cancel an active queue token' })
  cancel(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: QueueActionDto) {
    return this.queue.transition(ctx, id, 'CANCELLED', dto);
  }

  @Post(':id/no-show')
  @HttpCode(200)
  @RequirePermission('appointment:manage', 'appointment:approve')
  @ApiOperation({ summary: 'Mark a queue token as NO_SHOW' })
  noShow(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: QueueActionDto) {
    return this.queue.transition(ctx, id, 'NO_SHOW', dto);
  }

  @Post(':id/reorder')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Adjust manual queue order offset with audit reason (preserves arrivalAt)' })
  reorder(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: ReorderQueueDto) {
    return this.queue.reorder(ctx, id, dto);
  }

  @Post(':id/tracking-link')
  @HttpCode(200)
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'Issue or rotate an opaque CSPRNG patient Mera Number tracking token' })
  issueTrackingLink(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.queue.issueTrackingLink(ctx, id);
  }
}

@ApiTags('no-show')
@Controller('no-show')
export class NoShowController {
  constructor(private readonly noShows: NoShowService) {}

  @Get('reviews')
  @RequirePermission('appointment:manage')
  @ApiOperation({ summary: 'List appointments eligible for or resolved in no-show review' })
  reviews(@CurrentClinic() ctx: ClinicContext, @Query() q: NoShowReviewQuery) {
    return this.noShows.listReviews(ctx, q);
  }

  @Get('analytics')
  @RequirePermission('appointment:read')
  @ApiOperation({ summary: 'Get doctor-wise, branch-wise, and daily no-show analytics excluding excused absences' })
  analytics(@CurrentClinic() ctx: ClinicContext, @Query() q: NoShowAnalyticsQuery) {
    return this.noShows.analytics(ctx, q);
  }
}

@ApiTags('public')
@Controller('public/clinics/:tenantId/check-in')
export class PublicCheckInController {
  constructor(private readonly checkInQueue: CheckInQueueService) {}

  @Post()
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Verified patient self check-in using a clinic-issued one-time token (never bare appointment number)' })
  selfCheckIn(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() dto: SelfCheckInDto) {
    return this.checkInQueue.selfCheckIn(tenantId, dto);
  }
}

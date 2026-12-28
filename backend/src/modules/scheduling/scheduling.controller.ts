import {
  Body, CanActivate, Controller, Delete, ExecutionContext, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentClinic, RequirePermission } from '../../common/access.js';
import type { AppRequest, ClinicContext } from '../../common/access.js';
import { PageQuery } from '../../common/pagination.js';
import { RateLimiter } from '../../redis/rate-limiter.js';
import { AvailabilityService } from './availability.service.js';
import { CalendarService } from './calendar.service.js';
import { HolidaysService } from './holidays.service.js';
import { LeavesService } from './leaves.service.js';
import { SchedulesService } from './schedules.service.js';
import {
  AvailabilityQuery, CalendarQuery, ClinicLeaveQuery, CreateBreakDto, CreateHolidayDto, CreateLeaveDto, CreateOverrideDto, DecisionDto,
  HolidayQuery, LeaveQuery, PutScheduleDto, SettingsDto, UpdateBreakDto, UpdateHolidayDto, UpdateLeaveDto,
} from './scheduling.dto.js';

/** Schedule calculations cost more than plain reads. Generous for people, tight for scripts. */
@Injectable()
export class SchedulingRateLimit implements CanActivate {
  constructor(private readonly limiter: RateLimiter) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { principal } = context.switchToHttp().getRequest<AppRequest>();
    await this.limiter.consume(`scheduling:${principal!.userId}`, 300, 60);
    return true;
  }
}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

@ApiTags('Doctors: schedule')
@UseGuards(SchedulingRateLimit)
@Controller('doctors/:id')
export class DoctorScheduleController {
  constructor(
    private readonly schedules: SchedulesService,
    private readonly availability: AvailabilityService,
    private readonly leaves: LeavesService,
  ) {}

  @Get('schedule') @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'Working hours in force, planned changes, single-day changes and open requests' })
  schedule(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.schedules.get(ctx, id);
  }

  @Put('schedule') @RequirePermission('schedule:manage', 'schedule:request')
  @ApiOperation({ summary: 'Set the working week from a date on', description: 'By a doctor: a request (status PENDING), if the clinic asks for approval.' })
  put(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: PutScheduleDto) {
    return this.schedules.put(ctx, id, dto);
  }

  @Delete('schedule/:scheduleId') @RequirePermission('schedule:manage', 'schedule:request')
  @ApiOperation({ summary: 'Withdraw a request, a planned week or a single-day change; end a week already in force' })
  cancelSchedule(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Id('scheduleId') scheduleId: string) {
    return this.schedules.cancel(ctx, id, scheduleId);
  }

  @Post('schedule-overrides') @RequirePermission('schedule:manage', 'schedule:request')
  @ApiOperation({ summary: 'Other hours or a day off on one date', description: 'Replaces an earlier change of the same date. Leave and holidays still apply.' })
  override(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: CreateOverrideDto) {
    return this.schedules.addOverride(ctx, id, dto);
  }

  @Get('schedule-history') @RequirePermission('schedule:manage', 'schedule:request')
  @ApiOperation({ summary: 'Every change to hours, breaks and leave, newest first, with the result' })
  history(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Query() q: PageQuery) {
    return this.schedules.changes(ctx, id, q);
  }

  @Get('availability') @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'Free slots by day', description: 'A snapshot: a booking has to check its slot again. Times are UTC instants; `timezone` is the clinic\'s.' })
  slots(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Query() q: AvailabilityQuery) {
    return this.availability.forDoctor(ctx, id, q);
  }

  @Get('breaks') @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'Breaks in the week in force, or in the next planned one' })
  breaks(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.schedules.breaks(ctx, id);
  }

  @Post('breaks') @RequirePermission('schedule:manage', 'schedule:request')
  @ApiOperation({ summary: 'Add a break within the working hours of a weekday', description: 'Existing appointments stay; overlaps appear under schedule conflicts.' })
  addBreak(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: CreateBreakDto) {
    return this.schedules.addBreak(ctx, id, dto);
  }

  @Patch('breaks/:breakId') @RequirePermission('schedule:manage', 'schedule:request')
  @ApiOperation({ summary: 'Change a break' })
  updateBreak(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Id('breakId') breakId: string, @Body() dto: UpdateBreakDto) {
    return this.schedules.updateBreak(ctx, id, breakId, dto);
  }

  @Delete('breaks/:breakId') @HttpCode(204) @RequirePermission('schedule:manage', 'schedule:request')
  @ApiOperation({ summary: 'Remove a break' })
  removeBreak(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Id('breakId') breakId: string) {
    return this.schedules.removeBreak(ctx, id, breakId);
  }

  @Get('leaves') @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'Leave of one doctor, newest first', description: 'Reason and notes only for the doctor and people who manage schedules.' })
  leaveList(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Query() q: LeaveQuery) {
    return this.leaves.list(ctx, { ...q, doctorId: id });
  }

  @Post('leaves') @RequirePermission('schedule:manage', 'schedule:request')
  @ApiOperation({ summary: 'Add or request leave', description: 'Returns the appointments that overlap approved leave. They are not cancelled.' })
  addLeave(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: CreateLeaveDto) {
    return this.leaves.create(ctx, id, dto);
  }

  @Patch('leaves/:leaveId') @RequirePermission('schedule:manage', 'schedule:request')
  @ApiOperation({ summary: 'Change leave that is pending or approved' })
  updateLeave(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Id('leaveId') leaveId: string, @Body() dto: UpdateLeaveDto) {
    return this.leaves.update(ctx, id, leaveId, dto);
  }

  @Delete('leaves/:leaveId') @RequirePermission('schedule:manage', 'schedule:request')
  @ApiOperation({ summary: 'Cancel leave', description: 'It stays in the history with status CANCELLED.' })
  cancelLeave(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Id('leaveId') leaveId: string) {
    return this.leaves.cancel(ctx, id, leaveId);
  }
}

@ApiTags('Clinic: scheduling')
@UseGuards(SchedulingRateLimit)
@Controller()
export class ClinicSchedulingController {
  constructor(
    private readonly schedules: SchedulesService,
    private readonly leaves: LeavesService,
    private readonly holidays: HolidaysService,
    private readonly availability: AvailabilityService,
    private readonly calendar: CalendarService,
  ) {}

  @Get('leaves') @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'Leave of all doctors you may see' })
  leaveList(@CurrentClinic() ctx: ClinicContext, @Query() q: ClinicLeaveQuery) {
    return this.leaves.list(ctx, q);
  }

  @Post('leaves/:leaveId/approve') @HttpCode(200) @RequirePermission('schedule:approve')
  @ApiOperation({ summary: 'Approve requested leave', description: 'Returns the appointments that overlap it. They are not cancelled.' })
  approveLeave(@CurrentClinic() ctx: ClinicContext, @Id('leaveId') id: string, @Body() dto: DecisionDto) {
    return this.leaves.decide(ctx, id, true, dto.note);
  }

  @Post('leaves/:leaveId/reject') @HttpCode(200) @RequirePermission('schedule:approve')
  @ApiOperation({ summary: 'Refuse requested leave' })
  rejectLeave(@CurrentClinic() ctx: ClinicContext, @Id('leaveId') id: string, @Body() dto: DecisionDto) {
    return this.leaves.decide(ctx, id, false, dto.note);
  }

  @Get('schedule-requests') @RequirePermission('schedule:approve')
  @ApiOperation({ summary: 'Working hours that doctors asked for, oldest first' })
  requests(@CurrentClinic() ctx: ClinicContext, @Query() q: PageQuery) {
    return this.schedules.requests(ctx, q);
  }

  @Post('schedule-requests/:scheduleId/approve') @HttpCode(200) @RequirePermission('schedule:approve')
  @ApiOperation({ summary: 'Approve requested working hours' })
  approveSchedule(@CurrentClinic() ctx: ClinicContext, @Id('scheduleId') id: string, @Body() dto: DecisionDto) {
    return this.schedules.decide(ctx, id, true, dto.note);
  }

  @Post('schedule-requests/:scheduleId/reject') @HttpCode(200) @RequirePermission('schedule:approve')
  @ApiOperation({ summary: 'Refuse requested working hours' })
  rejectSchedule(@CurrentClinic() ctx: ClinicContext, @Id('scheduleId') id: string, @Body() dto: DecisionDto) {
    return this.schedules.decide(ctx, id, false, dto.note);
  }

  @Get('schedule-conflicts') @RequirePermission('doctor:read-all')
  @ApiOperation({ summary: 'Upcoming appointments that no longer fit the schedule, with the reason' })
  conflicts(@CurrentClinic() ctx: ClinicContext) {
    return this.availability.conflicts(ctx);
  }

  @Get('holidays') @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'Holidays of the clinic and its branches' })
  holidayList(@CurrentClinic() ctx: ClinicContext, @Query() q: HolidayQuery) {
    return this.holidays.list(ctx, q);
  }

  @Post('holidays') @RequirePermission('holiday:manage')
  @ApiOperation({ summary: 'Close the clinic or one branch on a date' })
  addHoliday(@CurrentClinic() ctx: ClinicContext, @Body() dto: CreateHolidayDto) {
    return this.holidays.create(ctx, dto);
  }

  @Patch('holidays/:id') @RequirePermission('holiday:manage')
  @ApiOperation({ summary: 'Change, deactivate or reactivate a holiday' })
  updateHoliday(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: UpdateHolidayDto) {
    return this.holidays.update(ctx, id, dto);
  }

  @Delete('holidays/:id') @HttpCode(204) @RequirePermission('holiday:manage')
  @ApiOperation({ summary: 'Delete a holiday', description: 'Also from past calendars. Deactivate it to keep it on the list.' })
  removeHoliday(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.holidays.remove(ctx, id);
  }

  @Get('calendar/day') @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'One day: hours, breaks, leave, holidays and occupied time of each doctor', description: 'Contains no patient information.' })
  day(@CurrentClinic() ctx: ClinicContext, @Query() q: CalendarQuery) {
    return this.calendar.get(ctx, 'day', q);
  }

  @Get('calendar/week') @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'Monday to Sunday around the date', description: 'Contains no patient information.' })
  week(@CurrentClinic() ctx: ClinicContext, @Query() q: CalendarQuery) {
    return this.calendar.get(ctx, 'week', q);
  }

  @Get('calendar/month') @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'The month of the date', description: 'Contains no patient information.' })
  month(@CurrentClinic() ctx: ClinicContext, @Query() q: CalendarQuery) {
    return this.calendar.get(ctx, 'month', q);
  }

  @Get('scheduling-settings') @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'What doctors may change themselves, half days and registration numbers' })
  settings(@CurrentClinic() ctx: ClinicContext) {
    return this.holidays.settings(ctx);
  }

  @Patch('scheduling-settings') @RequirePermission('clinic:update')
  @ApiOperation({ summary: 'Change the scheduling rules of the clinic' })
  updateSettings(@CurrentClinic() ctx: ClinicContext, @Body() dto: SettingsDto) {
    return this.holidays.updateSettings(ctx, dto);
  }
}

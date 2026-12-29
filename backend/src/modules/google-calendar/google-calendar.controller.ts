import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentClinic, Public, RequirePermission } from '../../common/access.js';
import type { AppRequest, ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';
import { RateLimiter } from '../../redis/rate-limiter.js';
import {
  ConflictListQuery,
  ResolveConflictDto,
  SelectGoogleCalendarDto,
  SyncJobListQuery,
  SyncLogListQuery,
  TriggerSyncQuery,
  UpdateGoogleSettingsDto,
} from './google-calendar.dto.js';
import { GoogleCalendarQueueService } from './google-calendar.queue.js';
import { GoogleCalendarService } from './google-calendar.service.js';
import { GoogleCalendarSyncService } from './google-calendar-sync.service.js';
import {
  GoogleOAuthService,
  OAUTH_BIND_COOKIE,
  OAUTH_COOKIE_PATH,
  OAUTH_STATE_TTL_SECONDS,
} from './google-oauth.service.js';

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

@ApiTags('Doctors: Google Calendar')
@Controller('doctors/:id/google')
export class DoctorGoogleCalendarController {
  constructor(
    private readonly oauth: GoogleOAuthService,
    private readonly service: GoogleCalendarService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Get('connect')
  @RequirePermission('schedule:request')
  @ApiOperation({ summary: 'Start Google OAuth 2.0 authorization flow for the authenticated doctor' })
  async connect(
    @CurrentClinic() ctx: ClinicContext,
    @Id() id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { authorizationUrl, expiresAt, bindNonce } = await this.oauth.beginConnect(ctx, id);
    res.cookie(OAUTH_BIND_COOKIE, bindNonce, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.get('COOKIE_SECURE', { infer: true }) === 'true',
      path: OAUTH_COOKIE_PATH,
      maxAge: OAUTH_STATE_TTL_SECONDS * 1000,
    });
    return { authorizationUrl, expiresAt };
  }

  @Get('status')
  @RequirePermission('doctor:manage', 'schedule:request')
  @ApiOperation({ summary: 'View Google Calendar integration status without exposing tokens or private event data' })
  status(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.service.getStatus(ctx, id);
  }

  @Delete()
  @HttpCode(204)
  @RequirePermission('schedule:request')
  @ApiOperation({ summary: 'Disconnect and revoke the authenticated doctor Google account' })
  async disconnect(@CurrentClinic() ctx: ClinicContext, @Id() id: string): Promise<void> {
    await this.oauth.disconnect(ctx, id);
  }

  @Get('calendars')
  @RequirePermission('schedule:request')
  @ApiOperation({ summary: 'List primary and authorized secondary Google calendars (doctor only)' })
  calendars(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.service.listCalendars(ctx, id);
  }

  @Put('calendar')
  @RequirePermission('schedule:request')
  @ApiOperation({ summary: 'Select target Google Calendar and privacy/sync policies (doctor only)' })
  selectCalendar(
    @CurrentClinic() ctx: ClinicContext,
    @Id() id: string,
    @Body() dto: SelectGoogleCalendarDto,
  ) {
    return this.service.selectCalendar(ctx, id, dto);
  }

  @Patch('settings')
  @RequirePermission('schedule:request')
  @ApiOperation({ summary: 'Update privacy, cancellation, unavailable, and auto-sync policies (doctor only)' })
  updateSettings(
    @CurrentClinic() ctx: ClinicContext,
    @Id() id: string,
    @Body() dto: UpdateGoogleSettingsDto,
  ) {
    return this.service.updateSettings(ctx, id, dto);
  }

  @Post('sync')
  @HttpCode(202)
  @RequirePermission('doctor:manage', 'schedule:request')
  @ApiOperation({ summary: 'Queue an incremental or full Google Calendar synchronization job' })
  syncNow(
    @CurrentClinic() ctx: ClinicContext,
    @Id() id: string,
    @Query() q: TriggerSyncQuery,
  ) {
    return this.service.triggerSync(ctx, id, q.full === true);
  }

  @Get('sync-status')
  @RequirePermission('doctor:manage', 'schedule:request')
  @ApiOperation({ summary: 'View sync timestamps, watch channel health, job counts, and sanitized sync history' })
  syncStatus(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.service.getSyncStatus(ctx, id);
  }
}

@ApiTags('Google Calendar integrations')
@Controller('integrations/google')
export class GoogleIntegrationController {
  constructor(
    private readonly oauth: GoogleOAuthService,
    private readonly service: GoogleCalendarService,
    private readonly queue: GoogleCalendarQueueService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Get('callback')
  @Public()
  @ApiOperation({ summary: 'Google OAuth 2.0 authorization code callback with state and CSRF cookie validation' })
  async callback(
    @Query('state') state: string | undefined,
    @Query('code') code: string | undefined,
    @Query('error') error: string | undefined,
    @Req() req: AppRequest,
    @Res() res: Response,
  ): Promise<void> {
    const bindCookie = (req.cookies as Record<string, string | undefined> | undefined)?.[OAUTH_BIND_COOKIE];
    res.clearCookie(OAUTH_BIND_COOKIE, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.get('COOKIE_SECURE', { infer: true }) === 'true',
      path: OAUTH_COOKIE_PATH,
    });

    const outcome = await this.oauth.handleCallback({ state, code, error, bindCookie });
    if (outcome.ok && outcome.tenantId && outcome.doctorProfileId && outcome.integrationId) {
      await this.queue.enqueue({
        tenantId: outcome.tenantId,
        doctorProfileId: outcome.doctorProfileId,
        integrationId: outcome.integrationId,
        jobType: 'FULL_RECONCILE',
        mode: 'full',
        dedupeKey: `initial:${outcome.integrationId}:${Date.now()}`,
      });
      await this.queue.enqueue({
        tenantId: outcome.tenantId,
        doctorProfileId: outcome.doctorProfileId,
        integrationId: outcome.integrationId,
        jobType: 'WATCH_RENEW',
        dedupeKey: `watch-init:${outcome.integrationId}:${Date.now()}`,
      });
    }
    res.redirect(302, outcome.redirectUrl);
  }

  @Get('overview')
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Clinic Admin Google Calendar dashboard metrics, doctor statuses, and recent sync logs' })
  overview(@CurrentClinic() ctx: ClinicContext) {
    return this.service.adminOverview(ctx);
  }

  @Get('sync-logs')
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Paginated sanitized Google Calendar sync audit logs (Clinic Admin)' })
  syncLogs(@CurrentClinic() ctx: ClinicContext, @Query() q: SyncLogListQuery) {
    return this.service.adminSyncLogs(ctx, q);
  }

  @Get('jobs')
  @RequirePermission('doctor:manage')
  @ApiOperation({ summary: 'Paginated Google Calendar background sync job history (Clinic Admin)' })
  jobs(@CurrentClinic() ctx: ClinicContext, @Query() q: SyncJobListQuery) {
    return this.service.adminJobs(ctx, q);
  }
}

@ApiTags('Google Calendar webhooks')
@Controller('webhooks/google-calendar')
export class GoogleCalendarWebhookController {
  constructor(
    private readonly sync: GoogleCalendarSyncService,
    private readonly queue: GoogleCalendarQueueService,
    private readonly limiter: RateLimiter,
  ) {}

  @Post()
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Receive Google Calendar push notification ping and queue incremental sync' })
  async receive(
    @Headers('x-goog-channel-id') channelId: string | undefined,
    @Headers('x-goog-channel-token') channelToken: string | undefined,
    @Headers('x-goog-resource-id') resourceId: string | undefined,
    @Headers('x-goog-resource-state') resourceState: string | undefined,
    @Headers('x-goog-message-number') messageNumber: string | undefined,
    @Req() req: AppRequest,
  ) {
    await this.limiter.consume(`gcal-webhook:${req.ip ?? 'unknown'}`, 120, 60);
    const verified = await this.sync.verifyWebhookNotification({
      channelId,
      channelToken,
      resourceId,
      resourceState,
    });
    if (!verified) {
      throw AppError.unauthorized('INVALID_WEBHOOK', 'Invalid or expired Google Calendar notification channel.');
    }

    if (verified.shouldSync) {
      const msgKey = messageNumber && /^\d+$/.test(messageNumber)
        ? messageNumber
        : String(Math.floor(Date.now() / 5_000));
      await this.queue.enqueue({
        tenantId: verified.tenantId,
        doctorProfileId: verified.doctorProfileId,
        integrationId: verified.integrationId,
        jobType: 'EXTERNAL_SYNC',
        mode: 'incremental',
        dedupeKey: `webhook:${channelId}:${msgKey}`,
      });
    }
    return { ok: true };
  }
}

@ApiTags('Calendar conflicts')
@Controller('calendar/conflicts')
export class CalendarConflictsController {
  constructor(private readonly service: GoogleCalendarService) {}

  @Get()
  @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'List detected external Google Calendar conflicts without private event contents' })
  list(@CurrentClinic() ctx: ClinicContext, @Query() q: ConflictListQuery) {
    return this.service.listConflicts(ctx, q);
  }

  @Get(':id')
  @RequirePermission('doctor:read')
  @ApiOperation({ summary: 'Get one external Google Calendar conflict record' })
  get(@CurrentClinic() ctx: ClinicContext, @Id() id: string) {
    return this.service.getConflict(ctx, id);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @RequirePermission('appointment:approve', 'doctor:manage', 'schedule:request')
  @ApiOperation({ summary: 'Mark a calendar conflict as resolved with an optional resolution note' })
  resolve(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: ResolveConflictDto) {
    return this.service.resolveOrDismissConflict(ctx, id, 'RESOLVED', dto.note);
  }

  @Post(':id/dismiss')
  @HttpCode(200)
  @RequirePermission('appointment:approve', 'doctor:manage', 'schedule:request')
  @ApiOperation({ summary: 'Dismiss a calendar conflict with an optional note' })
  dismiss(@CurrentClinic() ctx: ClinicContext, @Id() id: string, @Body() dto: ResolveConflictDto) {
    return this.service.resolveOrDismissConflict(ctx, id, 'DISMISSED', dto.note);
  }
}

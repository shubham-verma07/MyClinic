import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import { toPage, toSkipTake } from '../../common/pagination.js';
import type { Env } from '../../config/env.js';
import { DbService } from '../../database/db.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { CalendarConflictStatus } from '../../generated/prisma/enums.js';
import { actorAccessOf, canApprove } from '../appointments/appointment-visibility.js';
import { AuditService } from '../audit/audit.service.js';
import { visibilityOf } from '../scheduling/visibility.js';
import { GoogleCalendarClient } from './google-calendar.client.js';
import { GoogleCalendarQueueService } from './google-calendar.queue.js';
import { GoogleOAuthService } from './google-oauth.service.js';
import type {
  ConflictListQuery,
  SelectGoogleCalendarDto,
  SyncJobListQuery,
  SyncLogListQuery,
  UpdateGoogleSettingsDto,
} from './google-calendar.dto.js';
import { sanitizeErrorMessage } from './recurrence.js';

@Injectable()
export class GoogleCalendarService {
  private readonly logger = new Logger('GoogleCalendarService');

  constructor(
    private readonly db: DbService,
    private readonly google: GoogleCalendarClient,
    private readonly oauth: GoogleOAuthService,
    private readonly queue: GoogleCalendarQueueService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async getStatus(ctx: ClinicContext, doctorId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const doctor = await this.requireStatusAccess(tx, ctx, doctorId);
      const account = await tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId: ctx.tenantId, doctorProfileId: doctor.id } },
        select: {
          id: true,
          googleEmail: true,
          calendarId: true,
          calendarName: true,
          calendarTimezone: true,
          status: true,
          autoSyncEnabled: true,
          eventPrivacyMode: true,
          cancelPolicy: true,
          unavailablePolicy: true,
          lastSyncAt: true,
          lastSyncError: true,
          lastSyncErrorCode: true,
          connectedAt: true,
          disconnectedAt: true,
          revokedAt: true,
          encryptionKeyVersion: true,
          grantedScopes: true,
          updatedAt: true,
        },
      });

      const isOwner = doctor.membershipId === ctx.membershipId;
      const staleMinutes = this.config.get('GOOGLE_STALE_SYNC_MINUTES', { infer: true });

      if (!account) {
        return {
          configured: this.google.isConfigured,
          webhookEnabled: Boolean(this.google.webhookBaseUrl),
          doctorId: doctor.id,
          isOwner,
          status: 'NOT_CONNECTED' as const,
          googleEmail: null,
          calendarId: null,
          calendarName: null,
          calendarTimezone: null,
          autoSyncEnabled: false,
          eventPrivacyMode: 'REFERENCE_ONLY' as const,
          cancelPolicy: 'DELETE' as const,
          unavailablePolicy: 'WARN' as const,
          lastSyncAt: null,
          lastSyncError: null,
          lastSyncErrorCode: null,
          connectedAt: null,
          disconnectedAt: null,
          revokedAt: null,
          isStale: false,
          staleThresholdMinutes: staleMinutes,
          openConflicts: 0,
        };
      }

      const openConflicts = await tx.calendarConflict.count({
        where: { tenantId: ctx.tenantId, doctorProfileId: doctor.id, status: 'OPEN' },
      });
      const isStale = account.status !== 'DISCONNECTED'
        && account.status !== 'PENDING'
        && account.autoSyncEnabled
        && (!account.lastSyncAt || Date.now() - account.lastSyncAt.getTime() > staleMinutes * 60_000);

      // Never return OAuth tokens, token hashes, or internal Google account subjects.
      return {
        configured: this.google.isConfigured,
        webhookEnabled: Boolean(this.google.webhookBaseUrl),
        doctorId: doctor.id,
        isOwner,
        status: account.status,
        googleEmail: account.googleEmail,
        calendarId: isOwner ? account.calendarId : null,
        calendarName: isOwner ? account.calendarName : (account.calendarId === 'primary' ? 'Primary calendar' : 'Selected calendar'),
        calendarTimezone: account.calendarTimezone,
        autoSyncEnabled: account.autoSyncEnabled,
        eventPrivacyMode: account.eventPrivacyMode,
        cancelPolicy: account.cancelPolicy,
        unavailablePolicy: account.unavailablePolicy,
        lastSyncAt: account.lastSyncAt,
        lastSyncError: account.lastSyncError,
        lastSyncErrorCode: account.lastSyncErrorCode,
        connectedAt: account.connectedAt,
        disconnectedAt: account.disconnectedAt,
        revokedAt: account.revokedAt,
        isStale,
        staleThresholdMinutes: staleMinutes,
        openConflicts,
      };
    });
  }

  /** Lists primary and authorized secondary calendars — strictly doctor-self only. */
  async listCalendars(ctx: ClinicContext, doctorId: string) {
    const account = await this.db.tenant(ctx, async (tx) => {
      const doctor = await this.requireDoctorOwner(tx, ctx, doctorId);
      const row = await tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId: ctx.tenantId, doctorProfileId: doctor.id } },
        select: { id: true, status: true, calendarId: true },
      });
      if (!row || row.status === 'DISCONNECTED' || row.status === 'PERMISSION_REVOKED') {
        throw AppError.conflict('GOOGLE_DISCONNECTED', 'Connect a Google account before listing calendars.');
      }
      return row;
    });

    const { accessToken } = await this.oauth.getValidAccessToken(ctx.tenantId, account.id, { userId: ctx.userId });
    const calendars = await this.google.listCalendars(accessToken);

    await this.db.tenant(ctx, async (tx) => {
      await tx.googleCalendarSelection.deleteMany({
        where: { tenantId: ctx.tenantId, integrationId: account.id },
      });
      if (calendars.length > 0) {
        await tx.googleCalendarSelection.createMany({
          data: calendars.map((c) => ({
            tenantId: ctx.tenantId,
            integrationId: account.id,
            doctorProfileId: doctorId,
            googleCalendarId: c.id,
            summary: c.summary.slice(0, 255),
            timeZone: c.timeZone?.slice(0, 64) ?? null,
            accessRole: c.accessRole.slice(0, 32),
            isPrimary: c.primary,
            isSelected: c.id === account.calendarId,
          })),
        });
      }
    });

    return {
      selectedCalendarId: account.calendarId,
      items: calendars.map((c) => ({
        id: c.id,
        summary: c.summary,
        timeZone: c.timeZone ?? null,
        accessRole: c.accessRole,
        primary: c.primary,
        selected: c.id === account.calendarId,
      })),
    };
  }

  /** Selects which authorized calendar to sync — strictly doctor-self only. */
  async selectCalendar(ctx: ClinicContext, doctorId: string, dto: SelectGoogleCalendarDto) {
    const { account, changedCalendar, previousWatch } = await this.db.tenant(ctx, async (tx) => {
      const doctor = await this.requireDoctorOwner(tx, ctx, doctorId);
      const row = await tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId: ctx.tenantId, doctorProfileId: doctor.id } },
        select: {
          id: true,
          status: true,
          calendarId: true,
          watchChannels: { where: { isActive: true }, select: { id: true, channelId: true, resourceId: true } },
        },
      });
      if (!row || row.status === 'DISCONNECTED' || row.status === 'PERMISSION_REVOKED') {
        throw AppError.conflict('GOOGLE_DISCONNECTED', 'Connect a Google account before selecting a calendar.');
      }

      const selection = await tx.googleCalendarSelection.findUnique({
        where: {
          tenantId_integrationId_googleCalendarId: {
            tenantId: ctx.tenantId,
            integrationId: row.id,
            googleCalendarId: dto.calendarId,
          },
        },
      });
      if (!selection) {
        throw AppError.badRequest(
          'UNKNOWN_CALENDAR',
          'Choose a calendar from your connected Google account list.',
        );
      }

      const isChanged = row.calendarId !== dto.calendarId;
      await tx.googleCalendarSelection.updateMany({
        where: { tenantId: ctx.tenantId, integrationId: row.id },
        data: { isSelected: false },
      });
      await tx.googleCalendarSelection.update({
        where: { id: selection.id },
        data: { isSelected: true },
      });

      const updated = await tx.googleCalendarAccount.update({
        where: { id: row.id },
        data: {
          calendarId: selection.googleCalendarId,
          calendarName: dto.calendarName?.trim() || selection.summary,
          calendarTimezone: selection.timeZone,
          ...(dto.autoSyncEnabled !== undefined ? { autoSyncEnabled: dto.autoSyncEnabled } : {}),
          ...(dto.eventPrivacyMode !== undefined ? { eventPrivacyMode: dto.eventPrivacyMode } : {}),
          ...(dto.cancelPolicy !== undefined ? { cancelPolicy: dto.cancelPolicy } : {}),
          ...(dto.unavailablePolicy !== undefined ? { unavailablePolicy: dto.unavailablePolicy } : {}),
        },
        select: {
          id: true,
          status: true,
          googleEmail: true,
          calendarId: true,
          calendarName: true,
          calendarTimezone: true,
          autoSyncEnabled: true,
          eventPrivacyMode: true,
          cancelPolicy: true,
          unavailablePolicy: true,
        },
      });

      if (isChanged) {
        await tx.externalCalendarBusyPeriod.deleteMany({ where: { tenantId: ctx.tenantId, integrationId: row.id } });
        await tx.externalCalendarEvent.updateMany({
          where: { tenantId: ctx.tenantId, integrationId: row.id, deletedAt: null },
          data: { status: 'cancelled', deletedAt: new Date() },
        });
        await tx.calendarWatchChannel.updateMany({
          where: { tenantId: ctx.tenantId, integrationId: row.id, isActive: true },
          data: { isActive: false, stoppedAt: new Date() },
        });
        await tx.calendarSyncState.upsert({
          where: {
            tenantId_integrationId_googleCalendarId: {
              tenantId: ctx.tenantId,
              integrationId: row.id,
              googleCalendarId: selection.googleCalendarId,
            },
          },
          create: {
            tenantId: ctx.tenantId,
            integrationId: row.id,
            doctorProfileId: doctor.id,
            googleCalendarId: selection.googleCalendarId,
            lastSyncStatus: 'PENDING',
          },
          update: {
            syncToken: null,
            pageToken: null,
            lastSyncStatus: 'PENDING',
            consecutiveFailures: 0,
          },
        });
      }

      await this.audit.record(tx, ctx, {
        action: 'google_calendar.calendar_selected',
        entityType: 'google_calendar_account',
        entityId: row.id,
        tenantId: ctx.tenantId,
        metadata: { doctorProfileId: doctor.id, changedCalendar: isChanged },
      });

      return { account: updated, changedCalendar: isChanged, previousWatch: isChanged ? row.watchChannels : [] };
    });

    if (previousWatch.length > 0) {
      const token = await this.oauth.getValidAccessToken(ctx.tenantId, account.id, { userId: ctx.userId }).catch(() => null);
      if (token) {
        for (const ch of previousWatch) {
          if (ch.resourceId) {
            await this.google.stopChannel(token.accessToken, ch.channelId, ch.resourceId).catch((err) => {
              this.logger.warn(`Failed stopping old watch channel: ${sanitizeErrorMessage(err)}`);
            });
          }
        }
      }
    }

    if (changedCalendar) {
      await this.queue.enqueue({
        tenantId: ctx.tenantId,
        doctorProfileId: doctorId,
        integrationId: account.id,
        jobType: 'FULL_RECONCILE',
        mode: 'full',
        dedupeKey: `cal-switch:${account.id}:${account.calendarId}:${Date.now()}`,
      });
      await this.queue.enqueue({
        tenantId: ctx.tenantId,
        doctorProfileId: doctorId,
        integrationId: account.id,
        jobType: 'WATCH_RENEW',
        dedupeKey: `watch-switch:${account.id}:${account.calendarId}:${Date.now()}`,
      });
    }

    return account;
  }

  async updateSettings(ctx: ClinicContext, doctorId: string, dto: UpdateGoogleSettingsDto) {
    return this.db.tenant(ctx, async (tx) => {
      const doctor = await this.requireDoctorOwner(tx, ctx, doctorId);
      const existing = await tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId: ctx.tenantId, doctorProfileId: doctor.id } },
        select: { id: true },
      });
      if (!existing) throw AppError.notFound('Google Calendar integration');
      const updated = await tx.googleCalendarAccount.update({
        where: { id: existing.id },
        data: {
          ...(dto.autoSyncEnabled !== undefined ? { autoSyncEnabled: dto.autoSyncEnabled } : {}),
          ...(dto.eventPrivacyMode !== undefined ? { eventPrivacyMode: dto.eventPrivacyMode } : {}),
          ...(dto.cancelPolicy !== undefined ? { cancelPolicy: dto.cancelPolicy } : {}),
          ...(dto.unavailablePolicy !== undefined ? { unavailablePolicy: dto.unavailablePolicy } : {}),
        },
        select: {
          autoSyncEnabled: true,
          eventPrivacyMode: true,
          cancelPolicy: true,
          unavailablePolicy: true,
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'google_calendar.settings_updated',
        entityType: 'google_calendar_account',
        entityId: existing.id,
        tenantId: ctx.tenantId,
        metadata: { doctorProfileId: doctor.id, fields: Object.keys(dto) },
      });
      return updated;
    });
  }

  async triggerSync(ctx: ClinicContext, doctorId: string, full = false) {
    const account = await this.db.tenant(ctx, async (tx) => {
      const doctor = await this.requireStatusAccess(tx, ctx, doctorId);
      const row = await tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId: ctx.tenantId, doctorProfileId: doctor.id } },
        select: { id: true, status: true },
      });
      if (!row || row.status === 'DISCONNECTED' || row.status === 'PERMISSION_REVOKED') {
        throw AppError.conflict('GOOGLE_DISCONNECTED', 'Google Calendar is not connected for this doctor.');
      }
      return row;
    });

    const bucket = Math.floor(Date.now() / 15_000);
    return this.queue.enqueue({
      tenantId: ctx.tenantId,
      doctorProfileId: doctorId,
      integrationId: account.id,
      jobType: full ? 'FULL_RECONCILE' : 'EXTERNAL_SYNC',
      mode: full ? 'full' : 'incremental',
      dedupeKey: `manual:${account.id}:${full ? 'full' : 'inc'}:${bucket}`,
      payload: { requestedBy: ctx.membershipId },
    });
  }

  async getSyncStatus(ctx: ClinicContext, doctorId: string) {
    return this.db.tenant(ctx, async (tx) => {
      const doctor = await this.requireStatusAccess(tx, ctx, doctorId);
      const account = await tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId: ctx.tenantId, doctorProfileId: doctor.id } },
        select: {
          id: true,
          status: true,
          calendarId: true,
          autoSyncEnabled: true,
          lastSyncAt: true,
          lastSyncError: true,
          lastSyncErrorCode: true,
        },
      });
      if (!account) {
        return {
          status: 'NOT_CONNECTED' as const,
          lastSyncAt: null,
          lastSyncError: null,
          lastFullSyncAt: null,
          lastIncrementalSyncAt: null,
          consecutiveFailures: 0,
          hasSyncToken: false,
          watchChannelActive: false,
          watchChannelExpiresAt: null,
          pendingJobs: 0,
          failedJobs: 0,
          deadJobs: 0,
          openConflicts: 0,
          recentLogs: [],
        };
      }

      const [syncState, watchChannel, jobCounts, openConflicts, recentLogs] = await Promise.all([
        tx.calendarSyncState.findUnique({
          where: {
            tenantId_integrationId_googleCalendarId: {
              tenantId: ctx.tenantId,
              integrationId: account.id,
              googleCalendarId: account.calendarId,
            },
          },
          select: {
            lastFullSyncAt: true,
            lastIncrementalSyncAt: true,
            consecutiveFailures: true,
            syncToken: true,
          },
        }),
        tx.calendarWatchChannel.findFirst({
          where: { tenantId: ctx.tenantId, integrationId: account.id, isActive: true },
          orderBy: { expiresAt: 'desc' },
          select: { expiresAt: true, lastNotificationAt: true, lastResourceState: true },
        }),
        tx.calendarSyncJob.groupBy({
          by: ['status'],
          where: { tenantId: ctx.tenantId, doctorProfileId: doctor.id },
          _count: { _all: true },
        }),
        tx.calendarConflict.count({
          where: { tenantId: ctx.tenantId, doctorProfileId: doctor.id, status: 'OPEN' },
        }),
        tx.calendarSyncLog.findMany({
          where: { tenantId: ctx.tenantId, doctorProfileId: doctor.id },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 20,
          select: {
            id: true,
            direction: true,
            action: true,
            status: true,
            itemsProcessed: true,
            errorCode: true,
            errorMessage: true,
            durationMs: true,
            createdAt: true,
          },
        }),
      ]);

      const countMap = new Map(jobCounts.map((j) => [j.status, j._count._all]));
      return {
        status: account.status,
        lastSyncAt: account.lastSyncAt,
        lastSyncError: account.lastSyncError,
        lastFullSyncAt: syncState?.lastFullSyncAt ?? null,
        lastIncrementalSyncAt: syncState?.lastIncrementalSyncAt ?? null,
        consecutiveFailures: syncState?.consecutiveFailures ?? 0,
        hasSyncToken: Boolean(syncState?.syncToken),
        watchChannelActive: Boolean(watchChannel && watchChannel.expiresAt > new Date()),
        watchChannelExpiresAt: watchChannel?.expiresAt ?? null,
        lastWebhookAt: watchChannel?.lastNotificationAt ?? null,
        pendingJobs: (countMap.get('QUEUED') ?? 0) + (countMap.get('PROCESSING') ?? 0),
        failedJobs: countMap.get('FAILED') ?? 0,
        deadJobs: countMap.get('DEAD') ?? 0,
        openConflicts,
        recentLogs,
      };
    });
  }

  async listConflicts(ctx: ClinicContext, q: ConflictListQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const visibility = await visibilityOf(tx, ctx);
      const access = await actorAccessOf(tx, ctx);
      const where: Prisma.CalendarConflictWhereInput = {
        tenantId: ctx.tenantId,
        ...(q.status ? { status: q.status } : {}),
        ...(q.doctorId ? { doctorProfileId: q.doctorId } : {}),
        doctorProfile: visibility.where,
      };
      const total = await tx.calendarConflict.count({ where });
      const rows = await tx.calendarConflict.findMany({
        where,
        orderBy: [{ status: 'asc' }, { appointmentStartsAt: 'asc' }, { id: 'asc' }],
        ...toSkipTake(q),
        select: {
          id: true,
          kind: true,
          status: true,
          appointmentStartsAt: true,
          appointmentEndsAt: true,
          externalStartsAt: true,
          externalEndsAt: true,
          resolutionNote: true,
          resolvedBy: true,
          resolvedAt: true,
          createdAt: true,
          doctorProfile: { select: { id: true, membershipId: true, membership: { select: { displayName: true } } } },
          appointment: {
            select: {
              id: true,
              appointmentNumber: true,
              status: true,
              branch: { select: { id: true, name: true } },
            },
          },
          externalEvent: { select: { id: true, isAllDay: true } },
        },
      });
      // Never expose private Google event titles/descriptions in conflict listings.
      return toPage(
        rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          status: r.status,
          appointmentStartsAt: r.appointmentStartsAt,
          appointmentEndsAt: r.appointmentEndsAt,
          externalStartsAt: r.externalStartsAt,
          externalEndsAt: r.externalEndsAt,
          isAllDayExternal: r.externalEvent?.isAllDay ?? false,
          resolutionNote: r.resolutionNote,
          resolvedBy: r.resolvedBy,
          resolvedAt: r.resolvedAt,
          createdAt: r.createdAt,
          doctor: { id: r.doctorProfile.id, displayName: r.doctorProfile.membership.displayName },
          appointment: r.appointment,
          canResolve: canApprove(access, r.doctorProfile.membershipId) || ctx.permissions.includes('doctor:manage'),
        })),
        total,
        q,
      );
    });
  }

  async getConflict(ctx: ClinicContext, id: string) {
    return this.db.tenant(ctx, async (tx) => {
      const visibility = await visibilityOf(tx, ctx);
      const access = await actorAccessOf(tx, ctx);
      const r = await tx.calendarConflict.findFirst({
        where: { tenantId: ctx.tenantId, id, doctorProfile: visibility.where },
        select: {
          id: true,
          kind: true,
          status: true,
          appointmentStartsAt: true,
          appointmentEndsAt: true,
          externalStartsAt: true,
          externalEndsAt: true,
          resolutionNote: true,
          resolvedBy: true,
          resolvedAt: true,
          createdAt: true,
          updatedAt: true,
          doctorProfile: { select: { id: true, membershipId: true, membership: { select: { displayName: true } } } },
          appointment: {
            select: {
              id: true,
              appointmentNumber: true,
              status: true,
              branch: { select: { id: true, name: true } },
            },
          },
          externalEvent: { select: { id: true, isAllDay: true, status: true, transparency: true } },
        },
      });
      if (!r) throw AppError.notFound('Calendar conflict');
      return {
        id: r.id,
        kind: r.kind,
        status: r.status,
        appointmentStartsAt: r.appointmentStartsAt,
        appointmentEndsAt: r.appointmentEndsAt,
        externalStartsAt: r.externalStartsAt,
        externalEndsAt: r.externalEndsAt,
        isAllDayExternal: r.externalEvent?.isAllDay ?? false,
        resolutionNote: r.resolutionNote,
        resolvedBy: r.resolvedBy,
        resolvedAt: r.resolvedAt,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        doctor: { id: r.doctorProfile.id, displayName: r.doctorProfile.membership.displayName },
        appointment: r.appointment,
        canResolve: canApprove(access, r.doctorProfile.membershipId) || ctx.permissions.includes('doctor:manage'),
      };
    });
  }

  async resolveOrDismissConflict(
    ctx: ClinicContext,
    id: string,
    targetStatus: Extract<CalendarConflictStatus, 'RESOLVED' | 'DISMISSED'>,
    note?: string | null,
  ) {
    return this.db.tenant(ctx, async (tx) => {
      const visibility = await visibilityOf(tx, ctx);
      const access = await actorAccessOf(tx, ctx);
      const existing = await tx.calendarConflict.findFirst({
        where: { tenantId: ctx.tenantId, id, doctorProfile: visibility.where },
        select: {
          id: true,
          status: true,
          doctorProfileId: true,
          appointmentId: true,
          doctorProfile: { select: { membershipId: true } },
        },
      });
      if (!existing) throw AppError.notFound('Calendar conflict');
      const allowed = canApprove(access, existing.doctorProfile.membershipId) || ctx.permissions.includes('doctor:manage');
      if (!allowed) {
        throw AppError.forbidden('CONFLICT_FORBIDDEN', 'You do not have permission to resolve this calendar conflict.');
      }
      if (existing.status !== 'OPEN') {
        throw AppError.conflict('CONFLICT_ALREADY_CLOSED', `Conflict is already ${existing.status}.`);
      }

      const now = new Date();
      const updated = await tx.calendarConflict.update({
        where: { id: existing.id },
        data: {
          status: targetStatus,
          resolutionNote: note ?? null,
          resolvedBy: ctx.membershipId,
          resolvedAt: now,
        },
        select: { id: true, status: true, resolutionNote: true, resolvedBy: true, resolvedAt: true },
      });
      await this.audit.record(tx, ctx, {
        action: targetStatus === 'RESOLVED' ? 'google_calendar.conflict_resolved' : 'google_calendar.conflict_dismissed',
        entityType: 'calendar_conflict',
        entityId: existing.id,
        tenantId: ctx.tenantId,
        metadata: { doctorProfileId: existing.doctorProfileId, appointmentId: existing.appointmentId },
      });
      return updated;
    });
  }

  /** Clinic Admin dashboard overview — exposes status/counts only, never OAuth tokens or private contents. */
  async adminOverview(ctx: ClinicContext) {
    return this.db.tenant(ctx, async (tx) => {
      const [doctors, jobCounts, openConflicts, recentLogs] = await Promise.all([
        tx.doctorProfile.findMany({
          where: { tenantId: ctx.tenantId },
          orderBy: [{ membership: { displayName: 'asc' } }, { id: 'asc' }],
          select: {
            id: true,
            specialization: true,
            isActive: true,
            membership: { select: { displayName: true, status: true } },
            googleCalendar: {
              select: {
                status: true,
                googleEmail: true,
                autoSyncEnabled: true,
                lastSyncAt: true,
                lastSyncError: true,
                lastSyncErrorCode: true,
                connectedAt: true,
                disconnectedAt: true,
                revokedAt: true,
                unavailablePolicy: true,
              },
            },
          },
        }),
        tx.calendarSyncJob.groupBy({
          by: ['status'],
          where: { tenantId: ctx.tenantId },
          _count: { _all: true },
        }),
        tx.calendarConflict.count({ where: { tenantId: ctx.tenantId, status: 'OPEN' } }),
        tx.calendarSyncLog.findMany({
          where: { tenantId: ctx.tenantId },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 15,
          select: {
            id: true,
            direction: true,
            action: true,
            status: true,
            itemsProcessed: true,
            errorCode: true,
            errorMessage: true,
            durationMs: true,
            createdAt: true,
            doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
          },
        }),
      ]);

      const countMap = new Map(jobCounts.map((j) => [j.status, j._count._all]));
      let connectedDoctors = 0;
      let authFailures = 0;
      let syncErrors = 0;
      let lastSuccessfulSync: Date | null = null;
      const staleMs = this.config.get('GOOGLE_STALE_SYNC_MINUTES', { infer: true }) * 60_000;

      const doctorRows = doctors.map((d) => {
        const g = d.googleCalendar;
        const status = g?.status ?? 'NOT_CONNECTED';
        if (status === 'CONNECTED' || status === 'SYNCING') connectedDoctors += 1;
        if (status === 'AUTH_EXPIRED' || status === 'PERMISSION_REVOKED') authFailures += 1;
        if (status === 'ERROR') syncErrors += 1;
        if (g?.lastSyncAt && (!lastSuccessfulSync || g.lastSyncAt > lastSuccessfulSync)) {
          lastSuccessfulSync = g.lastSyncAt;
        }
        const isStale = Boolean(
          g && (status === 'CONNECTED' || status === 'SYNCING') && g.autoSyncEnabled
          && (!g.lastSyncAt || Date.now() - g.lastSyncAt.getTime() > staleMs),
        );
        return {
          doctorId: d.id,
          displayName: d.membership.displayName,
          specialization: d.specialization,
          isActive: d.isActive && d.membership.status !== 'DISABLED',
          status,
          googleEmail: g?.googleEmail ?? null,
          autoSyncEnabled: g?.autoSyncEnabled ?? false,
          unavailablePolicy: g?.unavailablePolicy ?? 'WARN',
          lastSyncAt: g?.lastSyncAt ?? null,
          lastSyncError: g?.lastSyncError ?? null,
          lastSyncErrorCode: g?.lastSyncErrorCode ?? null,
          isStale,
        };
      });

      return {
        configured: this.google.isConfigured,
        webhookEnabled: Boolean(this.google.webhookBaseUrl),
        summary: {
          totalDoctors: doctors.length,
          connectedDoctors,
          disconnectedDoctors: doctors.length - connectedDoctors,
          authFailures,
          syncErrors,
          lastSuccessfulSync,
          pendingSyncJobs: (countMap.get('QUEUED') ?? 0) + (countMap.get('PROCESSING') ?? 0),
          failedJobs: countMap.get('FAILED') ?? 0,
          deadJobs: countMap.get('DEAD') ?? 0,
          openConflicts,
        },
        doctors: doctorRows,
        recentLogs: recentLogs.map((l) => ({
          id: l.id,
          direction: l.direction,
          action: l.action,
          status: l.status,
          itemsProcessed: l.itemsProcessed,
          errorCode: l.errorCode,
          errorMessage: l.errorMessage,
          durationMs: l.durationMs,
          createdAt: l.createdAt,
          doctor: { id: l.doctorProfile.id, displayName: l.doctorProfile.membership.displayName },
        })),
      };
    });
  }

  async adminSyncLogs(ctx: ClinicContext, q: SyncLogListQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const where: Prisma.CalendarSyncLogWhereInput = {
        tenantId: ctx.tenantId,
        ...(q.doctorId ? { doctorProfileId: q.doctorId } : {}),
        ...(q.status ? { status: q.status } : {}),
      };
      const total = await tx.calendarSyncLog.count({ where });
      const rows = await tx.calendarSyncLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(q),
        select: {
          id: true,
          direction: true,
          action: true,
          status: true,
          itemsProcessed: true,
          errorCode: true,
          errorMessage: true,
          durationMs: true,
          createdAt: true,
          doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
        },
      });
      return toPage(
        rows.map((l) => ({
          id: l.id,
          direction: l.direction,
          action: l.action,
          status: l.status,
          itemsProcessed: l.itemsProcessed,
          errorCode: l.errorCode,
          errorMessage: l.errorMessage,
          durationMs: l.durationMs,
          createdAt: l.createdAt,
          doctor: { id: l.doctorProfile.id, displayName: l.doctorProfile.membership.displayName },
        })),
        total,
        q,
      );
    });
  }

  async adminJobs(ctx: ClinicContext, q: SyncJobListQuery) {
    return this.db.tenant(ctx, async (tx) => {
      const where: Prisma.CalendarSyncJobWhereInput = {
        tenantId: ctx.tenantId,
        ...(q.doctorId ? { doctorProfileId: q.doctorId } : {}),
        ...(q.status ? { status: q.status } : {}),
      };
      const total = await tx.calendarSyncJob.count({ where });
      const rows = await tx.calendarSyncJob.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(q),
        select: {
          id: true,
          jobType: true,
          direction: true,
          status: true,
          attempts: true,
          maxAttempts: true,
          lastError: true,
          appointmentId: true,
          scheduledAt: true,
          startedAt: true,
          completedAt: true,
          createdAt: true,
          doctorProfile: { select: { id: true, membership: { select: { displayName: true } } } },
        },
      });
      return toPage(
        rows.map((j) => ({
          id: j.id,
          jobType: j.jobType,
          direction: j.direction,
          status: j.status,
          attempts: j.attempts,
          maxAttempts: j.maxAttempts,
          lastError: j.lastError,
          appointmentId: j.appointmentId,
          scheduledAt: j.scheduledAt,
          startedAt: j.startedAt,
          completedAt: j.completedAt,
          createdAt: j.createdAt,
          doctor: { id: j.doctorProfile.id, displayName: j.doctorProfile.membership.displayName },
        })),
        total,
        q,
      );
    });
  }

  private async requireDoctorOwner(tx: Parameters<Parameters<DbService['tenant']>[1]>[0], ctx: ClinicContext, doctorId: string) {
    const doctor = await tx.doctorProfile.findFirst({
      where: { tenantId: ctx.tenantId, id: doctorId },
      select: { id: true, membershipId: true },
    });
    if (!doctor) throw AppError.notFound('Doctor');
    if (doctor.membershipId !== ctx.membershipId) {
      throw AppError.forbidden('DOCTOR_OWNERSHIP_REQUIRED', 'Only the doctor can manage their personal Google account settings.');
    }
    return doctor;
  }

  private async requireStatusAccess(tx: Parameters<Parameters<DbService['tenant']>[1]>[0], ctx: ClinicContext, doctorId: string) {
    const doctor = await tx.doctorProfile.findFirst({
      where: { tenantId: ctx.tenantId, id: doctorId },
      select: { id: true, membershipId: true },
    });
    if (!doctor) throw AppError.notFound('Doctor');
    if (doctor.membershipId !== ctx.membershipId && !ctx.permissions.includes('doctor:manage')) {
      throw AppError.forbidden('INTEGRATION_ACCESS_DENIED', 'You do not have permission to view this doctor Google integration.');
    }
    return doctor;
  }
}

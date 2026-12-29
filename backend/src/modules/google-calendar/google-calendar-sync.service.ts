import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { buildGoogleWebhookUrl } from '../../config/urls.js';
import { DbService, type Tx } from '../../database/db.service.js';
import type { CalendarUnavailablePolicy, IntegrationStatus } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationEventsService } from '../notifications/notification-events.service.js';
import { OCCUPYING, timezoneOf } from '../scheduling/rules.js';
import { GoogleApiError, GoogleCalendarClient } from './google-calendar.client.js';
import { GoogleOAuthService } from './google-oauth.service.js';
import {
  buildAppointmentEventPayload,
  computePayloadHash,
  expandExternalEventToBusyPeriods,
  parseGoogleEventTimes,
  sanitizeErrorMessage,
  sanitizeText,
  toGoogleEventId,
  type GoogleCalendarEventResource,
} from './recurrence.js';

const SYNC_HORIZON_PAST_DAYS = 1;
const SYNC_HORIZON_FUTURE_DAYS = 90;
const MAX_SYNC_PAGES = 40;
const WATCH_RENEW_WINDOW_MS = 24 * 60 * 60_000;
const DAY_MS = 86_400_000;

export interface DoctorCalendarSyncHealth {
  status: IntegrationStatus | 'NOT_CONNECTED';
  lastSyncAt: Date | null;
  isStale: boolean;
  unavailablePolicy: CalendarUnavailablePolicy;
  lastSyncError: string | null;
  warning: string | null;
}

export interface SyncRunResult {
  mode: 'incremental' | 'full';
  itemsProcessed: number;
  conflictsCreated: number;
  conflictsResolved: number;
  resetFromInvalidToken: boolean;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

interface WatchLookupRow {
  id: string;
  tenant_id: string;
  integration_id: string;
  doctor_profile_id: string;
  google_calendar_id: string;
  resource_id: string | null;
  channel_token_hash: string;
  expires_at: Date;
  is_active: boolean;
}

@Injectable()
export class GoogleCalendarSyncService {
  private readonly logger = new Logger('GoogleCalendarSync');

  constructor(
    private readonly db: DbService,
    private readonly google: GoogleCalendarClient,
    private readonly oauth: GoogleOAuthService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    private readonly events: NotificationEventsService,
  ) {}

  get staleThresholdMinutes(): number {
    return this.config.get('GOOGLE_STALE_SYNC_MINUTES', { infer: true });
  }

  /**
   * Outbound sync: creates or updates a Google Calendar event for a CONFIRMED appointment.
   * Uses deterministic base32hex IDs and payload hashing for idempotency and quota savings.
   */
  async syncAppointmentUpsert(
    tenantId: string,
    appointmentId: string,
    jobId?: string,
  ): Promise<{ action: 'created' | 'updated' | 'skipped'; googleEventId?: string }> {
    const startedAt = Date.now();
    const ctxData = await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const appt = await tx.appointment.findFirst({
        where: { tenantId, id: appointmentId },
        select: {
          id: true,
          appointmentNumber: true,
          status: true,
          startsAt: true,
          endsAt: true,
          appointmentType: true,
          googleEventId: true,
          doctorProfileId: true,
          doctorProfile: { select: { membership: { select: { displayName: true } } } },
          branch: { select: { name: true } },
          patient: { select: { fullName: true } },
        },
      });
      if (!appt) return null;
      const clinic = await tx.clinic.findUniqueOrThrow({
        where: { id: tenantId },
        select: { name: true, timezone: true },
      });
      const integration = await tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId, doctorProfileId: appt.doctorProfileId } },
        select: {
          id: true,
          status: true,
          calendarId: true,
          autoSyncEnabled: true,
          eventPrivacyMode: true,
        },
      });
      if (!integration) return { appt, clinic, integration: null, mapping: null };
      const mapping = await tx.calendarEvent.findUnique({
        where: {
          tenantId_appointmentId_integrationId: {
            tenantId,
            appointmentId: appt.id,
            integrationId: integration.id,
          },
        },
      });
      return { appt, clinic, integration, mapping };
    });

    if (!ctxData || !ctxData.integration) return { action: 'skipped' };
    const { appt, clinic, integration, mapping } = ctxData;

    if (!integration.autoSyncEnabled || !['CONNECTED', 'SYNCING', 'ERROR'].includes(integration.status)) {
      return { action: 'skipped' };
    }
    // Only confirmed appointments become confirmed Google Calendar events.
    if (appt.status !== 'CONFIRMED') {
      return { action: 'skipped' };
    }

    const payload = buildAppointmentEventPayload({
      appointmentId: appt.id,
      appointmentNumber: appt.appointmentNumber,
      doctorDisplayName: appt.doctorProfile.membership.displayName,
      clinicName: clinic.name,
      branchName: appt.branch.name,
      clinicTimezone: clinic.timezone,
      startsAt: appt.startsAt,
      endsAt: appt.endsAt,
      appointmentType: appt.appointmentType,
      patientFullName: appt.patient.fullName,
      privacyMode: integration.eventPrivacyMode,
    });
    const payloadHash = computePayloadHash(payload);

    if (
      mapping
      && mapping.syncStatus === 'SYNCED'
      && mapping.googleCalendarId === integration.calendarId
      && mapping.payloadHash === payloadHash
    ) {
      return { action: 'skipped', googleEventId: mapping.googleEventId };
    }

    const { accessToken, calendarId } = await this.oauth.getValidAccessToken(tenantId, integration.id);
    const targetEventId = mapping && mapping.googleCalendarId === calendarId
      ? mapping.googleEventId
      : toGoogleEventId(appt.id);

    let result: GoogleCalendarEventResource;
    let action: 'created' | 'updated';
    try {
      if (mapping && mapping.googleCalendarId === calendarId && mapping.syncStatus === 'SYNCED') {
        result = await this.google.patchEvent(accessToken, calendarId, targetEventId, payload);
        action = 'updated';
      } else {
        try {
          result = await this.google.insertEvent(accessToken, calendarId, { ...payload, id: targetEventId });
          action = 'created';
        } catch (err) {
          if (err instanceof GoogleApiError && err.isDuplicateId) {
            result = await this.google.patchEvent(accessToken, calendarId, targetEventId, payload);
            action = 'updated';
          } else {
            throw err;
          }
        }
      }
    } catch (err) {
      await this.handleOutboundError(tenantId, integration.id, appt.doctorProfileId, appt.id, calendarId, targetEventId, jobId, err);
      throw err;
    }

    const now = new Date();
    const durationMs = Date.now() - startedAt;
    const cancelledWhileSyncing = await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const latest = await tx.appointment.findFirst({
        where: { tenantId, id: appt.id },
        select: { status: true },
      });
      await tx.calendarEvent.upsert({
        where: {
          tenantId_appointmentId_integrationId: {
            tenantId,
            appointmentId: appt.id,
            integrationId: integration.id,
          },
        },
        create: {
          tenantId,
          integrationId: integration.id,
          doctorProfileId: appt.doctorProfileId,
          appointmentId: appt.id,
          googleCalendarId: calendarId,
          googleEventId: result.id || targetEventId,
          icalUid: result.iCalUID?.slice(0, 255) ?? null,
          etag: result.etag?.slice(0, 255) ?? null,
          payloadHash,
          syncStatus: 'SYNCED',
          lastSyncedAt: now,
          lastError: null,
        },
        update: {
          googleCalendarId: calendarId,
          googleEventId: result.id || targetEventId,
          icalUid: result.iCalUID?.slice(0, 255) ?? null,
          etag: result.etag?.slice(0, 255) ?? null,
          payloadHash,
          syncStatus: 'SYNCED',
          lastSyncedAt: now,
          lastError: null,
        },
      });
      await tx.appointment.update({
        where: { id: appt.id },
        data: { googleEventId: result.id || targetEventId },
      });
      await tx.googleCalendarAccount.update({
        where: { id: integration.id },
        data: { status: 'CONNECTED', lastSyncAt: now, lastSyncError: null, lastSyncErrorCode: null },
      });
      await tx.calendarSyncLog.create({
        data: {
          tenantId,
          integrationId: integration.id,
          doctorProfileId: appt.doctorProfileId,
          jobId: jobId ?? null,
          direction: 'OUTBOUND',
          action: action === 'created' ? 'event.created' : 'event.updated',
          status: 'SUCCESS',
          itemsProcessed: 1,
          durationMs,
          metadata: { appointmentId: appt.id, appointmentNumber: appt.appointmentNumber },
        },
      });
      return latest?.status === 'CANCELLED';
    });

    // If EVENT_CANCEL ran concurrently before this insert committed, remove the orphan now.
    if (cancelledWhileSyncing) {
      await this.syncAppointmentCancel(tenantId, appt.id, jobId).catch((err) => {
        this.logger.warn(`Failed cleaning up event for concurrently cancelled appointment ${appt.id}: ${sanitizeErrorMessage(err)}`);
      });
    }

    return { action, googleEventId: result.id || targetEventId };
  }

  /** Outbound sync: deletes or marks cancelled an existing Google Calendar event. */
  async syncAppointmentCancel(
    tenantId: string,
    appointmentId: string,
    jobId?: string,
  ): Promise<{ action: 'deleted' | 'marked_cancelled' | 'skipped' }> {
    const startedAt = Date.now();
    const ctxData = await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const appt = await tx.appointment.findFirst({
        where: { tenantId, id: appointmentId },
        select: {
          id: true,
          appointmentNumber: true,
          startsAt: true,
          endsAt: true,
          appointmentType: true,
          doctorProfileId: true,
          doctorProfile: { select: { membership: { select: { displayName: true } } } },
          branch: { select: { name: true } },
          patient: { select: { fullName: true } },
        },
      });
      if (!appt) return null;
      const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true, timezone: true } });
      const integration = await tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId, doctorProfileId: appt.doctorProfileId } },
        select: {
          id: true,
          status: true,
          calendarId: true,
          cancelPolicy: true,
          eventPrivacyMode: true,
        },
      });
      if (!integration) return null;
      const mapping = await tx.calendarEvent.findUnique({
        where: {
          tenantId_appointmentId_integrationId: {
            tenantId,
            appointmentId: appt.id,
            integrationId: integration.id,
          },
        },
      });
      return { appt, clinic, integration, mapping };
    });

    if (!ctxData || !ctxData.mapping || ctxData.mapping.syncStatus === 'DELETED') {
      return { action: 'skipped' };
    }
    const { appt, clinic, integration, mapping } = ctxData;
    if (!['CONNECTED', 'SYNCING', 'ERROR'].includes(integration.status)) {
      return { action: 'skipped' };
    }

    const { accessToken } = await this.oauth.getValidAccessToken(tenantId, integration.id);
    const mode = integration.cancelPolicy;
    try {
      if (mode === 'DELETE') {
        await this.google.deleteEvent(accessToken, mapping.googleCalendarId, mapping.googleEventId);
      } else {
        const body = buildAppointmentEventPayload({
          appointmentId: appt.id,
          appointmentNumber: appt.appointmentNumber,
          doctorDisplayName: appt.doctorProfile.membership.displayName,
          clinicName: clinic.name,
          branchName: appt.branch.name,
          clinicTimezone: clinic.timezone,
          startsAt: appt.startsAt,
          endsAt: appt.endsAt,
          appointmentType: appt.appointmentType,
          patientFullName: appt.patient.fullName,
          privacyMode: integration.eventPrivacyMode,
          statusPrefix: 'CANCELLED',
        });
        await this.google.patchEvent(accessToken, mapping.googleCalendarId, mapping.googleEventId, body);
      }
    } catch (err) {
      await this.handleOutboundError(
        tenantId,
        integration.id,
        appt.doctorProfileId,
        appt.id,
        mapping.googleCalendarId,
        mapping.googleEventId,
        jobId,
        err,
      );
      throw err;
    }

    const now = new Date();
    await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      await tx.calendarEvent.update({
        where: { id: mapping.id },
        data: { syncStatus: 'DELETED', lastSyncedAt: now, lastError: null },
      });
      await tx.googleCalendarAccount.update({
        where: { id: integration.id },
        data: { status: 'CONNECTED', lastSyncAt: now, lastSyncError: null, lastSyncErrorCode: null },
      });
      await tx.calendarSyncLog.create({
        data: {
          tenantId,
          integrationId: integration.id,
          doctorProfileId: appt.doctorProfileId,
          jobId: jobId ?? null,
          direction: 'OUTBOUND',
          action: mode === 'DELETE' ? 'event.deleted' : 'event.marked_cancelled',
          status: 'SUCCESS',
          itemsProcessed: 1,
          durationMs: Date.now() - startedAt,
          metadata: { appointmentId: appt.id, appointmentNumber: appt.appointmentNumber },
        },
      });
    });

    return { action: mode === 'DELETE' ? 'deleted' : 'marked_cancelled' };
  }

  /**
   * Inbound sync: pulls Google Calendar events using `syncToken` incremental sync,
   * falling back automatically to a safe full resync when Google returns `410 Gone`.
   */
  async syncExternalEvents(
    tenantId: string,
    doctorProfileId: string,
    mode: 'incremental' | 'full' = 'incremental',
    jobId?: string,
  ): Promise<SyncRunResult> {
    const startedAt = Date.now();
    const setup = await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const account = await tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId, doctorProfileId } },
        select: { id: true, status: true, calendarId: true, calendarTimezone: true, autoSyncEnabled: true },
      });
      if (!account) return null;
      const clinicTimezone = await timezoneOf(tx, tenantId);
      const syncState = await tx.calendarSyncState.upsert({
        where: {
          tenantId_integrationId_googleCalendarId: {
            tenantId,
            integrationId: account.id,
            googleCalendarId: account.calendarId,
          },
        },
        create: {
          tenantId,
          integrationId: account.id,
          doctorProfileId,
          googleCalendarId: account.calendarId,
          lastSyncStatus: 'PENDING',
        },
        update: {},
      });
      const managedRows = await tx.calendarEvent.findMany({
        where: { tenantId, integrationId: account.id, googleCalendarId: account.calendarId },
        select: { googleEventId: true },
      });
      return {
        account,
        clinicTimezone,
        syncState,
        managedIds: new Set(managedRows.map((r) => r.googleEventId)),
      };
    });

    if (!setup || !['CONNECTED', 'SYNCING', 'ERROR'].includes(setup.account.status)) {
      return { mode, itemsProcessed: 0, conflictsCreated: 0, conflictsResolved: 0, resetFromInvalidToken: false };
    }

    const { account, clinicTimezone, syncState, managedIds } = setup;
    const effectiveTz = account.calendarTimezone || clinicTimezone;

    await this.db.tenant({ tenantId, userId: '' }, (tx) =>
      tx.googleCalendarAccount.update({
        where: { id: account.id },
        data: { status: 'SYNCING' },
      }),
    );

    let activeMode: 'incremental' | 'full' = mode === 'incremental' && syncState.syncToken ? 'incremental' : 'full';
    let resetFromInvalidToken = false;
    let items: GoogleCalendarEventResource[] = [];
    let nextSyncToken: string | undefined;

    try {
      const { accessToken } = await this.oauth.getValidAccessToken(tenantId, account.id);
      const fetchAll = async (useToken?: string) => {
        const collected: GoogleCalendarEventResource[] = [];
        let pageToken: string | undefined;
        let finalToken: string | undefined;
        for (let page = 0; page < MAX_SYNC_PAGES; page += 1) {
          const res = await this.google.listEvents(accessToken, account.calendarId, {
            syncToken: useToken,
            pageToken,
          });
          collected.push(...res.items);
          if (res.nextSyncToken) {
            finalToken = res.nextSyncToken;
            break;
          }
          if (!res.nextPageToken) break;
          pageToken = res.nextPageToken;
        }
        return { collected, finalToken };
      };

      try {
        const fetched = await fetchAll(activeMode === 'incremental' ? syncState.syncToken ?? undefined : undefined);
        items = fetched.collected;
        nextSyncToken = fetched.finalToken;
      } catch (err) {
        if (err instanceof GoogleApiError && err.isSyncTokenInvalid && activeMode === 'incremental') {
          this.logger.warn(`Google syncToken expired (410) for integration ${account.id}; running full resync.`);
          resetFromInvalidToken = true;
          activeMode = 'full';
          await this.db.tenant({ tenantId, userId: '' }, (tx) =>
            tx.calendarSyncState.update({
              where: { id: syncState.id },
              data: { syncToken: null, pageToken: null },
            }),
          );
          const fetched = await fetchAll(undefined);
          items = fetched.collected;
          nextSyncToken = fetched.finalToken;
        } else {
          throw err;
        }
      }
    } catch (err) {
      const apiErr = err instanceof GoogleApiError ? err : null;
      const safeMsg = sanitizeErrorMessage(err);
      await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
        if (apiErr?.isPermissionRevoked) {
          await tx.googleCalendarAccount.update({
            where: { id: account.id },
            data: { status: 'PERMISSION_REVOKED', lastSyncError: safeMsg, lastSyncErrorCode: apiErr.code, revokedAt: new Date(), autoSyncEnabled: false },
          });
        } else if (apiErr?.isAuthExpired) {
          await tx.googleCalendarAccount.update({
            where: { id: account.id },
            data: { status: 'AUTH_EXPIRED', lastSyncError: safeMsg, lastSyncErrorCode: apiErr.code },
          });
        } else {
          await tx.googleCalendarAccount.update({
            where: { id: account.id },
            data: { status: 'ERROR', lastSyncError: safeMsg, lastSyncErrorCode: apiErr?.code ?? 'sync_failed' },
          });
        }
        await tx.calendarSyncState.update({
          where: { id: syncState.id },
          data: {
            lastSyncStatus: 'FAILED',
            lastError: safeMsg,
            consecutiveFailures: { increment: 1 },
          },
        });
        await tx.calendarSyncLog.create({
          data: {
            tenantId,
            integrationId: account.id,
            doctorProfileId,
            jobId: jobId ?? null,
            direction: activeMode === 'full' ? 'FULL' : 'INBOUND',
            action: activeMode === 'full' ? 'sync.full' : 'sync.incremental',
            status: 'ERROR',
            errorCode: apiErr?.code ?? 'sync_failed',
            errorMessage: safeMsg,
            durationMs: Date.now() - startedAt,
          },
        });
      });
      throw err;
    }

    const now = new Date();
    const windowStart = new Date(now.getTime() - SYNC_HORIZON_PAST_DAYS * DAY_MS);
    const windowEnd = new Date(now.getTime() + SYNC_HORIZON_FUTURE_DAYS * DAY_MS);

    const { conflictsCreated, conflictsResolved } = await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const seenIds = new Set<string>();
      for (const raw of items) {
        if (!raw.id) continue;
        seenIds.add(raw.id);
        const times = parseGoogleEventTimes(raw, effectiveTz);
        const isDocdinManaged = raw.extendedProperties?.private?.docdinManaged === 'true'
          || Boolean(raw.extendedProperties?.private?.docdinAppointmentId)
          || managedIds.has(raw.id);
        const status = (raw.status === 'cancelled' || raw.status === 'tentative' ? raw.status : 'confirmed');
        const transparency = raw.transparency === 'transparent' ? 'transparent' : 'opaque';
        const hasPrivateVisibility = raw.visibility === 'private' || raw.visibility === 'confidential';
        // Privacy rule: never store personal event descriptions, attendees, or private titles.
        const titleSummary = !isDocdinManaged && !hasPrivateVisibility && status !== 'cancelled'
          ? sanitizeText(raw.summary, 120)
          : null;
        const sourceUpdatedAt = raw.updated ? new Date(raw.updated) : null;
        const safeUpdated = sourceUpdatedAt && !Number.isNaN(sourceUpdatedAt.getTime()) ? sourceUpdatedAt : null;

        await tx.externalCalendarEvent.upsert({
          where: {
            tenantId_integrationId_googleCalendarId_googleEventId: {
              tenantId,
              integrationId: account.id,
              googleCalendarId: account.calendarId,
              googleEventId: raw.id.slice(0, 255),
            },
          },
          create: {
            tenantId,
            integrationId: account.id,
            doctorProfileId,
            googleCalendarId: account.calendarId,
            googleEventId: raw.id.slice(0, 255),
            recurringEventId: raw.recurringEventId?.slice(0, 255) ?? null,
            etag: raw.etag?.slice(0, 255) ?? null,
            status,
            transparency,
            isAllDay: times.isAllDay,
            startsAt: times.startsAt,
            endsAt: times.endsAt,
            originalTimezone: times.originalTimezone?.slice(0, 64) ?? null,
            recurrence: Array.isArray(raw.recurrence) ? raw.recurrence.slice(0, 20) : [],
            originalStartAt: times.originalStartAt,
            isDocdinManaged,
            hasPrivateVisibility,
            titleSummary,
            sourceUpdatedAt: safeUpdated,
            deletedAt: status === 'cancelled' ? now : null,
          },
          update: {
            recurringEventId: raw.recurringEventId?.slice(0, 255) ?? null,
            etag: raw.etag?.slice(0, 255) ?? null,
            status,
            transparency,
            isAllDay: times.isAllDay,
            // Preserve existing bounds on cancelled events if Google omits start/end.
            ...(times.startsAt ? { startsAt: times.startsAt } : {}),
            ...(times.endsAt ? { endsAt: times.endsAt } : {}),
            ...(times.originalTimezone ? { originalTimezone: times.originalTimezone.slice(0, 64) } : {}),
            ...(Array.isArray(raw.recurrence) ? { recurrence: raw.recurrence.slice(0, 20) } : {}),
            ...(times.originalStartAt ? { originalStartAt: times.originalStartAt } : {}),
            isDocdinManaged,
            hasPrivateVisibility,
            titleSummary,
            sourceUpdatedAt: safeUpdated,
            deletedAt: status === 'cancelled' ? now : null,
          },
        });
      }

      // Only sweep unseen events on a complete full sync (when Google returned a final syncToken).
      if (activeMode === 'full' && nextSyncToken) {
        await tx.externalCalendarEvent.updateMany({
          where: {
            tenantId,
            integrationId: account.id,
            googleCalendarId: account.calendarId,
            deletedAt: null,
            ...(seenIds.size > 0 ? { googleEventId: { notIn: [...seenIds] } } : {}),
          },
          data: { status: 'cancelled', deletedAt: now },
        });
      }

      await this.rebuildBusyPeriods(tx, tenantId, account.id, doctorProfileId, account.calendarId, effectiveTz, windowStart, windowEnd);
      const conflictOutcome = await this.detectConflictsInTx(tx, tenantId, account.id, doctorProfileId, now);

      await tx.calendarSyncState.update({
        where: { id: syncState.id },
        data: {
          syncToken: nextSyncToken ?? (activeMode === 'incremental' ? syncState.syncToken : null),
          pageToken: null,
          lastSyncStatus: 'SYNCED',
          lastError: null,
          consecutiveFailures: 0,
          horizonEnd: windowEnd,
          ...(activeMode === 'full' ? { lastFullSyncAt: now } : { lastIncrementalSyncAt: now }),
        },
      });
      await tx.googleCalendarAccount.update({
        where: { id: account.id },
        data: {
          status: 'CONNECTED',
          lastSyncAt: now,
          lastSyncError: null,
          lastSyncErrorCode: null,
        },
      });
      await tx.calendarSyncLog.create({
        data: {
          tenantId,
          integrationId: account.id,
          doctorProfileId,
          jobId: jobId ?? null,
          direction: activeMode === 'full' ? 'FULL' : 'INBOUND',
          action: resetFromInvalidToken
            ? 'sync.full_token_recovery'
            : activeMode === 'full'
              ? 'sync.full'
              : 'sync.incremental',
          status: conflictOutcome.conflictsCreated > 0 ? 'CONFLICT' : 'SUCCESS',
          itemsProcessed: items.length,
          durationMs: Date.now() - startedAt,
          metadata: {
            resetFromInvalidToken,
            conflictsCreated: conflictOutcome.conflictsCreated,
            conflictsResolved: conflictOutcome.conflictsResolved,
          },
        },
      });

      return conflictOutcome;
    });

    return {
      mode: activeMode,
      itemsProcessed: items.length,
      conflictsCreated,
      conflictsResolved,
      resetFromInvalidToken,
    };
  }

  /** Detects overlaps between upcoming MyClinic appointments and external Google busy periods. */
  async detectConflictsForDoctor(
    tenantId: string,
    doctorProfileId: string,
  ): Promise<{ conflictsCreated: number; conflictsResolved: number }> {
    return this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const account = await tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId, doctorProfileId } },
        select: { id: true },
      });
      if (!account) return { conflictsCreated: 0, conflictsResolved: 0 };
      return this.detectConflictsInTx(tx, tenantId, account.id, doctorProfileId, new Date());
    });
  }

  /** Registers or renews a Google Calendar push notification watch channel if HTTPS webhook URL is configured. */
  async ensureWatchChannel(tenantId: string, doctorProfileId: string, forceRenew = false): Promise<{ renewed: boolean; skipped?: string }> {
    const webhookBase = this.google.webhookBaseUrl;
    if (!webhookBase) return { renewed: false, skipped: 'webhook_not_configured' };
    const isProd = this.config.get('NODE_ENV', { infer: true }) === 'production';
    if (isProd && !webhookBase.startsWith('https://')) return { renewed: false, skipped: 'webhook_requires_https' };

    const data = await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      const account = await tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId, doctorProfileId } },
        select: { id: true, status: true, calendarId: true, autoSyncEnabled: true },
      });
      if (!account || !account.autoSyncEnabled || !['CONNECTED', 'SYNCING'].includes(account.status)) return null;
      const active = await tx.calendarWatchChannel.findFirst({
        where: { tenantId, integrationId: account.id, googleCalendarId: account.calendarId, isActive: true },
        orderBy: { expiresAt: 'desc' },
      });
      return { account, active };
    });

    if (!data) return { renewed: false, skipped: 'integration_inactive' };
    const { account, active } = data;
    const now = Date.now();
    if (!forceRenew && active && active.expiresAt.getTime() - now > WATCH_RENEW_WINDOW_MS) {
      return { renewed: false, skipped: 'still_valid' };
    }

    const { accessToken } = await this.oauth.getValidAccessToken(tenantId, account.id);
    const channelId = `mc-${randomBytes(16).toString('hex')}`;
    const channelToken = randomBytes(32).toString('base64url');
    const webhookAddress = buildGoogleWebhookUrl(webhookBase);

    const watch = await this.google.watchCalendar(accessToken, account.calendarId, {
      channelId,
      address: webhookAddress,
      token: channelToken,
    });

    if (active?.resourceId) {
      await this.google.stopChannel(accessToken, active.channelId, active.resourceId).catch((err) => {
        this.logger.warn(`Failed to stop replaced watch channel: ${sanitizeErrorMessage(err)}`);
      });
    }

    await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      if (active) {
        await tx.calendarWatchChannel.update({
          where: { id: active.id },
          data: { isActive: false, stoppedAt: new Date() },
        });
      }
      await tx.calendarWatchChannel.create({
        data: {
          tenantId,
          integrationId: account.id,
          doctorProfileId,
          googleCalendarId: account.calendarId,
          channelId: watch.id,
          resourceId: watch.resourceId,
          resourceUri: watch.resourceUri?.slice(0, 500) ?? null,
          channelTokenHash: sha256Hex(channelToken),
          webhookAddress,
          expiresAt: new Date(watch.expirationMs),
          isActive: true,
        },
      });
      await tx.calendarSyncLog.create({
        data: {
          tenantId,
          integrationId: account.id,
          doctorProfileId,
          direction: 'WATCH_RENEW',
          action: active ? 'watch.renewed' : 'watch.created',
          status: 'SUCCESS',
          metadata: { expiresAt: new Date(watch.expirationMs).toISOString() },
        },
      });
    });

    return { renewed: true };
  }

  /**
   * Validates an incoming Google Calendar webhook notification strictly by channel ID,
   * constant-time SHA-256 token verification, resource ID match, and active expiry.
   * Never trusts the webhook payload for event data.
   */
  async verifyWebhookNotification(headers: {
    channelId?: string;
    channelToken?: string;
    resourceId?: string;
    resourceState?: string;
  }): Promise<{ tenantId: string; integrationId: string; doctorProfileId: string; shouldSync: boolean } | null> {
    if (!headers.channelId || !headers.channelToken) return null;
    if (headers.channelId.length > 128 || headers.channelToken.length > 256) return null;

    const rows = await this.db.platform('', (tx) =>
      tx.$queryRaw<WatchLookupRow[]>`SELECT * FROM app.lookup_google_watch_channel(${headers.channelId})`,
    );
    const channel = rows[0];
    if (!channel || !channel.is_active) return null;
    if (channel.expires_at.getTime() <= Date.now()) return null;
    if (!safeEqualHex(sha256Hex(headers.channelToken), channel.channel_token_hash)) return null;
    if (channel.resource_id && headers.resourceId !== channel.resource_id) return null;

    const state = (headers.resourceState ?? 'exists').slice(0, 32);
    await this.db.tenant({ tenantId: channel.tenant_id, userId: '' }, (tx) =>
      tx.calendarWatchChannel.update({
        where: { id: channel.id },
        data: { lastNotificationAt: new Date(), lastResourceState: state },
      }),
    );

    return {
      tenantId: channel.tenant_id,
      integrationId: channel.integration_id,
      doctorProfileId: channel.doctor_profile_id,
      shouldSync: state !== 'sync',
    };
  }

  /** Computes availability sync health warnings for doctors without leaking tokens or private titles. */
  async healthForDoctors(
    tx: Tx,
    tenantId: string,
    doctorIds: string[],
    now = new Date(),
  ): Promise<Map<string, DoctorCalendarSyncHealth>> {
    const accounts = doctorIds.length === 0 ? [] : await tx.googleCalendarAccount.findMany({
      where: { tenantId, doctorProfileId: { in: doctorIds } },
      select: {
        doctorProfileId: true,
        status: true,
        lastSyncAt: true,
        unavailablePolicy: true,
        lastSyncError: true,
        autoSyncEnabled: true,
      },
    });
    const byDoctor = new Map(accounts.map((a) => [a.doctorProfileId, a]));
    const staleMs = this.staleThresholdMinutes * 60_000;

    return new Map<string, DoctorCalendarSyncHealth>(doctorIds.map((doctorId) => {
      const a = byDoctor.get(doctorId);
      if (!a || a.status === 'DISCONNECTED' || a.status === 'PENDING') {
        return [doctorId, {
          status: a ? a.status : 'NOT_CONNECTED',
          lastSyncAt: a?.lastSyncAt ?? null,
          isStale: false,
          unavailablePolicy: a?.unavailablePolicy ?? 'WARN',
          lastSyncError: null,
          warning: null,
        }];
      }
      const isErrorState = a.status === 'ERROR' || a.status === 'AUTH_EXPIRED' || a.status === 'PERMISSION_REVOKED';
      const isStale = a.autoSyncEnabled && (
        !a.lastSyncAt || now.getTime() - a.lastSyncAt.getTime() > staleMs
      );
      let warning: string | null = null;
      if (a.status === 'AUTH_EXPIRED') warning = 'Google Calendar authorization expired; external busy events may be out of date.';
      else if (a.status === 'PERMISSION_REVOKED') warning = 'Google Calendar permission was revoked; external busy events are unavailable.';
      else if (a.status === 'ERROR') warning = 'Google Calendar synchronization failed; external busy events may be out of date.';
      else if (isStale) warning = 'Google Calendar sync is stale; confirm external availability before booking.';

      return [doctorId, {
        status: a.status,
        lastSyncAt: a.lastSyncAt,
        isStale: isErrorState || isStale,
        unavailablePolicy: a.unavailablePolicy,
        lastSyncError: isErrorState ? a.lastSyncError : null,
        warning,
      }];
    }));
  }

  private async rebuildBusyPeriods(
    tx: Tx,
    tenantId: string,
    integrationId: string,
    doctorProfileId: string,
    googleCalendarId: string,
    calendarTimezone: string,
    windowStart: Date,
    windowEnd: Date,
  ): Promise<void> {
    const events = await tx.externalCalendarEvent.findMany({
      where: { tenantId, integrationId, googleCalendarId },
    });

    // Collect overridden/cancelled exception start timestamps per recurring master event ID.
    const excludedByMaster = new Map<string, Set<number>>();
    for (const ev of events) {
      if (ev.recurringEventId && ev.originalStartAt) {
        let set = excludedByMaster.get(ev.recurringEventId);
        if (!set) {
          set = new Set<number>();
          excludedByMaster.set(ev.recurringEventId, set);
        }
        set.add(ev.originalStartAt.getTime());
      }
    }

    await tx.externalCalendarBusyPeriod.deleteMany({
      where: { tenantId, integrationId },
    });

    const rows: {
      tenantId: string;
      integrationId: string;
      doctorProfileId: string;
      externalEventId: string;
      startsAt: Date;
      endsAt: Date;
      isAllDay: boolean;
    }[] = [];

    for (const ev of events) {
      const periods = expandExternalEventToBusyPeriods(
        {
          startsAt: ev.startsAt,
          endsAt: ev.endsAt,
          isAllDay: ev.isAllDay,
          originalTimezone: ev.originalTimezone,
          recurrence: ev.recurrence,
          status: ev.status,
          transparency: ev.transparency,
          isDocdinManaged: ev.isDocdinManaged,
          deletedAt: ev.deletedAt,
        },
        calendarTimezone,
        windowStart,
        windowEnd,
        excludedByMaster.get(ev.googleEventId),
      );
      for (const p of periods) {
        rows.push({
          tenantId,
          integrationId,
          doctorProfileId,
          externalEventId: ev.id,
          startsAt: p.startsAt,
          endsAt: p.endsAt,
          isAllDay: p.isAllDay,
        });
      }
    }

    if (rows.length > 0) {
      await tx.externalCalendarBusyPeriod.createMany({ data: rows });
    }
  }

  private async detectConflictsInTx(
    tx: Tx,
    tenantId: string,
    integrationId: string,
    doctorProfileId: string,
    now: Date,
  ): Promise<{ conflictsCreated: number; conflictsResolved: number }> {
    const appointments = await tx.appointment.findMany({
      where: {
        tenantId,
        doctorProfileId,
        status: { in: OCCUPYING },
        endsAt: { gt: now },
      },
      select: { id: true, startsAt: true, endsAt: true, appointmentNumber: true },
    });

    const busy = appointments.length === 0
      ? []
      : await tx.externalCalendarBusyPeriod.findMany({
          where: {
            tenantId,
            integrationId,
            doctorProfileId,
            endsAt: { gt: now },
          },
          select: { externalEventId: true, startsAt: true, endsAt: true },
        });

    const currentPairs = new Map<string, { appointmentId: string; externalEventId: string; aStart: Date; aEnd: Date; eStart: Date; eEnd: Date }>();
    for (const appt of appointments) {
      for (const b of busy) {
        if (b.startsAt < appt.endsAt && appt.startsAt < b.endsAt) {
          const key = `${appt.id}|${b.externalEventId}`;
          if (!currentPairs.has(key)) {
            currentPairs.set(key, {
              appointmentId: appt.id,
              externalEventId: b.externalEventId,
              aStart: appt.startsAt,
              aEnd: appt.endsAt,
              eStart: b.startsAt,
              eEnd: b.endsAt,
            });
          }
        }
      }
    }

    const openConflicts = await tx.calendarConflict.findMany({
      where: { tenantId, integrationId, doctorProfileId, status: 'OPEN' },
      select: { id: true, appointmentId: true, externalEventId: true, externalStartsAt: true, externalEndsAt: true },
    });

    const existingKeys = new Set<string>();
    let conflictsResolved = 0;
    for (const c of openConflicts) {
      if (!c.externalEventId) continue;
      const key = `${c.appointmentId}|${c.externalEventId}`;
      const match = currentPairs.get(key);
      if (!match) {
        await tx.calendarConflict.update({
          where: { id: c.id },
          data: {
            status: 'RESOLVED',
            resolvedAt: now,
            resolutionNote: 'External calendar busy event was removed or no longer overlaps.',
          },
        });
        conflictsResolved += 1;
      } else {
        existingKeys.add(key);
        if (
          c.externalStartsAt?.getTime() !== match.eStart.getTime()
          || c.externalEndsAt?.getTime() !== match.eEnd.getTime()
        ) {
          await tx.calendarConflict.update({
            where: { id: c.id },
            data: {
              kind: 'EXTERNAL_EVENT_MOVED',
              externalStartsAt: match.eStart,
              externalEndsAt: match.eEnd,
            },
          });
        }
      }
    }

    let conflictsCreated = 0;
    for (const [key, pair] of currentPairs) {
      if (existingKeys.has(key)) continue;
      let created: { id: string } | null = null;
      try {
        created = await tx.calendarConflict.create({
          data: {
            tenantId,
            integrationId,
            doctorProfileId,
            appointmentId: pair.appointmentId,
            externalEventId: pair.externalEventId,
            kind: 'EXTERNAL_EVENT_OVERLAP',
            status: 'OPEN',
            appointmentStartsAt: pair.aStart,
            appointmentEndsAt: pair.aEnd,
            externalStartsAt: pair.eStart,
            externalEndsAt: pair.eEnd,
          },
          select: { id: true },
        });
      } catch (err) {
        // Concurrent sync runs are deduplicated by the partial unique index calendar_conflicts_one_open.
        if ((err as { code?: string }).code === 'P2002') continue;
        throw err;
      }
      await this.audit.record(tx, null, {
        action: 'google_calendar.conflict_detected',
        entityType: 'calendar_conflict',
        entityId: created.id,
        tenantId,
        metadata: { doctorProfileId, appointmentId: pair.appointmentId },
      });
      await this.events.emitInTx(tx, {
        tenantId,
        eventType: 'calendar.conflict_detected',
        dedupeKey: `cal-conflict:${created.id}`,
        appointmentId: pair.appointmentId,
        doctorProfileId,
        metadata: { conflictId: created.id },
      });
      conflictsCreated += 1;
    }

    return { conflictsCreated, conflictsResolved };
  }

  private async handleOutboundError(
    tenantId: string,
    integrationId: string,
    doctorProfileId: string,
    appointmentId: string,
    calendarId: string,
    eventId: string,
    jobId: string | undefined,
    err: unknown,
  ): Promise<void> {
    const apiErr = err instanceof GoogleApiError ? err : null;
    const msg = sanitizeErrorMessage(err);
    await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      await tx.calendarEvent.upsert({
        where: {
          tenantId_appointmentId_integrationId: { tenantId, appointmentId, integrationId },
        },
        create: {
          tenantId,
          integrationId,
          doctorProfileId,
          appointmentId,
          googleCalendarId: calendarId,
          googleEventId: eventId,
          syncStatus: 'FAILED',
          lastError: msg,
        },
        update: {
          syncStatus: 'FAILED',
          lastError: msg,
        },
      });
      await tx.calendarSyncLog.create({
        data: {
          tenantId,
          integrationId,
          doctorProfileId,
          jobId: jobId ?? null,
          direction: 'OUTBOUND',
          action: 'event.sync_failed',
          status: 'ERROR',
          errorCode: apiErr?.code ?? 'outbound_failed',
          errorMessage: msg,
          metadata: { appointmentId },
        },
      });
    });
  }
}

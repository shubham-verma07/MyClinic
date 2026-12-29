import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import type { ClinicContext } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';
import { DEFAULT_GOOGLE_CALLBACK_PATH } from '../../config/urls.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import { TenantCipher } from '../../crypto/tenant-cipher.js';
import { DbService } from '../../database/db.service.js';
import { REDIS } from '../../redis/redis.token.js';
import { AuditService } from '../audit/audit.service.js';
import { GOOGLE_EVENTS_SCOPE, GoogleApiError, GoogleCalendarClient } from './google-calendar.client.js';
import { sanitizeErrorMessage } from './recurrence.js';

export const OAUTH_STATE_TTL_SECONDS = 600;
export const OAUTH_BIND_COOKIE = 'gc_oauth_bind';
export const OAUTH_COOKIE_PATH = DEFAULT_GOOGLE_CALLBACK_PATH;

const REFRESH_COL = 'google_calendar_accounts.refresh_token_encrypted';
const ACCESS_COL = 'google_calendar_accounts.access_token_encrypted';
const ACCESS_SKEW_MS = 2 * 60_000;

interface StoredOAuthState {
  tenantId: string;
  userId: string;
  membershipId: string;
  doctorProfileId: string;
  codeVerifier: string;
  nonceHash: string;
}

export interface CallbackOutcome {
  ok: boolean;
  tenantId?: string;
  doctorProfileId?: string;
  integrationId?: string;
  reason?: string;
  redirectUrl: string;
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

@Injectable()
export class GoogleOAuthService {
  private readonly logger = new Logger('GoogleOAuth');

  constructor(
    private readonly db: DbService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly google: GoogleCalendarClient,
    private readonly config: ConfigService<Env, true>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /**
   * Starts the server-side OAuth 2.0 Authorization Code + PKCE flow for the authenticated doctor.
   * Only the owning doctor may initiate connecting their personal Google account.
   */
  async beginConnect(
    ctx: ClinicContext,
    doctorId: string,
  ): Promise<{ authorizationUrl: string; expiresAt: string; bindNonce: string }> {
    const doctor = await this.db.tenant(ctx, (tx) =>
      tx.doctorProfile.findFirst({
        where: { tenantId: ctx.tenantId, id: doctorId },
        select: { id: true, membershipId: true, membership: { select: { user: { select: { email: true } } } } },
      }),
    );
    if (!doctor) throw AppError.notFound('Doctor');
    if (doctor.membershipId !== ctx.membershipId) {
      throw AppError.forbidden('DOCTOR_OWNERSHIP_REQUIRED', 'Only the doctor can connect their own Google account.');
    }

    if (!this.google.isConfigured) {
      throw new AppError(
        503,
        'GOOGLE_NOT_CONFIGURED',
        'Google Calendar integration is not configured on this server. Set Google OAuth environment variables first.',
      );
    }

    const state = randomBytes(32).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const bindNonce = randomBytes(32).toString('base64url');

    const record: StoredOAuthState = {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      membershipId: ctx.membershipId,
      doctorProfileId: doctor.id,
      codeVerifier,
      nonceHash: sha256Hex(bindNonce),
    };

    try {
      await this.redis.set(
        this.stateKey(state),
        JSON.stringify(record),
        'EX',
        OAUTH_STATE_TTL_SECONDS,
      );
    } catch {
      throw new AppError(503, 'OAUTH_STATE_UNAVAILABLE', 'Unable to start Google sign-in right now. Please try again.');
    }

    const authorizationUrl = this.google.buildAuthorizationUrl({
      state,
      codeChallenge,
      loginHint: doctor.membership.user.email,
    });
    return {
      authorizationUrl,
      expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_SECONDS * 1000).toISOString(),
      bindNonce,
    };
  }

  /**
   * Handles the OAuth callback redirect from Google. Strictly validates:
   * - Single-use state in Redis (`GETDEL`)
   * - CSRF browser-binding cookie (`timingSafeEqual` on SHA-256 hash)
   * - Authorization code exchange with PKCE `code_verifier`
   * - Required Google Calendar events scope
   * Encrypts tokens at rest via the clinic's `TenantCipher`.
   */
  async handleCallback(params: {
    state?: string;
    code?: string;
    error?: string;
    bindCookie?: string;
  }): Promise<CallbackOutcome> {
    const publicUrl = this.config.get('APP_PUBLIC_URL', { infer: true }).replace(/\/+$/, '');
    const fail = (reason: string, tenantId?: string): CallbackOutcome => {
      const target = tenantId
        ? `${publicUrl}/c/${tenantId}/settings/calendar?google=error&reason=${encodeURIComponent(reason)}`
        : `${publicUrl}/?google=error&reason=${encodeURIComponent(reason)}`;
      return { ok: false, tenantId, reason, redirectUrl: target };
    };

    if (!this.google.isConfigured) return fail('not_configured');
    if (!params.state || params.state.length < 20 || params.state.length > 128) {
      return fail('invalid_state');
    }

    let rawState: string | null;
    try {
      rawState = await this.redis.getdel(this.stateKey(params.state));
    } catch {
      return fail('state_unavailable');
    }
    if (!rawState) return fail('invalid_state');

    let stored: StoredOAuthState;
    try {
      stored = JSON.parse(rawState) as StoredOAuthState;
    } catch {
      return fail('invalid_state');
    }

    if (!params.bindCookie || !safeEqualHex(sha256Hex(params.bindCookie), stored.nonceHash)) {
      return fail('csrf_check_failed', stored.tenantId);
    }

    if (params.error) {
      return fail(params.error === 'access_denied' ? 'access_denied' : 'oauth_error', stored.tenantId);
    }
    if (!params.code || params.code.length > 2048) {
      return fail('missing_code', stored.tenantId);
    }

    let tokens;
    try {
      tokens = await this.google.exchangeCode(params.code, stored.codeVerifier);
    } catch (err) {
      this.logger.warn(`Google OAuth token exchange failed: ${sanitizeErrorMessage(err)}`);
      return fail('token_exchange_failed', stored.tenantId);
    }

    const grantedScopes = tokens.scope.split(/\s+/).filter(Boolean);
    if (!grantedScopes.includes(GOOGLE_EVENTS_SCOPE)) {
      await this.google.revokeToken(tokens.accessToken).catch(() => {});
      if (tokens.refreshToken) await this.google.revokeToken(tokens.refreshToken).catch(() => {});
      return fail('insufficient_scope', stored.tenantId);
    }

    let userInfo;
    let calendars;
    try {
      userInfo = await this.google.getUserInfo(tokens.accessToken);
      calendars = await this.google.listCalendars(tokens.accessToken);
    } catch (err) {
      this.logger.warn(`Google profile/calendar lookup failed: ${sanitizeErrorMessage(err)}`);
      return fail('profile_fetch_failed', stored.tenantId);
    }

    const primaryCal = calendars.find((c) => c.primary) ?? calendars[0];
    const selectedCalendarId = primaryCal?.id ?? 'primary';
    const selectedCalendarName = primaryCal?.summary ?? 'Primary calendar';
    const selectedTimezone = primaryCal?.timeZone ?? null;

    const scope = { tenantId: stored.tenantId, userId: stored.userId };
    const cipher = await this.crypto.forTenant(scope);
    const now = new Date();
    const accessExpiresAt = new Date(now.getTime() + Math.max(60, tokens.expiresIn) * 1000);

    const existing = await this.db.tenant(scope, (tx) =>
      tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId: stored.tenantId, doctorProfileId: stored.doctorProfileId } },
        select: {
          id: true,
          googleAccountSub: true,
          refreshTokenEncrypted: true,
          accessTokenEncrypted: true,
          calendarId: true,
          watchChannels: { where: { isActive: true }, select: { id: true, channelId: true, resourceId: true } },
        },
      }),
    );

    const isDifferentSub = Boolean(existing?.googleAccountSub && existing.googleAccountSub !== userInfo.sub);
    if (!tokens.refreshToken && (!existing?.refreshTokenEncrypted || isDifferentSub)) {
      return fail('missing_refresh_token', stored.tenantId);
    }

    const accountSwitched = Boolean(
      existing
      && (
        isDifferentSub
        || existing.calendarId !== selectedCalendarId
      ),
    );
    if (accountSwitched && existing?.watchChannels.length) {
      const oldToken = existing.accessTokenEncrypted
        ? cipher.decrypt(ACCESS_COL, existing.id, existing.accessTokenEncrypted)
        : tokens.accessToken;
      for (const ch of existing.watchChannels) {
        if (ch.resourceId) {
          await this.google.stopChannel(oldToken, ch.channelId, ch.resourceId).catch((err) => {
            this.logger.warn(`Failed stopping old watch channel on reconnect: ${sanitizeErrorMessage(err)}`);
          });
        }
      }
    }

    const integrationId = await this.db.tenant(scope, async (tx) => {
      const targetId = existing?.id ?? (await tx.googleCalendarAccount.create({
        data: {
          tenantId: stored.tenantId,
          doctorProfileId: stored.doctorProfileId,
          googleAccountSub: userInfo.sub,
          googleEmail: userInfo.email,
          calendarId: selectedCalendarId,
          calendarName: selectedCalendarName,
          calendarTimezone: selectedTimezone,
          grantedScopes,
          status: 'CONNECTING',
        },
        select: { id: true },
      })).id;

      const encryptedAccess = cipher.encrypt(ACCESS_COL, targetId, tokens.accessToken);
      const encryptedRefresh = tokens.refreshToken
        ? cipher.encrypt(REFRESH_COL, targetId, tokens.refreshToken)
        : undefined;
      const keyVersion = TenantCipher.versionOf(encryptedRefresh ?? encryptedAccess);

      await tx.googleCalendarAccount.update({
        where: { id: targetId },
        data: {
          googleAccountSub: userInfo.sub,
          googleEmail: userInfo.email,
          calendarId: selectedCalendarId,
          calendarName: selectedCalendarName,
          calendarTimezone: selectedTimezone,
          accessTokenEncrypted: encryptedAccess,
          accessTokenExpiresAt: accessExpiresAt,
          ...(encryptedRefresh ? { refreshTokenEncrypted: encryptedRefresh } : {}),
          encryptionKeyVersion: keyVersion,
          grantedScopes,
          status: 'CONNECTED',
          autoSyncEnabled: true,
          lastSyncError: null,
          lastSyncErrorCode: null,
          connectedAt: now,
          disconnectedAt: null,
          revokedAt: null,
        },
      });

      if (accountSwitched) {
        // Prevent external events or watch channels from a previous Google account leaking into the new one.
        await tx.calendarWatchChannel.updateMany({
          where: { tenantId: stored.tenantId, integrationId: targetId, isActive: true },
          data: { isActive: false, stoppedAt: now },
        });
        await tx.externalCalendarBusyPeriod.deleteMany({
          where: { tenantId: stored.tenantId, integrationId: targetId },
        });
        await tx.externalCalendarEvent.updateMany({
          where: { tenantId: stored.tenantId, integrationId: targetId, deletedAt: null },
          data: { status: 'cancelled', deletedAt: now },
        });
        await tx.calendarSyncState.updateMany({
          where: { tenantId: stored.tenantId, integrationId: targetId },
          data: { syncToken: null, pageToken: null },
        });
      }

      // Populate authorized calendar selections cleanly; preserve selection flag on primary.
      await tx.googleCalendarSelection.deleteMany({ where: { tenantId: stored.tenantId, integrationId: targetId } });
      if (calendars.length > 0) {
        await tx.googleCalendarSelection.createMany({
          data: calendars.map((c) => ({
            tenantId: stored.tenantId,
            integrationId: targetId,
            doctorProfileId: stored.doctorProfileId,
            googleCalendarId: c.id,
            summary: c.summary.slice(0, 255),
            timeZone: c.timeZone?.slice(0, 64) ?? null,
            accessRole: c.accessRole.slice(0, 32),
            isPrimary: c.primary,
            isSelected: c.id === selectedCalendarId,
          })),
        });
      }

      await tx.calendarSyncState.upsert({
        where: {
          tenantId_integrationId_googleCalendarId: {
            tenantId: stored.tenantId,
            integrationId: targetId,
            googleCalendarId: selectedCalendarId,
          },
        },
        create: {
          tenantId: stored.tenantId,
          integrationId: targetId,
          doctorProfileId: stored.doctorProfileId,
          googleCalendarId: selectedCalendarId,
          syncToken: null,
          pageToken: null,
          lastSyncStatus: 'PENDING',
        },
        update: {
          syncToken: null,
          pageToken: null,
          lastSyncStatus: 'PENDING',
          lastError: null,
          consecutiveFailures: 0,
        },
      });

      await tx.calendarSyncLog.create({
        data: {
          tenantId: stored.tenantId,
          integrationId: targetId,
          doctorProfileId: stored.doctorProfileId,
          direction: 'INBOUND',
          action: existing ? 'account.reconnected' : 'account.connected',
          status: 'SUCCESS',
          metadata: { calendarCount: calendars.length, encryptionKeyVersion: keyVersion },
        },
      });

      await this.audit.record(
        tx,
        { userId: stored.userId, name: userInfo.email, isPlatform: false },
        {
          action: existing ? 'google_calendar.reconnected' : 'google_calendar.connected',
          entityType: 'google_calendar_account',
          entityId: targetId,
          tenantId: stored.tenantId,
          metadata: { doctorProfileId: stored.doctorProfileId, googleEmail: userInfo.email },
        },
      );

      return targetId;
    });

    return {
      ok: true,
      tenantId: stored.tenantId,
      doctorProfileId: stored.doctorProfileId,
      integrationId,
      redirectUrl: `${publicUrl}/c/${stored.tenantId}/settings/calendar?google=connected`,
    };
  }

  /**
   * Returns a valid plaintext access token in memory only (never logged or returned via HTTP).
   * Automatically refreshes via the encrypted refresh token when expired or nearing expiry.
   */
  async getValidAccessToken(
    tenantId: string,
    integrationId: string,
    opts: { forceRefresh?: boolean; userId?: string } = {},
  ): Promise<{ accessToken: string; calendarId: string; calendarTimezone: string | null }> {
    const scope = { tenantId, userId: opts.userId ?? '' };
    const cipher = await this.crypto.forTenant(scope);

    const account = await this.db.tenant(scope, (tx) =>
      tx.googleCalendarAccount.findFirst({
        where: { tenantId, id: integrationId },
        select: {
          id: true,
          doctorProfileId: true,
          status: true,
          calendarId: true,
          calendarTimezone: true,
          accessTokenEncrypted: true,
          accessTokenExpiresAt: true,
          refreshTokenEncrypted: true,
        },
      }),
    );
    if (!account) throw new AppError(404, 'INTEGRATION_NOT_FOUND', 'Google Calendar integration not found.');
    if (account.status === 'DISCONNECTED' || account.status === 'PERMISSION_REVOKED') {
      throw new AppError(409, 'GOOGLE_DISCONNECTED', 'Google Calendar account is not connected.');
    }

    const now = Date.now();
    if (
      !opts.forceRefresh
      && account.accessTokenEncrypted
      && account.accessTokenExpiresAt
      && account.accessTokenExpiresAt.getTime() - now > ACCESS_SKEW_MS
    ) {
      return {
        accessToken: cipher.decrypt(ACCESS_COL, account.id, account.accessTokenEncrypted),
        calendarId: account.calendarId,
        calendarTimezone: account.calendarTimezone,
      };
    }

    if (!account.refreshTokenEncrypted) {
      await this.markAuthFailure(tenantId, account.id, account.doctorProfileId, 'AUTH_EXPIRED', 'missing_refresh_token', 'Refresh token is missing; reconnect your Google account.');
      throw new AppError(409, 'GOOGLE_AUTH_EXPIRED', 'Google authorization expired. Please reconnect.');
    }

    const refreshToken = cipher.decrypt(REFRESH_COL, account.id, account.refreshTokenEncrypted);
    let refreshed;
    try {
      refreshed = await this.google.refreshAccessToken(refreshToken);
    } catch (err) {
      const apiErr = err instanceof GoogleApiError ? err : null;
      const msg = sanitizeErrorMessage(err);
      if (apiErr?.isPermissionRevoked) {
        await this.markAuthFailure(tenantId, account.id, account.doctorProfileId, 'PERMISSION_REVOKED', apiErr.code, msg);
        throw new AppError(409, 'GOOGLE_PERMISSION_REVOKED', 'Google Calendar permission was revoked. Please reconnect.');
      }
      if (apiErr?.isAuthExpired) {
        await this.markAuthFailure(tenantId, account.id, account.doctorProfileId, 'AUTH_EXPIRED', apiErr.code, msg);
        throw new AppError(409, 'GOOGLE_AUTH_EXPIRED', 'Google authorization expired. Please reconnect.');
      }
      await this.db.tenant(scope, async (tx) => {
        await tx.googleCalendarAccount.update({
          where: { id: account.id },
          data: { status: 'ERROR', lastSyncError: msg, lastSyncErrorCode: apiErr?.code ?? 'refresh_failed' },
        });
        await tx.calendarSyncLog.create({
          data: {
            tenantId,
            integrationId: account.id,
            doctorProfileId: account.doctorProfileId,
            direction: 'TOKEN_REFRESH',
            action: 'token.refresh',
            status: 'ERROR',
            errorCode: apiErr?.code ?? 'refresh_failed',
            errorMessage: msg,
          },
        });
      });
      throw err;
    }

    const encryptedAccess = cipher.encrypt(ACCESS_COL, account.id, refreshed.accessToken);
    const encryptedRefresh = refreshed.refreshToken
      ? cipher.encrypt(REFRESH_COL, account.id, refreshed.refreshToken)
      : undefined;
    const expiresAt = new Date(Date.now() + Math.max(60, refreshed.expiresIn) * 1000);
    const keyVersion = TenantCipher.versionOf(encryptedRefresh ?? encryptedAccess);

    await this.db.tenant(scope, async (tx) => {
      await tx.googleCalendarAccount.update({
        where: { id: account.id },
        data: {
          accessTokenEncrypted: encryptedAccess,
          accessTokenExpiresAt: expiresAt,
          ...(encryptedRefresh ? { refreshTokenEncrypted: encryptedRefresh } : {}),
          encryptionKeyVersion: keyVersion,
          ...(account.status === 'AUTH_EXPIRED' || account.status === 'ERROR'
            ? { status: 'CONNECTED', lastSyncError: null, lastSyncErrorCode: null }
            : {}),
        },
      });
      await tx.calendarSyncLog.create({
        data: {
          tenantId,
          integrationId: account.id,
          doctorProfileId: account.doctorProfileId,
          direction: 'TOKEN_REFRESH',
          action: 'token.refresh',
          status: 'SUCCESS',
          metadata: { rotatedRefreshToken: Boolean(encryptedRefresh), encryptionKeyVersion: keyVersion },
        },
      });
    });

    return {
      accessToken: refreshed.accessToken,
      calendarId: account.calendarId,
      calendarTimezone: account.calendarTimezone,
    };
  }

  /** Transitions integration to AUTH_EXPIRED or PERMISSION_REVOKED and clears dead credentials. */
  async markAuthFailure(
    tenantId: string,
    integrationId: string,
    doctorProfileId: string,
    status: 'AUTH_EXPIRED' | 'PERMISSION_REVOKED',
    errorCode: string,
    errorMessage: string,
  ): Promise<void> {
    const now = new Date();
    const safeMsg = sanitizeErrorMessage(errorMessage);
    await this.db.tenant({ tenantId, userId: '' }, async (tx) => {
      await tx.googleCalendarAccount.update({
        where: { id: integrationId },
        data: {
          status,
          lastSyncErrorCode: errorCode.slice(0, 80),
          lastSyncError: safeMsg,
          accessTokenEncrypted: null,
          accessTokenExpiresAt: null,
          ...(status === 'PERMISSION_REVOKED'
            ? { refreshTokenEncrypted: null, revokedAt: now, autoSyncEnabled: false }
            : {}),
        },
      });
      await tx.calendarSyncLog.create({
        data: {
          tenantId,
          integrationId,
          doctorProfileId,
          direction: 'TOKEN_REFRESH',
          action: status === 'PERMISSION_REVOKED' ? 'account.revoked' : 'account.auth_expired',
          status: 'ERROR',
          errorCode: errorCode.slice(0, 80),
          errorMessage: safeMsg,
        },
      });
      await this.audit.record(tx, null, {
        action: status === 'PERMISSION_REVOKED' ? 'google_calendar.revoked' : 'google_calendar.auth_expired',
        entityType: 'google_calendar_account',
        entityId: integrationId,
        tenantId,
        metadata: { doctorProfileId, errorCode: errorCode.slice(0, 80) },
      });
    });
  }

  /**
   * Disconnects the doctor's Google account: stops watch channels, revokes tokens at Google
   * (best effort), wipes encrypted tokens, clears future external busy periods, preserves logs.
   */
  async disconnect(ctx: ClinicContext, doctorId: string): Promise<void> {
    const cipher = await this.crypto.forTenant(ctx);
    const snapshot = await this.db.tenant(ctx, async (tx) => {
      const doctor = await tx.doctorProfile.findFirst({
        where: { tenantId: ctx.tenantId, id: doctorId },
        select: { id: true, membershipId: true },
      });
      if (!doctor) throw AppError.notFound('Doctor');
      if (doctor.membershipId !== ctx.membershipId) {
        throw AppError.forbidden('DOCTOR_OWNERSHIP_REQUIRED', 'Only the doctor can disconnect their own Google account.');
      }
      const account = await tx.googleCalendarAccount.findUnique({
        where: { tenantId_doctorProfileId: { tenantId: ctx.tenantId, doctorProfileId: doctor.id } },
        select: {
          id: true,
          accessTokenEncrypted: true,
          refreshTokenEncrypted: true,
          watchChannels: { where: { isActive: true }, select: { id: true, channelId: true, resourceId: true } },
        },
      });
      if (!account) throw AppError.notFound('Google Calendar integration');
      return account;
    });

    const accessToken = snapshot.accessTokenEncrypted
      ? cipher.decrypt(ACCESS_COL, snapshot.id, snapshot.accessTokenEncrypted)
      : null;
    const refreshToken = snapshot.refreshTokenEncrypted
      ? cipher.decrypt(REFRESH_COL, snapshot.id, snapshot.refreshTokenEncrypted)
      : null;

    if (accessToken) {
      for (const ch of snapshot.watchChannels) {
        if (ch.resourceId) {
          await this.google.stopChannel(accessToken, ch.channelId, ch.resourceId).catch((err) => {
            this.logger.warn(`Failed to stop Google watch channel on disconnect: ${sanitizeErrorMessage(err)}`);
          });
        }
      }
    }
    const tokenToRevoke = refreshToken ?? accessToken;
    if (tokenToRevoke) {
      await this.google.revokeToken(tokenToRevoke).catch((err) => {
        this.logger.warn(`Failed to revoke Google token on disconnect: ${sanitizeErrorMessage(err)}`);
      });
    }

    const now = new Date();
    await this.db.tenant(ctx, async (tx) => {
      await tx.calendarWatchChannel.updateMany({
        where: { tenantId: ctx.tenantId, integrationId: snapshot.id, isActive: true },
        data: { isActive: false, stoppedAt: now },
      });
      await tx.externalCalendarBusyPeriod.deleteMany({
        where: { tenantId: ctx.tenantId, integrationId: snapshot.id },
      });
      await tx.externalCalendarEvent.updateMany({
        where: { tenantId: ctx.tenantId, integrationId: snapshot.id, deletedAt: null },
        data: { deletedAt: now, status: 'cancelled' },
      });
      await tx.calendarSyncState.updateMany({
        where: { tenantId: ctx.tenantId, integrationId: snapshot.id },
        data: { syncToken: null, pageToken: null },
      });
      await tx.googleCalendarSelection.deleteMany({
        where: { tenantId: ctx.tenantId, integrationId: snapshot.id },
      });
      await tx.calendarConflict.updateMany({
        where: { tenantId: ctx.tenantId, integrationId: snapshot.id, status: 'OPEN' },
        data: { status: 'RESOLVED', resolvedAt: now, resolutionNote: 'Google Calendar account was disconnected.' },
      });
      await tx.googleCalendarAccount.update({
        where: { id: snapshot.id },
        data: {
          status: 'DISCONNECTED',
          refreshTokenEncrypted: null,
          accessTokenEncrypted: null,
          accessTokenExpiresAt: null,
          encryptionKeyVersion: null,
          autoSyncEnabled: false,
          disconnectedAt: now,
          lastSyncError: null,
          lastSyncErrorCode: null,
        },
      });
      await tx.calendarSyncLog.create({
        data: {
          tenantId: ctx.tenantId,
          integrationId: snapshot.id,
          doctorProfileId: doctorId,
          direction: 'INBOUND',
          action: 'account.disconnected',
          status: 'SUCCESS',
        },
      });
      await this.audit.record(tx, ctx, {
        action: 'google_calendar.disconnected',
        entityType: 'google_calendar_account',
        entityId: snapshot.id,
        tenantId: ctx.tenantId,
        metadata: { doctorProfileId: doctorId },
      });
    });
  }

  private stateKey(state: string): string {
    return `google:oauth_state:${sha256Hex(state)}`;
  }
}

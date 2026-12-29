import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import type { GoogleCalendarEventResource, OutboundGoogleEventBody } from './recurrence.js';

export const GOOGLE_REQUIRED_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events',
] as const;

export const GOOGLE_EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events';

const REQUEST_TIMEOUT_MS = 12_000;

export class GoogleApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'GoogleApiError';
  }

  get isAuthExpired(): boolean {
    return this.status === 401;
  }

  get isPermissionRevoked(): boolean {
    return (
      this.code === 'invalid_grant'
      || this.code === 'insufficientPermissions'
      || (this.status === 403 && /insufficient|revoked|forbidden|access_denied/i.test(this.message))
    );
  }

  get isSyncTokenInvalid(): boolean {
    return this.status === 410;
  }

  get isDuplicateId(): boolean {
    return this.status === 409;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }

  get isRateLimited(): boolean {
    return this.status === 429 || (this.status === 403 && /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(this.code));
  }

  get isTransient(): boolean {
    return this.status === 0 || this.status >= 500 || this.isRateLimited;
  }
}

export interface GoogleTokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
  scope: string;
  idToken?: string;
}

export interface GoogleUserInfo {
  sub: string;
  email: string;
}

export interface GoogleCalendarListItem {
  id: string;
  summary: string;
  timeZone?: string;
  accessRole: string;
  primary: boolean;
}

export interface GoogleEventsPage {
  items: GoogleCalendarEventResource[];
  nextPageToken?: string;
  nextSyncToken?: string;
}

export interface GoogleWatchResponse {
  id: string;
  resourceId: string;
  resourceUri?: string;
  expirationMs: number;
}

interface RawErrorPayload {
  error?: string | { code?: number; message?: string; status?: string; errors?: { reason?: string; message?: string }[] };
  error_description?: string;
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 60_000);
  const dateMs = Date.parse(header);
  if (!Number.isNaN(dateMs)) return Math.max(0, Math.min(dateMs - Date.now(), 60_000));
  return undefined;
}

function parseGoogleError(status: number, body: unknown, retryAfterMs?: number): GoogleApiError {
  const payload = (typeof body === 'object' && body !== null ? body : {}) as RawErrorPayload;
  if (typeof payload.error === 'string') {
    const desc = payload.error_description ?? payload.error;
    return new GoogleApiError(status, payload.error, `Google OAuth error (${payload.error}): ${desc}`.slice(0, 300), retryAfterMs);
  }
  const reason = payload.error?.errors?.[0]?.reason ?? payload.error?.status ?? `http_${status}`;
  const msg = payload.error?.message ?? `Google Calendar API returned HTTP ${status}`;
  return new GoogleApiError(status, reason, msg.slice(0, 300), retryAfterMs);
}

@Injectable()
export class GoogleCalendarClient {
  constructor(private readonly config: ConfigService<Env, true>) {}

  get isConfigured(): boolean {
    return (
      this.config.get('GOOGLE_INTEGRATION_ENABLED', { infer: true }) === 'true'
      && Boolean(this.config.get('GOOGLE_CLIENT_ID', { infer: true }))
      && Boolean(this.config.get('GOOGLE_CLIENT_SECRET', { infer: true }))
      && Boolean(this.config.get('GOOGLE_REDIRECT_URI', { infer: true }))
    );
  }

  get redirectUri(): string {
    return this.config.get('GOOGLE_REDIRECT_URI', { infer: true }) ?? '';
  }

  get webhookBaseUrl(): string | undefined {
    const v = this.config.get('GOOGLE_WEBHOOK_BASE_URL', { infer: true });
    return v ? v.replace(/\/+$/, '') : undefined;
  }

  private get clientId(): string {
    return this.config.get('GOOGLE_CLIENT_ID', { infer: true }) ?? '';
  }

  private get clientSecret(): string {
    return this.config.get('GOOGLE_CLIENT_SECRET', { infer: true }) ?? '';
  }

  private get authUrl(): string {
    return this.config.get('GOOGLE_AUTH_URL', { infer: true });
  }

  private get oauthBase(): string {
    return this.config.get('GOOGLE_OAUTH_BASE_URL', { infer: true }).replace(/\/+$/, '');
  }

  private get apiBase(): string {
    return this.config.get('GOOGLE_API_BASE_URL', { infer: true }).replace(/\/+$/, '');
  }

  buildAuthorizationUrl(params: { state: string; codeChallenge: string; loginHint?: string }): string {
    const url = new URL(this.authUrl);
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', this.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', GOOGLE_REQUIRED_SCOPES.join(' '));
    url.searchParams.set('access_type', 'offline');
    // Force consent screen so Google issues a refresh token reliably on reconnect.
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('include_granted_scopes', 'false');
    url.searchParams.set('state', params.state);
    url.searchParams.set('code_challenge', params.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    if (params.loginHint) url.searchParams.set('login_hint', params.loginHint);
    return url.toString();
  }

  async exchangeCode(code: string, codeVerifier: string): Promise<GoogleTokenResponse> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: this.clientId,
      client_secret: this.clientSecret,
      redirect_uri: this.redirectUri,
      code_verifier: codeVerifier,
    });
    const data = await this.request<{
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      scope?: string;
      id_token?: string;
    }>(`${this.oauthBase}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresIn: data.expires_in ?? 3600,
      scope: data.scope ?? '',
      idToken: data.id_token,
    };
  }

  async refreshAccessToken(refreshToken: string): Promise<GoogleTokenResponse> {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });
    const data = await this.request<{
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      scope?: string;
    }>(`${this.oauthBase}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresIn: data.expires_in ?? 3600,
      scope: data.scope ?? '',
    };
  }

  async revokeToken(token: string): Promise<void> {
    const body = new URLSearchParams({ token });
    try {
      await this.request(`${this.oauthBase}/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
    } catch (err) {
      // Already revoked/expired tokens return 400 invalid_token on revoke; treat as clean disconnect.
      if (err instanceof GoogleApiError && err.status === 400) return;
      throw err;
    }
  }

  async getUserInfo(accessToken: string): Promise<GoogleUserInfo> {
    const data = await this.request<{ sub: string; email: string }>(
      `${this.apiBase}/oauth2/v3/userinfo`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!data.email || !data.sub) {
      throw new GoogleApiError(502, 'invalid_userinfo', 'Google account profile did not include email and identifier.');
    }
    return { sub: data.sub, email: data.email.toLowerCase() };
  }

  async listCalendars(accessToken: string): Promise<GoogleCalendarListItem[]> {
    const items: GoogleCalendarListItem[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const url = new URL(`${this.apiBase}/calendar/v3/users/me/calendarList`);
      url.searchParams.set('maxResults', '100');
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      const data = await this.request<{
        items?: { id: string; summary?: string; summaryOverride?: string; timeZone?: string; accessRole?: string; primary?: boolean }[];
        nextPageToken?: string;
      }>(url.toString(), { headers: { Authorization: `Bearer ${accessToken}` } });

      for (const c of data.items ?? []) {
        items.push({
          id: c.id,
          summary: c.summaryOverride || c.summary || c.id,
          timeZone: c.timeZone,
          accessRole: c.accessRole ?? 'reader',
          primary: Boolean(c.primary),
        });
      }
      pageToken = data.nextPageToken;
      if (!pageToken) break;
    }
    return items;
  }

  async listEvents(
    accessToken: string,
    calendarId: string,
    opts: { syncToken?: string; pageToken?: string },
  ): Promise<GoogleEventsPage> {
    const url = new URL(`${this.apiBase}/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
    url.searchParams.set('maxResults', '250');
    url.searchParams.set('showDeleted', 'true');
    // Note: syncToken cannot be combined with timeMin/timeMax/orderBy/q/iCalUID per Google Calendar API v3 rules.
    if (opts.syncToken) {
      url.searchParams.set('syncToken', opts.syncToken);
    } else {
      // singleEvents=false preserves master RRULEs and exception instances during incremental sync.
      url.searchParams.set('singleEvents', 'false');
    }
    if (opts.pageToken) url.searchParams.set('pageToken', opts.pageToken);

    const data = await this.request<{
      items?: GoogleCalendarEventResource[];
      nextPageToken?: string;
      nextSyncToken?: string;
    }>(url.toString(), { headers: { Authorization: `Bearer ${accessToken}` } });

    return {
      items: data.items ?? [],
      nextPageToken: data.nextPageToken,
      nextSyncToken: data.nextSyncToken,
    };
  }

  async insertEvent(
    accessToken: string,
    calendarId: string,
    event: OutboundGoogleEventBody,
  ): Promise<GoogleCalendarEventResource> {
    return this.request<GoogleCalendarEventResource>(
      `${this.apiBase}/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(event),
      },
    );
  }

  async patchEvent(
    accessToken: string,
    calendarId: string,
    eventId: string,
    event: Partial<OutboundGoogleEventBody>,
  ): Promise<GoogleCalendarEventResource> {
    return this.request<GoogleCalendarEventResource>(
      `${this.apiBase}/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(event),
      },
    );
  }

  async deleteEvent(accessToken: string, calendarId: string, eventId: string): Promise<void> {
    try {
      await this.request(
        `${this.apiBase}/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
    } catch (err) {
      if (err instanceof GoogleApiError && (err.isNotFound || err.status === 410)) return;
      throw err;
    }
  }

  async watchCalendar(
    accessToken: string,
    calendarId: string,
    params: { channelId: string; address: string; token: string; ttlSeconds?: number },
  ): Promise<GoogleWatchResponse> {
    const data = await this.request<{
      id: string;
      resourceId: string;
      resourceUri?: string;
      expiration?: string;
    }>(
      `${this.apiBase}/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/watch`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          id: params.channelId,
          type: 'web_hook',
          address: params.address,
          token: params.token,
          params: { ttl: String(params.ttlSeconds ?? 7 * 86_400) },
        }),
      },
    );
    const exp = data.expiration ? Number(data.expiration) : Date.now() + 7 * 86_400_000;
    return {
      id: data.id,
      resourceId: data.resourceId,
      resourceUri: data.resourceUri,
      expirationMs: Number.isFinite(exp) ? exp : Date.now() + 7 * 86_400_000,
    };
  }

  async stopChannel(accessToken: string, channelId: string, resourceId: string): Promise<void> {
    try {
      await this.request(`${this.apiBase}/calendar/v3/channels/stop`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ id: channelId, resourceId }),
      });
    } catch (err) {
      if (err instanceof GoogleApiError && (err.isNotFound || err.status === 400)) return;
      throw err;
    }
  }

  private async request<T = unknown>(url: string, init: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (err) {
      const msg = err instanceof Error && err.name === 'TimeoutError'
        ? 'Google API request timed out'
        : 'Unable to reach Google API';
      throw new GoogleApiError(0, 'network_error', msg);
    }

    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) {
      throw parseGoogleError(res.status, parsed, parseRetryAfter(res.headers.get('retry-after')));
    }
    return parsed as T;
  }
}

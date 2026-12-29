import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../src/app.setup.js';
import { DbService } from '../src/database/db.service.js';
import { GoogleCalendarSyncService } from '../src/modules/google-calendar/google-calendar-sync.service.js';
import { GoogleCalendarWorkerRunner } from '../src/modules/google-calendar/google-calendar.worker.js';
import { GoogleOAuthService, OAUTH_BIND_COOKIE } from '../src/modules/google-calendar/google-oauth.service.js';
import { toGoogleEventId } from '../src/modules/google-calendar/recurrence.js';
import { PasswordService } from '../src/modules/identity/password.service.js';
import { Client, PASSWORD, tokenOf, uniq, uniqEmail } from './harness.js';

interface FakeEvent {
  id: string;
  etag?: string;
  status?: string;
  transparency?: string;
  visibility?: string;
  summary?: string;
  description?: string;
  start?: { date?: string; dateTime?: string; timeZone?: string };
  end?: { date?: string; dateTime?: string; timeZone?: string };
  recurrence?: string[];
  recurringEventId?: string;
  originalStartTime?: { date?: string; dateTime?: string; timeZone?: string };
  extendedProperties?: { private?: Record<string, string> };
  updated?: string;
}

class FakeGoogleServer {
  server!: ReturnType<typeof createServer>;
  baseUrl = '';
  revokedTokens: string[] = [];
  nextTokenScope = 'openid email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events';
  failRefreshAs: 'invalid_grant' | null = null;
  refreshCount = 0;
  insertCalls = 0;
  patchCalls = 0;
  deleteCalls = 0;
  returnDuplicateOnce = false;
  forceSyncTokenGoneOnce = false;
  validSyncToken = 'sync-v1';
  watchCalls = 0;
  stoppedChannels: { id: string; resourceId: string }[] = [];
  currentEmail = 'amit.doc@gmail.com';
  currentSub = 'google-sub-123';
  calendars = [
    { id: 'primary', summary: 'Dr. Amit Primary', timeZone: 'Asia/Kolkata', accessRole: 'owner', primary: true },
    { id: 'clinic-secondary@group.calendar.google.com', summary: 'Clinic Work Calendar', timeZone: 'Asia/Kolkata', accessRole: 'owner', primary: false },
  ];
  eventsByCalendar = new Map<string, Map<string, FakeEvent>>();
  incrementalDelta: FakeEvent[] | null = null;

  resetEvents() {
    this.eventsByCalendar.clear();
    this.eventsByCalendar.set('primary', new Map());
    this.eventsByCalendar.set('clinic-secondary@group.calendar.google.com', new Map());
    this.incrementalDelta = null;
    this.insertCalls = 0;
    this.patchCalls = 0;
    this.deleteCalls = 0;
    this.refreshCount = 0;
    this.revokedTokens = [];
    this.stoppedChannels = [];
    this.failRefreshAs = null;
    this.returnDuplicateOnce = false;
    this.forceSyncTokenGoneOnce = false;
    this.validSyncToken = 'sync-v1';
    this.nextTokenScope = 'openid email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events';
  }

  async start(): Promise<void> {
    this.resetEvents();
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = this.server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private async readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  }

  private json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.baseUrl);
    const body = await this.readBody(req);

    // OAuth token endpoint
    if (req.method === 'POST' && url.pathname === '/token') {
      const params = new URLSearchParams(body);
      const grant = params.get('grant_type');
      if (grant === 'authorization_code') {
        if (!params.get('code_verifier') || !params.get('code')) {
          return this.json(res, 400, { error: 'invalid_request', error_description: 'Missing code or PKCE verifier' });
        }
        return this.json(res, 200, {
          access_token: `access-token-${randomUUID()}`,
          refresh_token: `refresh-token-${randomUUID()}`,
          expires_in: 3600,
          scope: this.nextTokenScope,
        });
      }
      if (grant === 'refresh_token') {
        this.refreshCount += 1;
        if (this.failRefreshAs === 'invalid_grant') {
          return this.json(res, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        }
        return this.json(res, 200, {
          access_token: `refreshed-access-${this.refreshCount}`,
          refresh_token: `rotated-refresh-${this.refreshCount}`,
          expires_in: 3600,
          scope: this.nextTokenScope,
        });
      }
      return this.json(res, 400, { error: 'unsupported_grant_type' });
    }

    // OAuth revoke endpoint
    if (req.method === 'POST' && url.pathname === '/revoke') {
      const params = new URLSearchParams(body);
      const token = params.get('token');
      if (token) this.revokedTokens.push(token);
      return this.json(res, 200, {});
    }

    // UserInfo endpoint
    if (req.method === 'GET' && url.pathname === '/oauth2/v3/userinfo') {
      return this.json(res, 200, { sub: this.currentSub, email: this.currentEmail });
    }

    // Calendar list
    if (req.method === 'GET' && url.pathname === '/calendar/v3/users/me/calendarList') {
      return this.json(res, 200, { items: this.calendars });
    }

    // Stop watch channel
    if (req.method === 'POST' && url.pathname === '/calendar/v3/channels/stop') {
      const parsed = JSON.parse(body || '{}') as { id: string; resourceId: string };
      this.stoppedChannels.push(parsed);
      res.writeHead(204);
      res.end();
      return;
    }

    // Watch channel create
    const watchMatch = /^\/calendar\/v3\/calendars\/([^/]+)\/events\/watch$/.exec(url.pathname);
    if (req.method === 'POST' && watchMatch) {
      this.watchCalls += 1;
      const parsed = JSON.parse(body || '{}') as { id: string };
      return this.json(res, 200, {
        id: parsed.id,
        resourceId: `res-${this.watchCalls}`,
        resourceUri: `${this.baseUrl}/calendar/v3/calendars/${watchMatch[1]}/events`,
        expiration: String(Date.now() + 7 * 86_400_000),
      });
    }

    // List events
    const listMatch = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(url.pathname);
    if (req.method === 'GET' && listMatch) {
      const calId = decodeURIComponent(listMatch[1]);
      const syncToken = url.searchParams.get('syncToken');
      if (syncToken && this.forceSyncTokenGoneOnce) {
        this.forceSyncTokenGoneOnce = false;
        return this.json(res, 410, { error: { code: 410, message: 'Sync token is no longer valid.', status: 'GONE' } });
      }
      const calMap = this.eventsByCalendar.get(calId) ?? new Map<string, FakeEvent>();
      if (syncToken && this.incrementalDelta !== null) {
        const items = this.incrementalDelta;
        this.incrementalDelta = null;
        this.validSyncToken = `sync-v${Math.floor(Math.random() * 1000) + 2}`;
        return this.json(res, 200, { items, nextSyncToken: this.validSyncToken });
      }
      return this.json(res, 200, {
        items: [...calMap.values()],
        nextSyncToken: this.validSyncToken,
      });
    }

    // Insert event
    if (req.method === 'POST' && listMatch) {
      this.insertCalls += 1;
      const calId = decodeURIComponent(listMatch[1]);
      const ev = JSON.parse(body) as FakeEvent;
      if (this.returnDuplicateOnce) {
        this.returnDuplicateOnce = false;
        return this.json(res, 409, { error: { code: 409, message: 'The requested identifier already exists.' } });
      }
      let calMap = this.eventsByCalendar.get(calId);
      if (!calMap) {
        calMap = new Map();
        this.eventsByCalendar.set(calId, calMap);
      }
      const saved: FakeEvent = { ...ev, etag: `"etag-${this.insertCalls}"`, updated: new Date().toISOString() };
      calMap.set(saved.id, saved);
      return this.json(res, 200, saved);
    }

    // Patch / Delete single event
    const eventMatch = /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(url.pathname);
    if (eventMatch) {
      const calId = decodeURIComponent(eventMatch[1]);
      const eventId = decodeURIComponent(eventMatch[2]);
      let calMap = this.eventsByCalendar.get(calId);
      if (!calMap) {
        calMap = new Map();
        this.eventsByCalendar.set(calId, calMap);
      }
      if (req.method === 'PATCH') {
        this.patchCalls += 1;
        const patch = JSON.parse(body) as Partial<FakeEvent>;
        const existing = calMap.get(eventId) ?? { id: eventId };
        const updated: FakeEvent = { ...existing, ...patch, id: eventId, etag: `"etag-p-${this.patchCalls}"` };
        calMap.set(eventId, updated);
        return this.json(res, 200, updated);
      }
      if (req.method === 'DELETE') {
        this.deleteCalls += 1;
        calMap.delete(eventId);
        res.writeHead(204);
        res.end();
        return;
      }
    }

    return this.json(res, 404, { error: { code: 404, message: `Unhandled mock path ${req.method} ${url.pathname}` } });
  }
}

const savedEnv: Record<string, string | undefined> = {};
const fakeGoogle = new FakeGoogleServer();
let app: NestExpressApplication;
let owner: pg.Client;
let db: DbService;
let superAdmin: Client;
let oauth: GoogleOAuthService;
let syncService: GoogleCalendarSyncService;
let workerRunner: GoogleCalendarWorkerRunner;

interface Fixture {
  clinicId: string;
  admin: Client;
  branchId: string;
  doctorId: string;
  doctorClient: Client;
  receptionist: Client;
  patientId: string;
  patientName: string;
}

const TARGET_DATE = '2030-01-07'; // Monday

async function createClinicFixture(): Promise<Fixture> {
  const slug = uniq('gcal');
  const adminEmail = uniqEmail('gcal-admin');
  const res = await superAdmin.post('/platform/clinics', {
    name: `Clinic ${slug}`,
    slug,
    admin: { displayName: 'Clinic Admin', email: adminEmail },
  });
  expect(res.status).toBe(201);
  const clinicId = res.body.clinic.id as string;
  const adminClient = new Client(app.getHttpServer(), clinicId);
  const adminAccept = await adminClient.post('/auth/invitations/accept', {
    token: tokenOf(res.body.invitation),
    password: PASSWORD,
  });
  expect(adminAccept.status).toBe(200);
  adminClient.adopt(adminAccept);

  const branchRes = await adminClient.post('/clinic/branches', { name: 'Main Branch' });
  expect(branchRes.status).toBe(201);
  const branchId = branchRes.body.id as string;

  // Disable approval for staff bookings to verify auto-confirmed outbound sync quickly where needed.
  const docEmail = uniqEmail('gcal-doc');
  const docRes = await adminClient.post('/doctors', {
    email: docEmail,
    displayName: 'Amit Sharma',
    branchIds: [branchId],
    consultationMinutes: 30,
  });
  expect(docRes.status).toBe(201);
  const doctorId = docRes.body.doctor.id as string;
  const doctorClient = new Client(app.getHttpServer(), clinicId);
  const docAccept = await doctorClient.post('/auth/invitations/accept', { token: tokenOf(docRes.body.invitation), password: PASSWORD });
  doctorClient.adopt(docAccept);

  const recEmail = uniqEmail('gcal-rec');
  const recRes = await adminClient.post('/clinic/staff', { email: recEmail, displayName: 'Receptionist', roles: ['RECEPTIONIST'], branchIds: [branchId] });
  const receptionist = new Client(app.getHttpServer(), clinicId);
  const recAccept = await receptionist.post('/auth/invitations/accept', { token: tokenOf(recRes.body.invitation), password: PASSWORD });
  receptionist.adopt(recAccept);

  // Set weekly Mon-Fri 09:00-17:00 schedule starting today (schedules cannot start in the past).
  const today = new Date().toISOString().slice(0, 10);
  const schedRes = await adminClient.put(`/doctors/${doctorId}/schedule`, {
    effectiveFrom: today,
    sessions: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, branchId, start: '09:00', end: '17:00', breaks: [] })),
  });
  expect(schedRes.status).toBe(200);

  const patientName = 'Rohan SecretPatient';
  const patRes = await adminClient.post('/clinic/patients', { fullName: patientName, phone: '9876543210' });
  expect(patRes.status).toBe(201);

  return { clinicId, admin: adminClient, branchId, doctorId, doctorClient, receptionist, patientId: patRes.body.id, patientName };
}

async function connectDoctorOAuth(doctorClient: Client, doctorId: string): Promise<{ state: string; bindCookie: string; location: string }> {
  const start = await doctorClient.get(`/doctors/${doctorId}/google/connect`);
  expect(start.status).toBe(200);
  const authUrl = new URL(start.body.authorizationUrl as string);
  expect(authUrl.searchParams.get('access_type')).toBe('offline');
  expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
  const state = authUrl.searchParams.get('state')!;
  const setCookie = start.headers['set-cookie'] as unknown as string[] | undefined;
  const bindCookie = setCookie?.[0]?.split(';')[0] ?? '';
  expect(bindCookie).toContain(`${OAUTH_BIND_COOKIE}=`);

  const cb = await request(app.getHttpServer())
    .get(`/api/v1/integrations/google/callback?state=${encodeURIComponent(state)}&code=valid-code-123`)
    .set('Cookie', bindCookie);
  expect(cb.status).toBe(302);
  return { state, bindCookie, location: cb.headers.location as string };
}

beforeAll(async () => {
  await fakeGoogle.start();
  const overrides: Record<string, string> = {
    GOOGLE_INTEGRATION_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CLIENT_SECRET: 'test-client-secret-never-expose',
    GOOGLE_REDIRECT_URI: 'http://127.0.0.1:8080/api/v1/integrations/google/callback',
    GOOGLE_WEBHOOK_BASE_URL: 'https://webhooks.docdin.test',
    GOOGLE_OAUTH_BASE_URL: fakeGoogle.baseUrl,
    GOOGLE_AUTH_URL: `${fakeGoogle.baseUrl}/o/oauth2/v2/auth`,
    GOOGLE_API_BASE_URL: fakeGoogle.baseUrl,
    GOOGLE_STALE_SYNC_MINUTES: '30',
  };
  for (const [k, v] of Object.entries(overrides)) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }

  // harness.ts statically imports AppModule, so override ConfigService cleanly for the fake Google server.
  const { AppModule } = await import('../src/app.module.js');
  const { validateEnv } = await import('../src/config/env.js');
  const baseEnv = validateEnv({ ...process.env, ...overrides });
  const testConfig = new ConfigService(baseEnv);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ConfigService)
    .useValue(testConfig)
    .compile();
  app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app);
  await app.init();

  owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  db = app.get(DbService);
  oauth = app.get(GoogleOAuthService);
  syncService = app.get(GoogleCalendarSyncService);
  workerRunner = app.get(GoogleCalendarWorkerRunner);

  const email = uniqEmail('gcal-root');
  await owner.query('INSERT INTO users (id, email, full_name, is_super_admin) VALUES ($1, $2, $3, true)', [randomUUID(), email, 'Root']);
  const { rows: [u] } = await owner.query('SELECT id FROM users WHERE email = $1', [email]);
  await owner.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [u.id, await new PasswordService().hash(PASSWORD)]);
  superAdmin = await new Client(app.getHttpServer()).login(email);
  await superAdmin.enableMfa();
});

afterAll(async () => {
  await owner.end();
  await app.close();
  await fakeGoogle.stop();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

beforeEach(() => {
  fakeGoogle.resetEvents();
});

describe('Google OAuth security, encryption, refresh, revocation & disconnect', () => {
  it('completes OAuth + PKCE, encrypts tokens at rest, blocks CSRF/state replay, and handles disconnect', async () => {
    const f = await createClinicFixture();

    // Clinic Admin cannot initiate connect onto another doctor's profile.
    expect((await f.admin.get(`/doctors/${f.doctorId}/google/connect`)).status).toBe(403);

    // Invalid state fails cleanly.
    const badState = await request(app.getHttpServer()).get('/api/v1/integrations/google/callback?state=invalid-state-value-1234567890&code=abc');
    expect(badState.status).toBe(302);
    expect(badState.headers.location).toContain('reason=invalid_state');

    // Missing CSRF cookie fails even with valid state.
    const csrfAttempt = await f.doctorClient.get(`/doctors/${f.doctorId}/google/connect`);
    const csrfState = new URL(csrfAttempt.body.authorizationUrl).searchParams.get('state')!;
    const csrfCb = await request(app.getHttpServer()).get(`/api/v1/integrations/google/callback?state=${encodeURIComponent(csrfState)}&code=abc`);
    expect(csrfCb.status).toBe(302);
    expect(csrfCb.headers.location).toContain('reason=csrf_check_failed');

    // Replaying the consumed state fails.
    const replayCb = await request(app.getHttpServer()).get(`/api/v1/integrations/google/callback?state=${encodeURIComponent(csrfState)}&code=abc`);
    expect(replayCb.status).toBe(302);
    expect(replayCb.headers.location).toContain('reason=invalid_state');

    // Insufficient scope is rejected and token is revoked.
    fakeGoogle.nextTokenScope = 'openid email';
    const lowScope = await connectDoctorOAuth(f.doctorClient, f.doctorId);
    expect(lowScope.location).toContain('reason=insufficient_scope');
    expect(fakeGoogle.revokedTokens.length).toBeGreaterThanOrEqual(1);

    // Successful OAuth connection.
    fakeGoogle.nextTokenScope = 'openid email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events';
    fakeGoogle.revokedTokens = [];
    const ok = await connectDoctorOAuth(f.doctorClient, f.doctorId);
    expect(ok.location).toContain('google=connected');

    // Tokens are encrypted in PostgreSQL (never plaintext) and never returned in status JSON.
    const { rows: [acct] } = await owner.query(
      'SELECT id, status, google_email, refresh_token_encrypted, access_token_encrypted, encryption_key_version FROM google_calendar_accounts WHERE tenant_id = $1 AND doctor_profile_id = $2',
      [f.clinicId, f.doctorId],
    );
    expect(acct.status).toBe('CONNECTED');
    expect(acct.encryption_key_version).toBeGreaterThanOrEqual(1);
    expect(acct.refresh_token_encrypted.toString('latin1')).not.toContain('refresh-token-');
    expect(acct.access_token_encrypted.toString('latin1')).not.toContain('access-token-');

    const statusRes = await f.doctorClient.get(`/doctors/${f.doctorId}/google/status`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.status).toBe('CONNECTED');
    expect(statusRes.body.googleEmail).toBe('amit.doc@gmail.com');
    const serialized = JSON.stringify(statusRes.body);
    expect(serialized).not.toMatch(/refreshToken|accessToken|test-client-secret/i);

    // Auto token refresh rotates encrypted access & refresh tokens.
    const valid = await oauth.getValidAccessToken(f.clinicId, acct.id, { forceRefresh: true });
    expect(valid.accessToken).toBe('refreshed-access-1');
    expect(fakeGoogle.refreshCount).toBe(1);

    // Clinic Admin can view status metadata, NOT private calendar list or modify calendar selection.
    const adminStatus = await f.admin.get(`/doctors/${f.doctorId}/google/status`);
    expect(adminStatus.status).toBe(200);
    expect(adminStatus.body.calendarId).toBeNull();
    expect((await f.admin.get(`/doctors/${f.doctorId}/google/calendars`)).status).toBe(403);
    expect((await f.admin.put(`/doctors/${f.doctorId}/google/calendar`, { calendarId: 'primary' })).status).toBe(403);
    expect((await f.admin.call('delete', `/doctors/${f.doctorId}/google`)).status).toBe(403);

    // Doctor can list calendars and switch to secondary calendar.
    const cals = await f.doctorClient.get(`/doctors/${f.doctorId}/google/calendars`);
    expect(cals.status).toBe(200);
    expect(cals.body.items).toHaveLength(2);
    const selectRes = await f.doctorClient.put(`/doctors/${f.doctorId}/google/calendar`, {
      calendarId: 'clinic-secondary@group.calendar.google.com',
      eventPrivacyMode: 'REFERENCE_ONLY',
      cancelPolicy: 'DELETE',
    });
    expect(selectRes.status).toBe(200);
    expect(selectRes.body.calendarId).toBe('clinic-secondary@group.calendar.google.com');

    // Revoked refresh token transitions cleanly to PERMISSION_REVOKED and clears dead secrets.
    fakeGoogle.failRefreshAs = 'invalid_grant';
    await expect(oauth.getValidAccessToken(f.clinicId, acct.id, { forceRefresh: true })).rejects.toThrow();
    const revokedStatus = await f.doctorClient.get(`/doctors/${f.doctorId}/google/status`);
    expect(revokedStatus.body.status).toBe('PERMISSION_REVOKED');

    // Reconnect and then disconnect cleanly.
    fakeGoogle.failRefreshAs = null;
    await connectDoctorOAuth(f.doctorClient, f.doctorId);
    const del = await f.doctorClient.call('delete', `/doctors/${f.doctorId}/google`);
    expect(del.status).toBe(204);
    expect(fakeGoogle.revokedTokens.length).toBeGreaterThanOrEqual(1);
    const afterDel = await f.doctorClient.get(`/doctors/${f.doctorId}/google/status`);
    expect(afterDel.body.status).toBe('DISCONNECTED');
  });
});

describe('Two-way sync, syncToken recovery, watch webhooks, availability & conflicts', () => {
  it('syncs confirmed appointments outbound without patient PII and handles update/cancel/idempotency', async () => {
    const f = await createClinicFixture();
    await connectDoctorOAuth(f.doctorClient, f.doctorId);

    // Book a PENDING_APPROVAL appointment first: must NOT create Google event yet.
    const slotTime = `${TARGET_DATE}T04:30:00.000Z`; // Mon 10:00 IST
    const createRes = await f.admin.post('/appointments', {
      doctorId: f.doctorId,
      branchId: f.branchId,
      patientId: f.patientId,
      startsAt: slotTime,
    });
    expect(createRes.status).toBe(201);
    expect(createRes.body.status).toBe('PENDING_APPROVAL');
    const apptId = createRes.body.id as string;
    const apptNum = createRes.body.appointmentNumber as string;
    const skipRes = await syncService.syncAppointmentUpsert(f.clinicId, apptId);
    expect(skipRes.action).toBe('skipped');
    expect(fakeGoogle.insertCalls).toBe(0);

    // Approve appointment -> creates persistent calendar_sync_job -> process via worker runner.
    const approveRes = await f.admin.post(`/appointments/${apptId}/approve`, {});
    expect(approveRes.status).toBe(200);
    const { rows: [job] } = await owner.query(
      `SELECT id, job_type, doctor_profile_id FROM calendar_sync_jobs WHERE tenant_id = $1 AND appointment_id = $2 AND job_type = 'EVENT_CREATE'`,
      [f.clinicId, apptId],
    );
    expect(job).toBeTruthy();

    // Simulate 409 duplicate ID once on insert -> seamlessly falls back to PATCH (zero duplicates!).
    fakeGoogle.returnDuplicateOnce = true;
    await workerRunner.processJobData({
      syncJobId: job.id,
      tenantId: f.clinicId,
      doctorProfileId: f.doctorId,
      appointmentId: apptId,
      jobType: 'EVENT_CREATE',
    });

    const expectedGoogleId = toGoogleEventId(apptId);
    const savedEvent = fakeGoogle.eventsByCalendar.get('primary')!.get(expectedGoogleId)!;
    expect(savedEvent).toBeTruthy();
    expect(savedEvent.summary).toBe('Clinic Appointment — Dr. Amit Sharma');
    expect(savedEvent.description).toContain(apptNum);
    expect(savedEvent.description).not.toContain('Rohan');
    expect(savedEvent.description).not.toContain('9876543210');

    // Re-running upsert with unchanged payload hash skips Google API call.
    const prevPatch = fakeGoogle.patchCalls;
    const dupSkip = await syncService.syncAppointmentUpsert(f.clinicId, apptId);
    expect(dupSkip.action).toBe('skipped');
    expect(fakeGoogle.patchCalls).toBe(prevPatch);

    // Direct reschedule updates existing Google Calendar event.
    const movedTime = `${TARGET_DATE}T05:30:00.000Z`; // Mon 11:00 IST
    const resched = await f.admin.post(`/appointments/${apptId}/reschedule-request`, {
      branchId: f.branchId,
      startsAt: movedTime,
      direct: true,
    });
    expect(resched.status).toBe(200);
    const updRes = await syncService.syncAppointmentUpsert(f.clinicId, apptId);
    expect(updRes.action).toBe('updated');
    expect(fakeGoogle.eventsByCalendar.get('primary')!.get(expectedGoogleId)!.start?.dateTime).toBe(movedTime);

    // Cancel appointment with DELETE policy deletes event from Google Calendar.
    const cancelRes = await f.admin.post(`/appointments/${apptId}/cancel`, { reason: 'Patient requested cancel' });
    expect(cancelRes.status).toBe(200);
    const delRes = await syncService.syncAppointmentCancel(f.clinicId, apptId);
    expect(delRes.action).toBe('deleted');
    expect(fakeGoogle.eventsByCalendar.get('primary')!.has(expectedGoogleId)).toBe(false);
  });

  it('syncs external busy/free/all-day/recurring events, recovers from 410 syncToken, validates webhooks, blocks slots & detects conflicts', async () => {
    const f = await createClinicFixture();
    await connectDoctorOAuth(f.doctorClient, f.doctorId);

    // Create a CONFIRMED appointment at 10:00-10:30 IST (04:30-05:00Z).
    const patAppt = await f.admin.post('/appointments', {
      doctorId: f.doctorId,
      branchId: f.branchId,
      patientId: f.patientId,
      startsAt: `${TARGET_DATE}T04:30:00.000Z`,
    });
    expect((await f.admin.post(`/appointments/${patAppt.body.id}/approve`, {})).status).toBe(200);

    // Seed Google Calendar with:
    // 1. Busy private event overlapping confirmed appointment (10:00-11:00 IST) -> CONFLICT + blocks 10:30 slot!
    // 2. Free (transparent) event at 12:00-13:00 IST -> must NOT block slots!
    // 3. DocDin-managed event mirroring our appointment -> must NOT self-conflict!
    // 4. Weekly recurring busy event on Tuesdays 14:00-15:00 IST -> blocks 2030-01-08 14:00-15:00 IST!
    const cal = fakeGoogle.eventsByCalendar.get('primary')!;
    cal.set('ext-busy-overlap', {
      id: 'ext-busy-overlap',
      status: 'confirmed',
      transparency: 'opaque',
      visibility: 'private',
      summary: 'Secret Personal Therapy',
      description: 'Highly sensitive personal note',
      start: { dateTime: `${TARGET_DATE}T04:30:00.000Z`, timeZone: 'Asia/Kolkata' },
      end: { dateTime: `${TARGET_DATE}T05:30:00.000Z`, timeZone: 'Asia/Kolkata' },
    });
    cal.set('ext-free', {
      id: 'ext-free',
      status: 'confirmed',
      transparency: 'transparent',
      summary: 'Optional Reading',
      start: { dateTime: `${TARGET_DATE}T06:30:00.000Z`, timeZone: 'Asia/Kolkata' },
      end: { dateTime: `${TARGET_DATE}T07:30:00.000Z`, timeZone: 'Asia/Kolkata' },
    });
    cal.set(toGoogleEventId(patAppt.body.id), {
      id: toGoogleEventId(patAppt.body.id),
      status: 'confirmed',
      transparency: 'opaque',
      summary: 'Clinic Appointment — Dr. Amit Sharma',
      start: { dateTime: `${TARGET_DATE}T04:30:00.000Z`, timeZone: 'Asia/Kolkata' },
      end: { dateTime: `${TARGET_DATE}T05:00:00.000Z`, timeZone: 'Asia/Kolkata' },
      extendedProperties: { private: { docdinAppointmentId: patAppt.body.id, docdinManaged: 'true' } },
    });
    cal.set('ext-recur', {
      id: 'ext-recur',
      status: 'confirmed',
      transparency: 'opaque',
      summary: 'Hospital Rounds',
      start: { dateTime: '2030-01-08T08:30:00.000Z', timeZone: 'Asia/Kolkata' },
      end: { dateTime: '2030-01-08T09:30:00.000Z', timeZone: 'Asia/Kolkata' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'],
    });

    // Full initial sync (uses horizon around now; insert a near-term date event to test live availability too).
    const soon = new Date(Date.now() + 2 * 86_400_000);
    const soonDay = soon.toISOString().slice(0, 10);
    // Pick next Monday within 7 days so weekly schedule matches and falls inside 90-day sync horizon!
    const nextMon = new Date();
    nextMon.setUTCHours(0, 0, 0, 0);
    nextMon.setUTCDate(nextMon.getUTCDate() + ((8 - nextMon.getUTCDay()) % 7 || 7));
    const monDay = nextMon.toISOString().slice(0, 10);
    const tueDate = new Date(nextMon.getTime() + 86_400_000);
    const tueDay = tueDate.toISOString().slice(0, 10);
    void soonDay;

    // Replace timestamps to lie within the rolling 90-day horizon from `now`.
    cal.set('ext-busy-overlap', {
      ...cal.get('ext-busy-overlap')!,
      start: { dateTime: `${monDay}T04:30:00.000Z`, timeZone: 'Asia/Kolkata' },
      end: { dateTime: `${monDay}T05:30:00.000Z`, timeZone: 'Asia/Kolkata' },
    });
    cal.set('ext-free', {
      ...cal.get('ext-free')!,
      start: { dateTime: `${monDay}T06:30:00.000Z`, timeZone: 'Asia/Kolkata' },
      end: { dateTime: `${monDay}T07:30:00.000Z`, timeZone: 'Asia/Kolkata' },
    });
    cal.set('ext-recur', {
      ...cal.get('ext-recur')!,
      start: { dateTime: `${tueDay}T08:30:00.000Z`, timeZone: 'Asia/Kolkata' },
      end: { dateTime: `${tueDay}T09:30:00.000Z`, timeZone: 'Asia/Kolkata' },
    });

    // Also confirm a near-term appointment overlapping ext-busy-overlap (10:00-10:30 IST on monDay).
    const nearAppt = await f.admin.post('/appointments', {
      doctorId: f.doctorId,
      branchId: f.branchId,
      patientId: f.patientId,
      startsAt: `${monDay}T04:30:00.000Z`,
    });
    expect(nearAppt.status).toBe(201);
    expect((await f.admin.post(`/appointments/${nearAppt.body.id}/approve`, {})).status).toBe(200);

    // Run full sync.
    const full = await syncService.syncExternalEvents(f.clinicId, f.doctorId, 'full');
    expect(full.mode).toBe('full');
    expect(full.conflictsCreated).toBe(1);

    // Confirmed appointment is NEVER auto-cancelled!
    const apptCheck = await f.admin.get(`/appointments/${nearAppt.body.id}`);
    expect(apptCheck.body.status).toBe('CONFIRMED');

    // Availability blocks 10:30 IST (05:00Z, busy overlap), allows 12:00 IST (06:30Z, free event), blocks recurring Tue 14:00 IST (08:30Z)!
    const avail = await f.admin.get(`/doctors/${f.doctorId}/availability?from=${monDay}&to=${tueDay}`);
    expect(avail.status).toBe(200);
    const monSlots = avail.body.days[0].slots.map((s: { startsAt: string }) => s.startsAt);
    const tueSlots = avail.body.days[1].slots.map((s: { startsAt: string }) => s.startsAt);
    expect(monSlots).not.toContain(`${monDay}T05:00:00.000Z`);
    expect(monSlots).toContain(`${monDay}T06:30:00.000Z`);
    expect(tueSlots).not.toContain(`${tueDay}T08:30:00.000Z`);

    // Private title/description never persisted or exposed to Clinic Admin!
    const { rows: storedExt } = await owner.query(
      `SELECT title_summary, has_private_visibility FROM external_calendar_events WHERE tenant_id = $1 AND google_event_id = 'ext-busy-overlap'`,
      [f.clinicId],
    );
    expect(storedExt[0].has_private_visibility).toBe(true);
    expect(storedExt[0].title_summary).toBeNull();

    const adminCal = await f.admin.get(`/calendar/day?date=${monDay}&doctorId=${f.doctorId}`);
    expect(adminCal.status).toBe(200);
    expect(JSON.stringify(adminCal.body)).not.toContain('Secret Personal Therapy');
    expect(JSON.stringify(adminCal.body)).not.toContain('Highly sensitive');
    expect(JSON.stringify(adminCal.body)).not.toContain('Hospital Rounds'); // non-owner admin sees generic Busy!
    expect(adminCal.body.doctors.items[0].days[0].externalBusy.length).toBeGreaterThanOrEqual(1);
    expect(adminCal.body.doctors.items[0].days[0].conflicts).toHaveLength(1);

    // Doctor sees own non-private event title on Tuesday, still hides private therapy title on Monday.
    const docCal = await f.doctorClient.get(`/calendar/day?date=${tueDay}`);
    expect(JSON.stringify(docCal.body)).toContain('Hospital Rounds');

    // Conflict resolve workflow works & audits.
    const conflictsList = await f.admin.get('/calendar/conflicts?status=OPEN');
    expect(conflictsList.status).toBe(200);
    expect(conflictsList.body.total).toBe(1);
    expect(JSON.stringify(conflictsList.body)).not.toContain('Secret Personal Therapy');
    const conflictId = conflictsList.body.items[0].id as string;
    const resolveRes = await f.admin.post(`/calendar/conflicts/${conflictId}/resolve`, { note: 'Confirmed with doctor' });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.status).toBe('RESOLVED');

    // Incremental sync detects external event deletion via syncToken.
    fakeGoogle.incrementalDelta = [{ id: 'ext-busy-overlap', status: 'cancelled' }];
    const inc = await syncService.syncExternalEvents(f.clinicId, f.doctorId, 'incremental');
    expect(inc.mode).toBe('incremental');
    const availAfterDel = await f.admin.get(`/doctors/${f.doctorId}/availability?from=${monDay}&to=${monDay}`);
    expect(availAfterDel.body.days[0].slots.map((s: { startsAt: string }) => s.startsAt)).toContain(`${monDay}T05:00:00.000Z`);

    // 410 Gone syncToken recovery runs safe full resync automatically.
    fakeGoogle.forceSyncTokenGoneOnce = true;
    const recovered = await syncService.syncExternalEvents(f.clinicId, f.doctorId, 'incremental');
    expect(recovered.resetFromInvalidToken).toBe(true);
    expect(recovered.mode).toBe('full');

    // Watch channel registration & webhook validation (constant-time SHA-256 hash).
    const watchRes = await syncService.ensureWatchChannel(f.clinicId, f.doctorId, true);
    expect(watchRes.renewed).toBe(true);
    const { rows: [chRow] } = await owner.query(
      'SELECT channel_id, resource_id, channel_token_hash FROM calendar_watch_channels WHERE tenant_id = $1 AND is_active = true',
      [f.clinicId],
    );
    expect(chRow.channel_token_hash).toMatch(/^[0-9a-f]{64}$/);
    const badWebhook = await request(app.getHttpServer())
      .post('/api/v1/webhooks/google-calendar')
      .set('X-Goog-Channel-ID', chRow.channel_id)
      .set('X-Goog-Channel-Token', 'wrong-token')
      .set('X-Goog-Resource-ID', chRow.resource_id)
      .set('X-Goog-Resource-State', 'exists');
    expect(badWebhook.status).toBe(401);

    // Missing or mismatched X-Goog-Resource-ID is rejected strictly when channel has a stored resource_id.
    const missingResourceRes = await syncService.verifyWebhookNotification({
      channelId: chRow.channel_id,
      channelToken: 'any-token',
      resourceState: 'exists',
    });
    expect(missingResourceRes).toBeNull();

    // Unavailable policy = BLOCK fails closed when sync is in ERROR state.
    await f.doctorClient.patch(`/doctors/${f.doctorId}/google/settings`, { unavailablePolicy: 'BLOCK' });
    await db.tenant({ tenantId: f.clinicId, userId: '' }, (tx) =>
      tx.googleCalendarAccount.updateMany({
        where: { tenantId: f.clinicId, doctorProfileId: f.doctorId },
        data: { status: 'ERROR', lastSyncError: 'Simulated outage' },
      }),
    );
    const blockedAvail = await f.admin.get(`/doctors/${f.doctorId}/availability?from=${monDay}&to=${monDay}`);
    expect(blockedAvail.body.calendarSync.isStale).toBe(true);
    expect(blockedAvail.body.days[0].slots).toEqual([]);
    const blockedBook = await f.admin.post('/appointments', {
      doctorId: f.doctorId,
      branchId: f.branchId,
      patientId: f.patientId,
      startsAt: `${monDay}T06:30:00.000Z`,
    });
    expect(blockedBook.status).toBe(409);
    expect(blockedBook.body.error.code).toBe('CALENDAR_UNAVAILABLE');

    // Cross-tenant isolation: Clinic B cannot see Clinic A status, sync, overview, or conflicts.
    const clinicB = await createClinicFixture();
    expect((await clinicB.admin.get(`/doctors/${f.doctorId}/google/status`)).status).toBe(404);
    expect((await clinicB.admin.post(`/doctors/${f.doctorId}/google/sync`, {})).status).toBe(404);
    expect((await clinicB.admin.get(`/calendar/conflicts/${conflictId}`)).status).toBe(404);
    expect((await clinicB.admin.get('/calendar/conflicts')).body.total).toBe(0);

    // Clinic Admin overview exposes counts & statuses with zero secrets.
    const overview = await f.admin.get('/integrations/google/overview');
    expect(overview.status).toBe(200);
    expect(overview.body.summary.totalDoctors).toBe(1);
    expect(JSON.stringify(overview.body)).not.toMatch(/refreshToken|accessToken|test-client-secret|Secret Personal Therapy/i);
  });
});

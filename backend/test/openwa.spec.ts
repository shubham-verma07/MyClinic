import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Env } from '../src/config/env.js';
import { CryptoService } from '../src/crypto/crypto.service.js';
import { DbService } from '../src/database/db.service.js';
import { AppointmentsService } from '../src/modules/appointments/appointments.service.js';
import { AutomationService } from '../src/modules/notifications/automation.service.js';
import { WhatsappClient } from '../src/modules/whatsapp/whatsapp.client.js';
import { WhatsappBookingService } from '../src/modules/whatsapp/whatsapp-booking.service.js';
import { runWhatsappWorkerTick } from '../src/modules/whatsapp/whatsapp.service.js';
import type { ClinicFixture, Harness as HarnessType } from './harness.js';

let h: HarnessType;
let clinic: ClinicFixture;
let other: ClinicFixture;
let mockOpenWa: Server;
let mockOpenWaUrl: string;

const OPENWA_API_KEY = 'owa-integration-key-1234567890abcdef';
const OPENWA_WEBHOOK_SECRET = 'owa-webhook-secret-1234567890abcdef';
const FAKE_QR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

interface MockSession {
  id: string;
  name: string;
  status: string;
  phone: string | null;
  pushName: string | null;
}

const sessions = new Map<string, MockSession>();
const webhooks = new Map<string, { id: string; sessionId: string; url: string; events: string[]; active: boolean; retryCount: number }[]>();
const sentTexts: { sessionId: string; chatId: string; text: string }[] = [];
let forceSendStatus = 201;
let lastWebhookSecretSeen: string | null = null;
let authFailures = 0;

const prevEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  'WHATSAPP_PROVIDER',
  'OPENWA_BASE_URL',
  'OPENWA_API_KEY',
  'OPENWA_WEBHOOK_BASE_URL',
  'OPENWA_WEBHOOK_PATH',
  'OPENWA_WEBHOOK_SECRET',
];

function signOpenWa(rawBody: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

async function waitForReply(minCount: number, timeoutMs = 5000): Promise<{ sessionId: string; chatId: string; text: string }> {
  const start = Date.now();
  while (sentTexts.length < minCount && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 40));
  }
  expect(sentTexts.length).toBeGreaterThanOrEqual(minCount);
  return sentTexts[minCount - 1];
}

beforeAll(async () => {
  mockOpenWa = createServer((req, res) => {
    const url = (req.url ?? '').split('?')[0];
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const body = bodyStr ? (JSON.parse(bodyStr) as Record<string, unknown>) : {};

      if (url === '/api/health/ready') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', details: { mainDatabase: { status: 'up' }, dataDatabase: { status: 'up' } } }));
        return;
      }

      if (req.headers['x-api-key'] !== OPENWA_API_KEY) {
        authFailures += 1;
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Invalid API key' }));
        return;
      }

      const sendJson = (code: number, payload: unknown) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };

      if (req.method === 'GET' && url === '/api/sessions') {
        return sendJson(200, [...sessions.values()]);
      }
      if (req.method === 'POST' && url === '/api/sessions') {
        const id = randomUUID();
        const s: MockSession = { id, name: String(body.name), status: 'created', phone: null, pushName: null };
        sessions.set(id, s);
        webhooks.set(id, []);
        return sendJson(201, s);
      }

      const sessionMatch = url.match(/^\/api\/sessions\/([^/]+)$/);
      if (sessionMatch && req.method === 'GET') {
        const s = sessions.get(decodeURIComponent(sessionMatch[1]));
        return s ? sendJson(200, s) : sendJson(404, { message: 'Session not found' });
      }

      const actionMatch = url.match(/^\/api\/sessions\/([^/]+)\/(start|stop|logout|qr)$/);
      if (actionMatch) {
        const s = sessions.get(decodeURIComponent(actionMatch[1]));
        if (!s) return sendJson(404, { message: 'Session not found' });
        const action = actionMatch[2];
        if (action === 'start' && req.method === 'POST') {
          s.status = 'qr_ready';
          return sendJson(200, s);
        }
        if (action === 'qr' && req.method === 'GET') {
          return sendJson(200, { qrCode: FAKE_QR, status: s.status });
        }
        if (action === 'stop' && req.method === 'POST') {
          s.status = 'disconnected';
          return sendJson(200, s);
        }
        if (action === 'logout' && req.method === 'POST') {
          s.status = 'disconnected';
          s.phone = null;
          return sendJson(200, s);
        }
      }

      const contactPhoneMatch = url.match(/^\/api\/sessions\/([^/]+)\/contacts\/([^/]+)\/phone$/);
      if (contactPhoneMatch && req.method === 'GET') {
        const contactId = decodeURIComponent(contactPhoneMatch[2]);
        if (contactId === '162375617527916@lid') {
          return sendJson(200, { contactId, phone: '919876544444' });
        }
        return sendJson(404, { message: 'Contact phone not found' });
      }

      const sendTextMatch = url.match(/^\/api\/sessions\/([^/]+)\/messages\/send-text$/);
      if (sendTextMatch && req.method === 'POST') {
        if (forceSendStatus !== 201) {
          return sendJson(forceSendStatus, { message: 'Temporary OpenWA gateway failure' });
        }
        const sessionId = decodeURIComponent(sendTextMatch[1]);
        const chatId = String(body.chatId ?? '');
        const text = String(body.text ?? '');
        sentTexts.push({ sessionId, chatId, text });
        return sendJson(201, { messageId: `owa.${randomUUID()}`, timestamp: Math.floor(Date.now() / 1000) });
      }

      const webhooksMatch = url.match(/^\/api\/sessions\/([^/]+)\/webhooks$/);
      if (webhooksMatch) {
        const sessionId = decodeURIComponent(webhooksMatch[1]);
        const list = webhooks.get(sessionId) ?? [];
        if (req.method === 'GET') return sendJson(200, list);
        if (req.method === 'POST') {
          lastWebhookSecretSeen = typeof body.secret === 'string' ? body.secret : null;
          const hook = {
            id: randomUUID(),
            sessionId,
            url: String(body.url),
            events: Array.isArray(body.events) ? (body.events as string[]) : [],
            active: true,
            retryCount: Number(body.retryCount ?? 3),
          };
          list.push(hook);
          webhooks.set(sessionId, list);
          return sendJson(201, hook);
        }
      }

      const webhookItemMatch = url.match(/^\/api\/sessions\/([^/]+)\/webhooks\/([^/]+)$/);
      if (webhookItemMatch && (req.method === 'PUT' || req.method === 'DELETE')) {
        const sessionId = decodeURIComponent(webhookItemMatch[1]);
        const hookId = decodeURIComponent(webhookItemMatch[2]);
        const list = webhooks.get(sessionId) ?? [];
        if (req.method === 'DELETE') {
          webhooks.set(sessionId, list.filter((w) => w.id !== hookId));
          res.writeHead(204);
          res.end();
          return;
        }
        const existing = list.find((w) => w.id === hookId);
        if (!existing) return sendJson(404, { message: 'Webhook not found' });
        if (typeof body.secret === 'string') lastWebhookSecretSeen = body.secret;
        return sendJson(200, existing);
      }

      sendJson(404, { message: `Unhandled mock route: ${req.method} ${url}` });
    });
  });

  await new Promise<void>((resolve) => mockOpenWa.listen(0, '127.0.0.1', () => resolve()));
  const addr = mockOpenWa.address() as { port: number };
  mockOpenWaUrl = `http://127.0.0.1:${addr.port}`;

  for (const k of ENV_KEYS) prevEnv[k] = process.env[k];
  process.env.WHATSAPP_PROVIDER = 'openwa';
  process.env.OPENWA_BASE_URL = mockOpenWaUrl;
  process.env.OPENWA_API_KEY = OPENWA_API_KEY;
  process.env.OPENWA_WEBHOOK_BASE_URL = 'http://backend:3000';
  process.env.OPENWA_WEBHOOK_PATH = '/api/v1/webhooks/openwa';
  process.env.OPENWA_WEBHOOK_SECRET = OPENWA_WEBHOOK_SECRET;

  const { Harness } = await import('./harness.js');
  h = await Harness.start();
  clinic = await h.clinic();
  other = await h.clinic();
});

afterAll(async () => {
  await h.stop();
  await new Promise<void>((resolve) => mockOpenWa.close(() => resolve()));
  for (const k of ENV_KEYS) {
    if (prevEnv[k] === undefined) delete process.env[k];
    else process.env[k] = prevEnv[k];
  }
});

describe('OpenWA provider integration', () => {
  let sessionId = '';

  async function postOpenWaEvent(payload: object, secret = OPENWA_WEBHOOK_SECRET) {
    const raw = JSON.stringify(payload);
    return h.client().call('post', '/webhooks/openwa', payload, {
      'X-OpenWA-Signature': signOpenWa(raw, secret),
    });
  }

  async function sendInboundText(fromDigits: string, text: string, id = `owa.in.${randomUUID()}`) {
    return postOpenWaEvent({
      event: 'message.received',
      timestamp: new Date().toISOString(),
      sessionId,
      deliveryId: `dlv_${randomUUID()}`,
      idempotencyKey: `msg_${sessionId}_${id}`,
      data: {
        id,
        from: `${fromDigits}@c.us`,
        to: '919999000000@c.us',
        chatId: `${fromDigits}@c.us`,
        body: text,
        type: 'text',
        fromMe: false,
        isGroup: false,
        timestamp: Math.floor(Date.now() / 1000),
      },
    });
  }

  it('initializes OpenWA session, returns QR, registers webhook, hides secrets, and keeps Meta inactive', async () => {
    const start = await clinic.admin.post('/integrations/whatsapp/session/start', { sessionName: 'docdin-openwa-test' });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    expect(start.body.provider).toBe('openwa');
    expect(start.body.status).toBe('QR_READY');
    expect(start.body.qrCode).toBe(FAKE_QR);
    expect(authFailures).toBe(0);
    expect(JSON.stringify(start.body)).not.toContain(OPENWA_API_KEY);
    expect(JSON.stringify(start.body)).not.toContain(OPENWA_WEBHOOK_SECRET);
    sessionId = start.body.sessionId as string;
    expect(lastWebhookSecretSeen).toBe(OPENWA_WEBHOOK_SECRET);

    const qr = await clinic.admin.get('/integrations/whatsapp/session/qr');
    expect(qr.status).toBe(200);
    expect(qr.body.qrCode).toBe(FAKE_QR);

    const registered = webhooks.get(sessionId) ?? [];
    expect(registered).toHaveLength(1);
    expect(registered[0].url).toBe('http://backend:3000/api/v1/webhooks/openwa');
    expect(registered[0].events).toContain('message.received');

    // Simulate phone QR pairing -> session.authenticated webhook marks CONNECTED.
    const live = sessions.get(sessionId)!;
    live.status = 'ready';
    live.phone = '919999000000';
    const authHook = await postOpenWaEvent({
      event: 'session.authenticated',
      timestamp: new Date().toISOString(),
      sessionId,
      deliveryId: `dlv_${randomUUID()}`,
      idempotencyKey: `auth_${sessionId}`,
      data: { sessionId, phone: '919999000000', pushName: 'DocDin Test' },
    });
    expect(authHook.status).toBe(200);
    expect(authHook.body.processedSessions).toBe(1);

    const status = await clinic.admin.get('/integrations/whatsapp/status');
    expect(status.status).toBe(200);
    expect(status.body.activeProvider).toBe('openwa');
    expect(status.body.openwa.status).toBe('CONNECTED');
    expect(status.body.openwa.gatewayHealthy).toBe(true);
    expect(status.body.openwa.lastWebhookAt).toBeTruthy();
    expect(status.body.meta.label).toContain('Coming later');
    expect(JSON.stringify(status.body)).not.toContain(OPENWA_API_KEY);
    expect(JSON.stringify(status.body)).not.toContain(OPENWA_WEBHOOK_SECRET);

    // Meta configuration & webhooks remain inactive under OpenWA mode.
    const metaCfg = await clinic.admin.put('/integrations/whatsapp/config', {
      wabaId: 'waba-x',
      phoneNumberId: 'phone-x',
      displayPhone: '9876543210',
    });
    expect(metaCfg.status).toBe(409);
    expect(metaCfg.body.error.code).toBe('META_PROVIDER_INACTIVE');

    const providers = await clinic.admin.get('/notification-providers');
    expect(providers.status).toBe(200);
    expect(providers.body.whatsappActiveProvider).toBe('openwa');

    // Tenant isolation: another clinic sees no session.
    const otherStatus = await other.admin.get('/integrations/whatsapp/status');
    expect(otherStatus.status).toBe(200);
    expect(otherStatus.body.account).toBeNull();
  });

  it('rejects invalid OpenWA webhook signatures, deduplicates events, updates monotonic acks, and honors STOP', async () => {
    const { body: patient } = await clinic.admin.post('/clinic/patients', {
      fullName: 'Synthetic OptOut',
      phone: '9876512345',
    });
    const notice = await clinic.admin.post('/clinic/privacy/notices', {
      language: 'en',
      body: 'Synthetic notice for testing WhatsApp opt-out consent handling and message preferences.',
    });
    await clinic.admin.post(`/clinic/patients/${patient.id}/consents`, {
      purpose: 'APPOINTMENT_MESSAGES',
      action: 'GRANTED',
      method: 'IN_PERSON',
      givenBy: 'PATIENT',
      noticeId: notice.body.id,
    });

    const dupMsgId = `owa.dup.${randomUUID()}`;
    const payload = {
      event: 'message.received',
      timestamp: new Date().toISOString(),
      sessionId,
      deliveryId: `dlv_${randomUUID()}`,
      idempotencyKey: `msg_${dupMsgId}`,
      data: { id: dupMsgId, from: '919876512345@c.us', body: 'STOP', type: 'text', fromMe: false, isGroup: false },
    };

    const badSig = await postOpenWaEvent(payload, 'wrong-webhook-secret-value');
    expect(badSig.status).toBe(401);
    expect(badSig.body.error.code).toBe('INVALID_SIGNATURE');

    const first = await postOpenWaEvent(payload);
    expect(first.status).toBe(200);
    expect(first.body.processedMessages).toBe(1);

    const dup = await postOpenWaEvent(payload);
    expect(dup.status).toBe(200);
    expect(dup.body.processedMessages).toBe(0);

    const after = await clinic.admin.get(`/clinic/patients/${patient.id}`);
    expect(after.body.consents.find((c: { purpose: string }) => c.purpose === 'APPOINTMENT_MESSAGES').action).toBe('WITHDRAWN');

    // Outbound message ack advances monotonically (READ cannot regress to SENT).
    const outId = `owa.out.${randomUUID()}`;
    const { rows: [acct] } = await h.owner.query('SELECT id FROM whatsapp_accounts WHERE tenant_id = $1', [clinic.id]);
    await h.owner.query(
      `INSERT INTO whatsapp_messages (id, tenant_id, account_id, provider_message_id, direction, message_type, status)
       VALUES ($1, $2, $3, $4, 'OUTBOUND', 'TEXT', 'QUEUED')`,
      [randomUUID(), clinic.id, acct.id, outId],
    );
    await postOpenWaEvent({ event: 'message.ack', sessionId, data: { id: outId, messageId: outId, status: 'delivered', ack: 2 } });
    await postOpenWaEvent({ event: 'message.ack', sessionId, data: { id: outId, messageId: outId, status: 'read', ack: 3 } });
    await postOpenWaEvent({ event: 'message.ack', sessionId, data: { id: outId, messageId: outId, status: 'sent', ack: 1 } });
    const { rows: [row] } = await h.owner.query('SELECT status FROM whatsapp_messages WHERE provider_message_id = $1', [outId]);
    expect(row.status).toBe('READ');
  });

  it('completes full synthetic WhatsApp booking -> doctor alert -> approval -> OpenWA notification -> retry & disconnect', async () => {
    const branchRes = await clinic.admin.post('/clinic/branches', { name: 'Synthetic Main' });
    expect(branchRes.status).toBe(201);
    const branchId = branchRes.body.id as string;

    const docRes = await clinic.admin.post('/doctors', {
      email: `owadoc-${randomUUID().slice(0, 6)}@example.com`,
      displayName: 'Dr. Synthetic Rao',
      specialization: 'General Medicine',
      consultationMinutes: 30,
      bufferMinutes: 0,
      branchIds: [branchId],
    });
    expect(docRes.status).toBe(201);
    const doctorId = docRes.body.doctor.id as string;
    await h.owner.query("UPDATE memberships SET status = 'ACTIVE', joined_at = now() WHERE id = $1", [docRes.body.doctor.membershipId]);

    const schedRes = await clinic.admin.put(`/doctors/${doctorId}/schedule`, {
      effectiveFrom: new Date().toISOString().slice(0, 10),
      consultationMinutes: 30,
      bufferMinutes: 0,
      slotIntervalMinutes: 30,
      sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, branchId, start: '09:00', end: '17:00' })),
    });
    expect(schedRes.status).toBe(200);
    await clinic.admin.patch('/scheduling-settings', { requireApprovalForExternal: true });

    const patientDigits = '919876544444';
    let replies = sentTexts.length;

    // First message uses a WhatsApp privacy @lid sender ID (matching real Baileys traffic).
    await postOpenWaEvent({
      event: 'message.received',
      timestamp: new Date().toISOString(),
      sessionId,
      deliveryId: `dlv_${randomUUID()}`,
      idempotencyKey: `msg_${sessionId}_lid_hi`,
      data: {
        id: `owa.lid.${randomUUID()}`,
        from: '162375617527916@lid',
        to: '919999000000@c.us',
        chatId: '162375617527916@lid',
        body: 'Hi',
        type: 'text',
        fromMe: false,
        isGroup: false,
        timestamp: Math.floor(Date.now() / 1000),
      },
    });
    expect((await waitForReply(++replies)).text).toContain('हिंदी');

    await sendInboundText(patientDigits, '1'); // select English
    expect((await waitForReply(++replies)).text).toContain('Book Appointment');

    await sendInboundText(patientDigits, '1');
    expect((await waitForReply(++replies)).text).toContain('Dr. Synthetic Rao');

    await sendInboundText(patientDigits, '1');
    expect((await waitForReply(++replies)).text).toContain('Available dates');

    await sendInboundText(patientDigits, '1');
    expect((await waitForReply(++replies)).text).toContain('Available times');

    await sendInboundText(patientDigits, '1');
    expect((await waitForReply(++replies)).text.toLowerCase()).toContain('full name');

    await sendInboundText(patientDigits, 'Synthetic Patient');
    expect((await waitForReply(++replies)).text).toContain('CONFIRM');

    await sendInboundText(patientDigits, 'CONFIRM');
    const finalReply = await waitForReply(++replies);
    expect(finalReply.text).toContain('pending doctor approval');

    const { rows: [appt] } = await h.owner.query(
      `SELECT id, appointment_number, status, doctor_profile_id, branch_id, patient_id, starts_at
       FROM appointments WHERE tenant_id = $1 AND source = 'WHATSAPP' ORDER BY created_at DESC LIMIT 1`,
      [clinic.id],
    );
    expect(appt.status).toBe('PENDING_APPROVAL');
    expect(appt.doctor_profile_id).toBe(doctorId);
    expect(appt.branch_id).toBe(branchId);

    // Encrypted patient verification (no plaintext phone).
    const { rows: [pat] } = await h.owner.query('SELECT phone_encrypted, phone_index FROM patients WHERE id = $1', [appt.patient_id]);
    expect(Buffer.from(pat.phone_encrypted).toString('latin1')).not.toContain('9876544444');
    expect(pat.phone_index).toMatch(/^[0-9a-f]{64}$/);

    // Duplicate booking blocked.
    await expect(
      h.app.get(AppointmentsService).createExternalBooking(clinic.id, {
        branchId,
        doctorId,
        patientId: appt.patient_id,
        startsAt: new Date(appt.starts_at),
        source: 'WHATSAPP',
        idempotencyKey: `dup-${randomUUID()}`,
      }),
    ).rejects.toMatchObject({ code: 'SLOT_TAKEN' });

    // Cross-tenant isolation.
    expect((await other.admin.get(`/clinic/patients/${appt.patient_id}`)).status).toBe(404);
    expect((await other.admin.get(`/appointments/${appt.id}`)).status).toBe(404);

    // Notification sweep -> doctor/admin alert -> approve -> OpenWA delivery queued (no Meta template gate!).
    const automation = h.app.get(AutomationService);
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });
    const inbox = await clinic.admin.get('/notifications');
    expect(inbox.body.items.some((n: { eventType: string }) => n.eventType === 'appointment.pending_approval')).toBe(true);

    const approve = await clinic.admin.post(`/appointments/${appt.id}/approve`, {});
    expect(approve.status).toBe(200);
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });
    const deliveries = await clinic.admin.get(`/notification-deliveries?appointmentId=${appt.id}`);
    expect(deliveries.body.items.some((d: { channel: string; eventType: string }) =>
      d.channel === 'WHATSAPP' && d.eventType === 'appointment.confirmed',
    )).toBe(true);

    // Worker retry test: simulate transient 503 from OpenWA gateway.
    const db = h.app.get(DbService);
    const crypto = h.app.get(CryptoService);
    const config = h.app.get<ConfigService<Env, true>>(ConfigService);
    const jobId = randomUUID();
    await h.owner.query(
      `INSERT INTO notification_jobs (id, tenant_id, channel, template, event_type, dedupe_key, payload, status, attempts, max_attempts, run_at)
       VALUES ($1, $2, 'WHATSAPP', 'appointment_reminder', 'appointment_reminder', $3, $4::jsonb, 'PENDING', 0, 3, now() - interval '1 minute')`,
      [jobId, clinic.id, `retry-${jobId}`, JSON.stringify({ patientId: appt.patient_id, appointmentId: appt.id, name: 'Dr. Synthetic Rao' })],
    );
    forceSendStatus = 503;
    try {
      const tickFail = await runWhatsappWorkerTick(db, crypto, h.app.get(WhatsappClient), new Date(), config);
      expect(tickFail.failed).toBeGreaterThanOrEqual(1);
      const { rows: [jobAfterFail] } = await h.owner.query('SELECT status, attempts FROM notification_jobs WHERE id = $1', [jobId]);
      expect(jobAfterFail.status).toBe('FAILED');
      expect(jobAfterFail.attempts).toBe(1);
    } finally {
      forceSendStatus = 201;
    }

    // Disconnect / logout lifecycle.
    const disc = await clinic.admin.post('/integrations/whatsapp/session/disconnect', { logout: true });
    expect(disc.status).toBe(200);
    const afterDisc = await clinic.admin.get('/integrations/whatsapp/status');
    expect(afterDisc.body.openwa.status).toBe('DISCONNECTED');
  });

  it('books and handles START without violating consent CHECK when clinic has no published privacy notice', async () => {
    const freshClinic = await h.clinic();
    const { rows: noticeCount } = await h.owner.query(
      'SELECT count(*)::int AS cnt FROM privacy_notices WHERE tenant_id = $1',
      [freshClinic.id],
    );
    expect(noticeCount[0].cnt).toBe(0);

    const branchRes = await freshClinic.admin.post('/clinic/branches', { name: 'Notice-Free Branch' });
    expect(branchRes.status).toBe(201);
    const branchId = branchRes.body.id as string;

    const docRes = await freshClinic.admin.post('/doctors', {
      email: `nonotice-${randomUUID().slice(0, 6)}@example.com`,
      displayName: 'Dr. Fresh Clinic',
      specialization: 'General Medicine',
      consultationMinutes: 30,
      bufferMinutes: 0,
      branchIds: [branchId],
    });
    expect(docRes.status).toBe(201);
    const doctorId = docRes.body.doctor.id as string;
    await h.owner.query("UPDATE memberships SET status = 'ACTIVE', joined_at = now() WHERE id = $1", [docRes.body.doctor.membershipId]);

    const schedRes = await freshClinic.admin.put(`/doctors/${doctorId}/schedule`, {
      effectiveFrom: new Date().toISOString().slice(0, 10),
      consultationMinutes: 30,
      bufferMinutes: 0,
      slotIntervalMinutes: 30,
      sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, branchId, start: '09:00', end: '17:00' })),
    });
    expect(schedRes.status).toBe(200);
    await freshClinic.admin.patch('/scheduling-settings', { requireApprovalForExternal: true });

    const booking = h.app.get(WhatsappBookingService);
    const cipher = await h.app.get(CryptoService).forTenant({ tenantId: freshClinic.id, userId: '' });
    const phone = '919876599999';
    const phoneIndex = cipher.lookup('patients.phone_encrypted', phone);

    const send = (text: string) => booking.handleInboundMessage({
      tenantId: freshClinic.id,
      accountId: null,
      fromPhone: phone,
      phoneIndex,
      text,
    });

    await send('Hi');
    await send('1'); // language -> English
    await send('1'); // book -> auto-selects branch -> lists doctors
    await send('1'); // doctor
    await send('1'); // date
    await send('1'); // slot
    await send('Fresh Patient'); // name -> confirm prompt
    const confirmReply = await send('CONFIRM');

    expect(confirmReply).toBeTruthy();
    expect(confirmReply!.appointmentId).toBeTruthy();
    expect(confirmReply!.reply).toContain('pending doctor approval');
    expect(confirmReply!.reply).toContain('Automated WhatsApp reminders are paused');

    const { rows: [consentCnt] } = await h.owner.query(
      'SELECT count(*)::int AS cnt FROM consent_records WHERE tenant_id = $1 AND patient_id = $2',
      [freshClinic.id, confirmReply!.patientId],
    );
    expect(consentCnt.cnt).toBe(0);

    const startReply = await send('START');
    expect(startReply).toBeTruthy();
    expect(startReply!.reply).toContain('privacy notice');
  });
});

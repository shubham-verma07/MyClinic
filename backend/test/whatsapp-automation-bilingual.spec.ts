import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CryptoService } from '../src/crypto/crypto.service.js';
import { DbService } from '../src/database/db.service.js';
import { AutomationService } from '../src/modules/notifications/automation.service.js';
import { WhatsappBookingService } from '../src/modules/whatsapp/whatsapp-booking.service.js';
import type { ClinicFixture, Client, Harness as HarnessType } from './harness.js';

let uniqEmail: (prefix: string) => string;

let h: HarnessType;
let db: DbService;
let automation: AutomationService;
let booking: WhatsappBookingService;
let mockOpenWa: Server;
let mockOpenWaUrl: string;
let clinic: ClinicFixture;
let otherClinic: ClinicFixture;
let branchAId: string;
let branchBId: string;
let doctor1Id: string;
let doctor2Id: string;
let doctor1Client: Client;
let sessionId: string;

const API_KEY = 'owa-bilingual-test-key-1234567890';
const WEBHOOK_SECRET = 'owa-bilingual-wh-secret-1234567890';

interface SentRecord {
  kind: 'text' | 'poll';
  messageId: string;
  chatId: string;
  text?: string;
  name?: string;
  options?: string[];
}

const sent: SentRecord[] = [];
let sendPollCalls = 0;
let forceSendFailCount = 0;

const prevEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  'WHATSAPP_PROVIDER',
  'OPENWA_BASE_URL',
  'OPENWA_API_KEY',
  'OPENWA_WEBHOOK_BASE_URL',
  'OPENWA_WEBHOOK_PATH',
  'OPENWA_WEBHOOK_SECRET',
];

function sign(raw: string): string {
  return `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex')}`;
}

async function waitForSent(minCount: number, timeoutMs = 6000): Promise<SentRecord> {
  const start = Date.now();
  while (sent.length < minCount && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 30));
  }
  expect(sent.length).toBeGreaterThanOrEqual(minCount);
  return sent[minCount - 1];
}

async function sendWebhook(payload: Record<string, unknown>) {
  const raw = JSON.stringify(payload);
  return h.client().call('post', '/webhooks/openwa', payload, {
    'X-OpenWA-Signature': sign(raw),
  });
}

beforeAll(async () => {
  sessionId = randomUUID();
  mockOpenWa = createServer((req, res) => {
    const url = (req.url ?? '').split('?')[0];
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const body = bodyStr ? (JSON.parse(bodyStr) as Record<string, unknown>) : {};
      const sendJson = (code: number, payload: unknown) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };

      if (url === '/api/health/ready') return sendJson(200, { status: 'ok' });
      if (req.headers['x-api-key'] !== API_KEY) return sendJson(401, { message: 'Unauthorized' });

      if (req.method === 'GET' && url === '/api/sessions') {
        return sendJson(200, [{ id: sessionId, name: 'sunrise-clinic', status: 'ready', phone: '919999900001' }]);
      }
      if (req.method === 'GET' && url === `/api/sessions/${sessionId}`) {
        return sendJson(200, { id: sessionId, name: 'sunrise-clinic', status: 'ready', phone: '919999900001' });
      }
      if (req.method === 'GET' && url === `/api/sessions/${sessionId}/webhooks`) {
        return sendJson(200, []);
      }
      if (req.method === 'POST' && url === `/api/sessions/${sessionId}/webhooks`) {
        return sendJson(201, { id: 'wh-1', sessionId, ...(body as object), active: true });
      }
      if (req.method === 'PUT' && url.startsWith(`/api/sessions/${sessionId}/webhooks/`)) {
        return sendJson(200, { id: 'wh-1', sessionId, ...(body as object), active: true });
      }
      if (req.method === 'POST' && url === `/api/sessions/${sessionId}/messages/send-text`) {
        if (forceSendFailCount > 0) {
          forceSendFailCount -= 1;
          return sendJson(502, { message: 'Temporary upstream gateway error' });
        }
        const messageId = `msg-${sent.length + 1}-${randomUUID().slice(0, 8)}`;
        sent.push({ kind: 'text', messageId, chatId: String(body.chatId), text: String(body.text) });
        return sendJson(201, { messageId, timestamp: Math.floor(Date.now() / 1000) });
      }
      if (req.method === 'POST' && url === `/api/sessions/${sessionId}/messages/send-poll`) {
        sendPollCalls += 1;
        const messageId = `poll-${sent.length + 1}-${randomUUID().slice(0, 8)}`;
        sent.push({
          kind: 'poll',
          messageId,
          chatId: String(body.chatId),
          name: String(body.name),
          options: Array.isArray(body.options) ? body.options.map(String) : [],
        });
        return sendJson(201, { messageId, timestamp: Math.floor(Date.now() / 1000) });
      }
      if (req.method === 'GET' && /\/contacts\/[^/]+\/phone$/.test(url)) {
        return sendJson(200, { contactId: 'test@lid', phone: '919888877777' });
      }
      return sendJson(404, { message: 'Not found' });
    });
  });

  await new Promise<void>((resolve) => mockOpenWa.listen(0, '127.0.0.1', resolve));
  const addr = mockOpenWa.address() as { port: number };
  mockOpenWaUrl = `http://127.0.0.1:${addr.port}`;

  for (const k of ENV_KEYS) prevEnv[k] = process.env[k];
  process.env.WHATSAPP_PROVIDER = 'openwa';
  process.env.OPENWA_BASE_URL = mockOpenWaUrl;
  process.env.OPENWA_API_KEY = API_KEY;
  process.env.OPENWA_WEBHOOK_BASE_URL = 'http://127.0.0.1:3000';
  process.env.OPENWA_WEBHOOK_PATH = '/api/v1/webhooks/openwa';
  process.env.OPENWA_WEBHOOK_SECRET = WEBHOOK_SECRET;

  const { Harness, uniqEmail: mkEmail } = await import('./harness.js');
  uniqEmail = mkEmail;
  h = await Harness.start();
  db = h.app.get(DbService);
  automation = h.app.get(AutomationService);
  booking = h.app.get(WhatsappBookingService);
  clinic = await h.clinic();
  otherClinic = await h.clinic();

  await clinic.admin.patch('/clinic/profile', { name: 'Sunrise Family Clinic', phone: '+919999900010' });

  const bA = await clinic.admin.post('/clinic/branches', { name: 'Kalyanpur', city: 'Kanpur', phone: '+919999900011' });
  const bB = await clinic.admin.post('/clinic/branches', { name: 'Rawatpur', city: 'Kanpur' });
  expect(bA.status).toBe(201);
  expect(bB.status).toBe(201);
  branchAId = bA.body.id;
  branchBId = bB.body.id;

  const doc1 = await clinic.admin.post('/doctors', {
    email: uniqEmail('dr-priya'),
    displayName: 'Dr. Priya Nair',
    specialization: 'Family Medicine',
    branchIds: [branchAId, branchBId],
  });
  expect(doc1.status).toBe(201);
  doctor1Id = doc1.body.doctor.id;
  doctor1Client = await h.accept(doc1.body.invitation, clinic.id);

  // Second doctor WITH schedule (eligible for doctor reassignment & booking)
  const doc2 = await clinic.admin.post('/doctors', {
    email: uniqEmail('dr-arjun'),
    displayName: 'Dr. Arjun Rao',
    specialization: 'Pediatrics',
    branchIds: [branchAId, branchBId],
  });
  expect(doc2.status).toBe(201);
  doctor2Id = doc2.body.doctor.id;
  await h.accept(doc2.body.invitation, clinic.id);

  // Third doctor WITHOUT schedule (must NOT appear in booking list!)
  const docNoSched = await clinic.admin.post('/doctors', {
    email: uniqEmail('dr-unavail'),
    displayName: 'Dr. No Schedule',
    branchIds: [branchAId],
  });
  expect(docNoSched.status).toBe(201);
  await h.accept(docNoSched.body.invitation, clinic.id);

  const sched1 = await clinic.admin.put(`/doctors/${doctor1Id}/schedule`, {
    effectiveFrom: new Date().toISOString().slice(0, 10),
    consultationMinutes: 30,
    bufferMinutes: 0,
    slotIntervalMinutes: 30,
    sessions: [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) => [
      { weekday, branchId: branchAId, start: '09:00', end: '15:00' }, // 12 slots -> tests pagination!
      { weekday, branchId: branchBId, start: '16:00', end: '20:00' },
    ]),
  });
  expect(sched1.status, JSON.stringify(sched1.body)).toBe(200);

  const sched2 = await clinic.admin.put(`/doctors/${doctor2Id}/schedule`, {
    effectiveFrom: new Date().toISOString().slice(0, 10),
    consultationMinutes: 30,
    bufferMinutes: 0,
    slotIntervalMinutes: 30,
    sessions: [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) => [
      { weekday, branchId: branchAId, start: '09:00', end: '15:00' },
      { weekday, branchId: branchBId, start: '16:00', end: '20:00' },
    ]),
  });
  expect(sched2.status, JSON.stringify(sched2.body)).toBe(200);

  await clinic.admin.patch('/scheduling-settings', {
    requireApprovalForExternal: true,
    requireApprovalForStaff: true,
    reschedulePolicy: 'DIRECT',
    patientCancelCutoffMinutes: 30,
    requireCancelReason: false,
  });

  const notice = await clinic.admin.post('/clinic/privacy/notices', {
    language: 'en',
    body: 'We use your WhatsApp number strictly for appointment confirmations and reminders.',
  });
  expect(notice.status).toBe(201);

  const startRes = await clinic.admin.post('/integrations/whatsapp/session/start', { sessionName: 'sunrise-clinic' });
  expect(startRes.status, JSON.stringify(startRes.body)).toBe(200);
});

afterAll(async () => {
  if (h) await h.stop();
  mockOpenWa.close();
  for (const k of ENV_KEYS) {
    if (prevEnv[k] === undefined) delete process.env[k];
    else process.env[k] = prevEnv[k];
  }
});

describe('WhatsApp interactive booking (zero polls), lifecycle changes, and notifications', () => {
  it('completes full Hindi booking using numbered interactive fallback (zero polls), pagination, approval, reminders, and legacy poll migration', async () => {
    const patientPhone = '919888877777';
    let count = sent.length;

    // Step 1: Patient sends Hi (@lid sender resolved via OpenWA) -> language prompt (NEVER a poll!)
    const hiRes = await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-1', from: '123456789@lid', chatId: '123456789@lid', type: 'text', body: 'Hi', fromMe: false },
    });
    expect(hiRes.status).toBe(200);
    const langMsg = await waitForSent(++count);
    expect(langMsg.kind).toBe('text');
    expect(langMsg.text).toContain('Welcome to Sunrise Family Clinic!');
    expect(langMsg.text).toContain('Which language would you prefer?');
    expect(langMsg.text).toContain('1. English');
    expect(langMsg.text).toContain('2. हिंदी');
    expect(langMsg.text!.toLowerCase()).not.toContain('view votes');

    // Duplicate webhook event is ignored idempotently
    const dupCount = sent.length;
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-1', from: '123456789@lid', chatId: '123456789@lid', type: 'text', body: 'Hi', fromMe: false },
    });
    await new Promise((r) => setTimeout(r, 80));
    expect(sent.length).toBe(dupCount);

    // Step 2: Select हिंदी -> Hindi main menu (exact options)
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-2', from: `${patientPhone}@c.us`, type: 'text', body: '2', fromMe: false },
    });
    const menuMsg = await waitForSent(++count);
    expect(menuMsg.kind).toBe('text');
    expect(menuMsg.text).toContain('नमस्ते! Sunrise Family Clinic में आपका स्वागत है।');
    expect(menuMsg.text).toContain('अपॉइंटमेंट बुक करें');
    expect(menuMsg.text).toContain('मेरी अपॉइंटमेंट');
    expect(menuMsg.text).toContain('समय बदलें');
    expect(menuMsg.text).toContain('अपॉइंटमेंट रद्द करें');
    expect(menuMsg.text).toContain('रिसेप्शन से बात करें');
    expect(menuMsg.text).toContain('भाषा बदलें');

    // Step 3: Book Appointment -> Branch list (active branches only)
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-3', from: `${patientPhone}@c.us`, type: 'text', body: '1', fromMe: false },
    });
    const branchMsg = await waitForSent(++count);
    expect(branchMsg.kind).toBe('text');
    expect(branchMsg.text).toContain('Kalyanpur');
    expect(branchMsg.text).toContain('Rawatpur');

    // Invalid selection is handled gracefully without leaving state
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-bad', from: `${patientPhone}@c.us`, type: 'text', body: '99', fromMe: false },
    });
    const badMsg = await waitForSent(++count);
    expect(badMsg.kind).toBe('text');
    expect(badMsg.text).toContain('Kalyanpur');

    // Step 4: Select Kalyanpur -> Doctor list (MUST exclude Dr. No Schedule!)
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-4', from: `${patientPhone}@c.us`, type: 'text', body: '1', fromMe: false },
    });
    const doctorMsg = await waitForSent(++count);
    expect(doctorMsg.kind).toBe('text');
    expect(doctorMsg.text).toContain('Dr. Arjun Rao');
    expect(doctorMsg.text).toContain('Dr. Priya Nair');
    expect(doctorMsg.text).toContain('Family Medicine');
    expect(doctorMsg.text).not.toContain('Dr. No Schedule');

    // Step 5: Pick Dr. Priya Nair (#2 alphabetically after Dr. Arjun Rao) -> Dates
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-5', from: `${patientPhone}@c.us`, type: 'text', body: '2', fromMe: false },
    });
    const dateMsg = await waitForSent(++count);
    expect(dateMsg.kind).toBe('text');
    expect(dateMsg.text).toContain('पृष्ठ 1/');

    // Step 6: Pick 6th open date (>24h away so H2 & H24 reminders schedule!) -> Slot page 1 (12 slots -> paginated!)
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-6', from: `${patientPhone}@c.us`, type: 'text', body: '6', fromMe: false },
    });
    const slotPage1 = await waitForSent(++count);
    expect(slotPage1.kind).toBe('text');
    expect(slotPage1.text).toContain('पृष्ठ 1/2');
    expect(slotPage1.text).toContain('और विकल्प देखें');

    // Navigate to next page of slots!
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-next', from: `${patientPhone}@c.us`, type: 'text', body: 'next', fromMe: false },
    });
    const slotPage2 = await waitForSent(++count);
    expect(slotPage2.kind).toBe('text');
    expect(slotPage2.text).toContain('पृष्ठ 2/2');
    expect(slotPage2.text).toContain('पिछले विकल्प');

    // Pick first slot on page 2 -> asks for patient name
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-7', from: `${patientPhone}@c.us`, type: 'text', body: '1', fromMe: false },
    });
    const namePrompt = await waitForSent(++count);
    expect(namePrompt.kind).toBe('text');
    expect(namePrompt.text).toContain('नाम');

    // Enter name -> Confirmation summary (exact fields + Confirm/Change time/Cancel)
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-name', from: `${patientPhone}@c.us`, type: 'text', body: 'सुनीता वर्मा', fromMe: false },
    });
    const confirmMsg = await waitForSent(++count);
    expect(confirmMsg.kind).toBe('text');
    expect(confirmMsg.text).toContain('Sunrise Family Clinic');
    expect(confirmMsg.text).toContain('Kalyanpur');
    expect(confirmMsg.text).toContain('Dr. Priya Nair');
    expect(confirmMsg.text).toContain('कन्फर्म करें');
    expect(confirmMsg.text).toContain('समय बदलें');
    expect(confirmMsg.text).toContain('रद्द करें');

    // Test "Change time" (2) goes directly back to slots!
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-chg', from: `${patientPhone}@c.us`, type: 'text', body: '2', fromMe: false },
    });
    const reslotMsg = await waitForSent(++count);
    expect(reslotMsg.text).toContain('पृष्ठ 1/2');

    // Pick slot 1 -> skips name (already entered in session!) -> back to Confirm
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-reslot', from: `${patientPhone}@c.us`, type: 'text', body: '1', fromMe: false },
    });
    const confirmMsg2 = await waitForSent(++count);
    expect(confirmMsg2.text).toContain('कन्फर्म करें');

    // Double-tap confirm with two different inbound IDs -> only ONE appointment created!
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-yes-1', from: `${patientPhone}@c.us`, type: 'text', body: '1', fromMe: false },
    });
    const bookedReply = await waitForSent(++count);
    expect(bookedReply.text).toContain('स्वीकृति');

    const { rows: appts } = await h.owner.query(
      `SELECT id, appointment_number, status, patient_id, starts_at FROM appointments WHERE tenant_id = $1 AND source = 'WHATSAPP' ORDER BY created_at DESC`,
      [clinic.id],
    );
    expect(appts).toHaveLength(1);
    const appt = appts[0];
    expect(appt.status).toBe('PENDING_APPROVAL');

    // Admin approves -> Hindi confirmation notification with exact template + H2 reminder scheduled
    expect((await clinic.admin.post(`/appointments/${appt.id}/approve`, {})).status).toBe(200);
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });
    const approvedWa = await waitForSent(++count);
    expect(approvedWa.text).toContain('आपकी अपॉइंटमेंट कन्फर्म हो गई है!');
    expect(approvedWa.text).toContain('Sunrise Family Clinic');
    expect(approvedWa.text).toContain('Kalyanpur');

    // Verify GET /appointments/:id shows createdByName, lastModifiedByName, and notificationDeliveries (zero raw phone leaks!)
    const detail = await clinic.admin.get(`/appointments/${appt.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.createdByName).toBe('WhatsApp Bot');
    expect(detail.body.lastModifiedByName).toBeTruthy();
    expect(Array.isArray(detail.body.notificationDeliveries)).toBe(true);
    expect(detail.body.notificationDeliveries.some((d: { eventType: string; status: string }) => d.eventType === 'appointment.confirmed' && d.status === 'ACCEPTED')).toBe(true);
    expect(JSON.stringify(detail.body.notificationDeliveries)).not.toContain(patientPhone);

    // Verify H2 reminder fires on controllable clock advance
    const expectedH2 = new Date(new Date(appt.starts_at).getTime() - 120 * 60_000);
    await automation.runSweepTick(new Date(expectedH2.getTime() + 1000), { tenantId: clinic.id });
    expect(sent.slice(count).some((m) => m.text?.includes('2 घंटे बाकी'))).toBe(true);
    count = sent.length;

    // Legacy poll.vote from an old poll message MUST reply with fresh text menu (NEVER another poll!)
    await sendWebhook({
      event: 'poll.vote',
      sessionId,
      data: { pollMessageId: 'old-poll-xyz', voterId: `${patientPhone}@c.us`, selectedOptions: ['हिंदी'], timestampMs: Date.now() },
    });
    const migratedMsg = await waitForSent(++count);
    expect(migratedMsg.kind).toBe('text');
    expect(migratedMsg.text).toContain('पुराना विकल्प');
    expect(migratedMsg.text).toContain('अपॉइंटमेंट बुक करें');

    // ZERO polls sent across entire conversation!
    expect(sendPollCalls).toBe(0);
  });

  it('handles English flow, branch/doctor/date/time change notifications, cancel reason policy, reception handover, retries, and security isolation', async () => {
    const cipher = await h.app.get(CryptoService).forTenant({ tenantId: clinic.id, userId: '' });
    const patAPhone = '+919777766666';
    const patAIndex = cipher.lookup('patients.phone_encrypted', patAPhone);
    const patBPhone = '+919666655555';
    const patBIndex = cipher.lookup('patients.phone_encrypted', patBPhone);

    const patARes = await clinic.admin.post('/clinic/patients', { fullName: 'Rohan Kulkarni', phone: patAPhone });
    expect(patARes.status).toBe(201);
    const patientAId = patARes.body.id;
    const { rows: [notice] } = await h.owner.query(`SELECT id FROM privacy_notices WHERE tenant_id = $1 LIMIT 1`, [clinic.id]);
    await clinic.admin.post(`/clinic/patients/${patientAId}/consents`, {
      purpose: 'APPOINTMENT_MESSAGES', action: 'GRANTED', method: 'IN_PERSON', givenBy: 'PATIENT', noticeId: notice.id,
    });

    const sendA = (text: string, selectedOptionId?: string) => booking.handleInboundMessage({
      tenantId: clinic.id, accountId: null, fromPhone: patAPhone, phoneIndex: patAIndex, text, selectedOptionId,
    });
    const sendB = (text: string, selectedOptionId?: string) => booking.handleInboundMessage({
      tenantId: clinic.id, accountId: null, fromPhone: patBPhone, phoneIndex: patBIndex, text, selectedOptionId,
    });

    // English language selection using stable ID (not display text!)
    const l1 = await sendA('Hi');
    expect(l1!.reply).toContain('Which language would you prefer?');
    const menu = await sendA('irrelevant-text', 'lang:en');
    expect(menu!.reply).toContain('Book Appointment');
    expect(menu!.reply).toContain('Talk to Reception');

    // Talk to Reception returns real clinic phone (never invented!)
    const rec = await sendA('5');
    expect(rec!.reply).toContain('+919999900010');

    // Resume booking with BOOK command (verified existing patient -> choose Rohan Kulkarni first!)
    const whoPrompt = await sendA('BOOK');
    expect(whoPrompt!.reply).toContain('Rohan Kulkarni');
    const br = await sendA('1'); // Select Rohan Kulkarni
    expect(br!.reply).toContain('Kalyanpur');
    await sendA('1'); // Kalyanpur
    await sendA('2'); // Dr. Priya Nair
    await sendA('5'); // Date >= 4 days out
    await sendA('1'); // Slot 1 -> skips name for existing patient
    const booked = await sendA('CONFIRM');
    expect(booked!.patientId).toBe(patientAId);
    expect(booked!.reply).toContain('Your appointment request has been submitted and is awaiting clinic approval.');
    const apptId = booked!.appointmentId!;

    // Security: Patient B cannot view Patient A's appointments!
    await sendB('Hi');
    await sendB('1'); // English
    const patBAppts = await sendB('2'); // My Appointments
    expect(patBAppts!.reply).toContain('no upcoming appointments');

    // Security: cross-tenant clinic cannot view Appointment A or retry its deliveries
    expect((await otherClinic.admin.get(`/appointments/${apptId}`)).status).toBe(404);

    // Approve with simulated provider failure -> automatic retry succeeds!
    forceSendFailCount = 1;
    expect((await clinic.admin.post(`/appointments/${apptId}/approve`, {})).status).toBe(200);
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });

    const { rows: [failedDel] } = await h.owner.query(
      `SELECT id, status, attempt_count, next_retry_at FROM notification_deliveries WHERE tenant_id = $1 AND appointment_id = $2 AND channel = 'WHATSAPP' AND event_type = 'appointment.confirmed'`,
      [clinic.id, apptId],
    );
    expect(failedDel.status).toBe('RETRYING');
    expect(failedDel.next_retry_at).not.toBeNull();
    expect(failedDel.attempt_count).toBe(1);

    // Manual retry via API works for clinic admin (and fails for unrelated doctor!)
    expect((await doctor1Client.post(`/notification-deliveries/${failedDel.id}/retry`, {})).status).toBe(403);
    expect((await otherClinic.admin.post(`/notification-deliveries/${failedDel.id}/retry`, {})).status).toBe(404);
    expect((await clinic.admin.post(`/notification-deliveries/${failedDel.id}/retry`, {})).status).toBe(200);
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });

    const { rows: [retriedDel] } = await h.owner.query(
      `SELECT status FROM notification_deliveries WHERE id = $1`,
      [failedDel.id],
    );
    expect(retriedDel.status).toBe('ACCEPTED');

    // Reception reschedules with TIME change + DOCTOR change -> emits old & new details!
    const { rows: [apptRow] } = await h.owner.query(`SELECT starts_at FROM appointments WHERE id = $1`, [apptId]);
    const oldStart = new Date(apptRow.starts_at);
    const sameDayLater = new Date(oldStart.getTime() + 60 * 60_000);
    const countBeforeResched = sent.length;

    // Doctor cannot reassign to another doctor (RBAC check!)
    const docReassign = await doctor1Client.post(`/appointments/${apptId}/reschedule-request`, {
      branchId: branchAId,
      doctorId: doctor2Id,
      startsAt: oldStart.toISOString(),
      reason: 'Doctor shift',
      direct: true,
    });
    expect(docReassign.status).toBe(403);

    // Clinic admin reassigns ONLY doctor -> appointment.doctor_changed notification!
    const adminDocChange = await clinic.admin.post(`/appointments/${apptId}/reschedule-request`, {
      branchId: branchAId,
      doctorId: doctor2Id,
      startsAt: oldStart.toISOString(),
      reason: 'Doctor reassignment',
      direct: true,
    });
    expect(adminDocChange.status, JSON.stringify(adminDocChange.body)).toBe(200);
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });
    const docChangeMsg = await waitForSent(countBeforeResched + 1);
    expect(docChangeMsg.text).toContain('Dr. Priya Nair');
    expect(docChangeMsg.text).toContain('Dr. Arjun Rao');

    // Clinic admin changes time (reschedule) -> old & new times included!
    const countBeforeTime = sent.length;
    const adminTimeChange = await clinic.admin.post(`/appointments/${apptId}/reschedule-request`, {
      branchId: branchAId,
      startsAt: sameDayLater.toISOString(),
      reason: 'Requested later slot',
      direct: true,
    });
    expect(adminTimeChange.status, JSON.stringify(adminTimeChange.body)).toBe(200);
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });
    const timeChangeMsg = await waitForSent(countBeforeTime + 1);
    expect(timeChangeMsg.text).toContain('Previous');
    expect(timeChangeMsg.text).toContain('New');

    // Patient cancels via WhatsApp with requireCancelReason = true!
    await clinic.admin.patch('/scheduling-settings', { requireCancelReason: true });
    await sendA('MENU');
    await sendA('4'); // Cancel
    await sendA('1'); // Pick appointment
    const reasonPrompt = await sendA('x'); // Actually we're in CANCEL_REASON directly after picking appt!
    expect(reasonPrompt!.reply).toContain('reason');
    const confirmCancelPrompt = await sendA('Out of town for work');
    expect(confirmCancelPrompt!.reply).toContain('Out of town for work');
    const cancelledReply = await sendA('1');
    expect(cancelledReply!.reply).toContain('cancelled');
    expect(cancelledReply!.reply).toContain('Out of town for work');

    await automation.runSweepTick(new Date(), { tenantId: clinic.id });
    const { rows: activeRems } = await h.owner.query(
      `SELECT count(*)::int AS cnt FROM appointment_reminders WHERE tenant_id = $1 AND appointment_id = $2 AND status = 'SCHEDULED'`,
      [clinic.id, apptId],
    );
    expect(activeRems[0].cnt).toBe(0);

    // Completed appointment cannot be cancelled!
    await h.owner.query(`UPDATE appointments SET status = 'COMPLETED', starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour' WHERE id = $1`, [apptId]);
    const cancelCompleted = await clinic.admin.post(`/appointments/${apptId}/cancel`, { reason: 'Too late' });
    expect(cancelCompleted.status).toBe(409);

    // Reminder lead time update works via PATCH /integrations/whatsapp/automation
    const autoUpdate = await clinic.admin.patch('/integrations/whatsapp/automation', { reminderLeadMinutes: 90 });
    expect(autoUpdate.status).toBe(200);
    expect(autoUpdate.body.reminderLeadMinutes).toBe(90);
    await clinic.admin.patch('/integrations/whatsapp/automation', { reminderLeadMinutes: 120 });

    // ZERO polls sent across all tests!
    expect(sendPollCalls).toBe(0);
    expect(db).toBeTruthy();
  });

  it('handles missing privacy notice honestly, separates START/STOP from inbound My Appointments, guards legacy label options, and syncs inbox status', async () => {
    // Configure branch & doctor inside `otherClinic`, which deliberately has NO published privacy notice!
    const brRes = await otherClinic.admin.post('/clinic/branches', { name: 'Notice-Free Branch', city: 'Pune' });
    expect(brRes.status).toBe(201);
    const nfBranchId = brRes.body.id as string;
    const docRes = await otherClinic.admin.post('/doctors', {
      email: uniqEmail('nf-doc'),
      displayName: 'Dr. Kavita Rao',
      specialization: 'General medicine',
      branchIds: [nfBranchId],
    });
    expect(docRes.status).toBe(201);
    const nfDoctorId = docRes.body.doctor.id as string;
    await h.accept(docRes.body.invitation, otherClinic.id);
    const nfSched = await otherClinic.admin.put(`/doctors/${nfDoctorId}/schedule`, {
      effectiveFrom: new Date().toISOString().slice(0, 10),
      consultationMinutes: 30,
      bufferMinutes: 0,
      slotIntervalMinutes: 30,
      sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
        weekday,
        branchId: nfBranchId,
        start: '09:00',
        end: '17:00',
      })),
    });
    expect(nfSched.status, JSON.stringify(nfSched.body)).toBe(200);
    const nfPhone = '+919876543299';
    const cipher = await h.app.get(CryptoService).forTenant({ tenantId: otherClinic.id, userId: '' });
    const nfPhoneIndex = cipher.lookup('patients.phone_encrypted', nfPhone);
    const sendNf = (text: string) =>
      booking.handleInboundMessage({
        tenantId: otherClinic.id,
        accountId: null,
        fromPhone: nfPhone,
        phoneIndex: nfPhoneIndex,
        text,
        now: new Date(),
      });

    // Verify zero privacy notices in otherClinic
    const { rows: noticeRows } = await h.owner.query(
      `SELECT count(*)::int AS cnt FROM privacy_notices WHERE tenant_id = $1`,
      [otherClinic.id],
    );
    expect(noticeRows[0].cnt).toBe(0);

    // 1. Legacy `{ id, label }` options stored from older bot version must NOT crash on `.toLowerCase()`
    const langStep = await sendNf('Hi');
    expect(langStep!.reply).toContain('Which language would you prefer?');
    await sendNf('2'); // Select Hindi
    await h.owner.query(
      `UPDATE whatsapp_conversations SET data = '{"options":[{"id":"menu:book","label":"Book Appointment"},{"id":"menu:appointments","label":"My Appointments"}]}'::jsonb WHERE tenant_id = $1 AND phone_index = $2`,
      [otherClinic.id, nfPhoneIndex],
    );
    const legacyReply = await sendNf('book'); // matches legacy `label`
    expect(legacyReply).not.toBeNull();
    expect(legacyReply!.reply).toContain('उपलब्ध तारीखें'); // 1 branch + 1 doctor -> skips both!

    // 2. Book appointment in Hindi -> confirm prompt truthfully discloses missing privacy notice BEFORE confirming
    await sendNf('1'); // date
    await sendNf('1'); // slot
    const confirmPrompt = await sendNf('Shubham Synthetic');
    expect(confirmPrompt!.reply).toContain('Privacy Notice');
    expect(confirmPrompt!.reply).not.toContain('सहमति देते हैं');

    const bookedReply = await sendNf('1');
    expect(bookedReply!.appointmentId).toBeTruthy();
    expect(bookedReply!.reply).toContain('स्वीकृति की प्रतीक्षा में है');

    // No fake consent record created
    const { rows: consentRows } = await h.owner.query(
      `SELECT count(*)::int AS cnt FROM consent_records WHERE tenant_id = $1 AND patient_id = $2`,
      [otherClinic.id, bookedReply!.patientId],
    );
    expect(consentRows[0].cnt).toBe(0);

    // 3. Approve from dashboard -> DB CONFIRMED, notification SKIPPED with NO_PRIVACY_NOTICE (distinct from NO_MESSAGE_CONSENT)
    const approveRes = await otherClinic.admin.post(`/appointments/${bookedReply!.appointmentId}/approve`, {});
    expect(approveRes.status).toBe(200);
    await automation.runSweepTick(new Date(), { tenantId: otherClinic.id });

    const deliveries = await otherClinic.admin.get(`/notification-deliveries?appointmentId=${bookedReply!.appointmentId}`);
    expect(deliveries.status).toBe(200);
    const waConf = deliveries.body.items.find((d: { eventType: string; channel: string }) => d.eventType === 'appointment.confirmed' && d.channel === 'WHATSAPP');
    expect(waConf).toBeTruthy();
    expect(waConf.status).toBe('SKIPPED');
    expect(waConf.failureCode).toBe('NO_PRIVACY_NOTICE');

    // 4. WhatsApp Inbox API exposes accurate consentState, hasPublishedPrivacyNotice, and latestAppointment
    const convs = await otherClinic.admin.get('/integrations/whatsapp/conversations');
    expect(convs.status).toBe(200);
    const convId = convs.body.items.find((c: { phoneLast4: string }) => c.phoneLast4 === '3299')?.id;
    expect(convId).toBeTruthy();
    const threadRes = await otherClinic.admin.get(`/integrations/whatsapp/conversations/${convId}/messages`);
    expect(threadRes.status).toBe(200);
    expect(threadRes.body.conversation.consentState).toBe('PRIVACY_NOTICE_MISSING');
    expect(threadRes.body.conversation.hasPublishedPrivacyNotice).toBe(false);
    expect(threadRes.body.conversation.latestAppointment).toMatchObject({
      id: bookedReply!.appointmentId,
      status: 'CONFIRMED',
      lastNotificationEvent: 'appointment.confirmed',
      lastNotificationStatus: 'SKIPPED',
      lastNotificationFailureCode: 'NO_PRIVACY_NOTICE',
    });

    // 5. Inbound `2` (My Appointments) is NOT blocked by missing privacy notice and shows live CONFIRMED (`कन्फर्म`) status!
    await sendNf('MENU');
    const myApptsReply = await sendNf('2');
    expect(myApptsReply!.reply).toContain('कन्फर्म');
    expect(myApptsReply!.reply).not.toContain('START लिखें');
    expect(myApptsReply!.reply).toContain('Privacy Notice');

    // 6. START when NOT opted out does NOT claim suppression cleared and leaves menu ready for `2`
    const startNotSuppressed = await sendNf('START');
    expect(startNotSuppressed!.reply).toContain('STOP या ऑप्ट-आउट में नहीं है');
    const afterStartLookup = await sendNf('2');
    expect(afterStartLookup!.reply).toContain('कन्फर्म');

    // 7. Real STOP suppression blocks `2` truthfully, and START clears suppression while keeping honest notice message
    await h.owner.query(
      `INSERT INTO notification_suppressions (id, tenant_id, channel, address_index, address_last4, reason, source)
       VALUES ($1, $2, 'WHATSAPP', $3, '3299', 'STOP', 'test')`,
      [randomUUID(), otherClinic.id, nfPhoneIndex],
    );
    await h.owner.query(
      `UPDATE whatsapp_conversations SET state = 'IDLE', data = '{}'::jsonb WHERE tenant_id = $1 AND phone_index = $2`,
      [otherClinic.id, nfPhoneIndex],
    );
    await sendNf('MENU');
    const blockedLookup = await sendNf('2');
    expect(blockedLookup!.reply).toContain('STOP');
    expect(blockedLookup!.reply).toContain('START');

    const startAfterStop = await sendNf('START');
    expect(startAfterStop!.reply).toContain('STOP रोक हटा दिया गया है');
    expect(startAfterStop!.reply).toContain('Privacy Notice');

    // Now `2` works immediately again!
    const resumedLookup = await sendNf('2');
    expect(resumedLookup!.reply).toContain('कन्फर्म');

    expect(sendPollCalls).toBe(0);
  });
});

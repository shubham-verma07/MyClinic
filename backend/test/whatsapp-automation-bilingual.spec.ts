import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CryptoService } from '../src/crypto/crypto.service.js';
import { DbService } from '../src/database/db.service.js';
import { AutomationService } from '../src/modules/notifications/automation.service.js';
import { WhatsappBookingService } from '../src/modules/whatsapp/whatsapp-booking.service.js';
import { parseOpenWaWebhook } from '../src/modules/whatsapp/providers/openwa/openwa.mapper.js';
import type { ClinicFixture, Harness as HarnessType } from './harness.js';

let uniqEmail: (prefix: string) => string;

let h: HarnessType;
let db: DbService;
let automation: AutomationService;
let booking: WhatsappBookingService;
let mockOpenWa: Server;
let mockOpenWaUrl: string;
let clinic: ClinicFixture;
let branchAId: string;
let branchBId: string;
let doctorId: string;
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
        return sendJson(200, [{ id: sessionId, name: 'clinic-bilingual', status: 'ready', phone: '919999900001' }]);
      }
      if (req.method === 'GET' && url === `/api/sessions/${sessionId}`) {
        return sendJson(200, { id: sessionId, name: 'clinic-bilingual', status: 'ready', phone: '919999900001' });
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

  const bA = await clinic.admin.post('/clinic/branches', { name: 'Main Branch' });
  const bB = await clinic.admin.post('/clinic/branches', { name: 'West Branch' });
  expect(bA.status).toBe(201);
  expect(bB.status).toBe(201);
  branchAId = bA.body.id;
  branchBId = bB.body.id;

  const doc = await clinic.admin.post('/doctors', {
    email: uniqEmail('dr-bilingual'),
    displayName: 'Dr. Priya Nair',
    branchIds: [branchAId, branchBId],
  });
  expect(doc.status).toBe(201);
  doctorId = doc.body.doctor.id;
  await h.accept(doc.body.invitation, clinic.id);

  const doc2 = await clinic.admin.post('/doctors', {
    email: uniqEmail('dr-bilingual-2'),
    displayName: 'Dr. Arjun Rao',
    branchIds: [branchAId, branchBId],
  });
  expect(doc2.status).toBe(201);
  await h.accept(doc2.body.invitation, clinic.id);

  const sched = await clinic.admin.put(`/doctors/${doctorId}/schedule`, {
    effectiveFrom: new Date().toISOString().slice(0, 10),
    consultationMinutes: 30,
    bufferMinutes: 0,
    slotIntervalMinutes: 30,
    sessions: [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) => [
      { weekday, branchId: branchAId, start: '09:00', end: '13:00' },
      { weekday, branchId: branchBId, start: '14:00', end: '18:00' },
    ]),
  });
  expect(sched.status, JSON.stringify(sched.body)).toBe(200);

  await clinic.admin.patch('/scheduling-settings', {
    requireApprovalForExternal: true,
    requireApprovalForStaff: true,
    reschedulePolicy: 'DIRECT',
    patientCancelCutoffMinutes: 30,
  });

  // Publish privacy notice so real consent records are saved validly.
  const notice = await clinic.admin.post('/clinic/privacy/notices', {
    language: 'en',
    body: 'We use your WhatsApp number strictly for appointment confirmations and reminders.',
  });
  expect(notice.status).toBe(201);

  // Initialize OpenWA session for clinic.
  const startRes = await clinic.admin.post('/integrations/whatsapp/session/start', { sessionName: 'clinic-bilingual' });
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

describe('WhatsApp bilingual interactive booking & approval automation', () => {
  it('parses OpenWA poll.vote webhook events safely and ignores empty deselections', () => {
    const parsed = parseOpenWaWebhook({
      event: 'poll.vote',
      sessionId,
      data: {
        pollMessageId: 'poll-123',
        chatId: '919876543210@c.us',
        voterId: '919876543210@c.us',
        selectedOptions: ['हिंदी'],
        timestampMs: 1735500000000,
      },
    });
    expect(parsed.pollVotes).toHaveLength(1);
    expect(parsed.pollVotes![0]).toMatchObject({
      pollMessageId: 'poll-123',
      from: '+919876543210',
      selectedOptions: ['हिंदी'],
      timestampMs: 1735500000000,
    });

    const emptyVote = parseOpenWaWebhook({
      event: 'poll.vote',
      sessionId,
      data: { pollMessageId: 'poll-123', voterId: '919876543210@c.us', selectedOptions: [] },
    });
    expect(emptyVote.pollVotes).toEqual([]);
  });

  it('completes end-to-end Hindi interactive poll booking, approval confirmation, duplicate-click safety, and 2h reminder', async () => {
    const patientPhone = '919888877777';
    let count = sent.length;

    // Step 1: Patient sends Hi (with @lid sender resolved via OpenWA) -> language poll
    const hiRes = await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-hi-1', from: '123456789@lid', chatId: '123456789@lid', type: 'text', body: 'Hi', fromMe: false },
    });
    expect(hiRes.status).toBe(200);
    const langPoll = await waitForSent(++count);
    expect(langPoll.kind).toBe('poll');
    expect(langPoll.options).toEqual(['English', 'हिंदी']);

    // Wait briefly for saveActivePoll to persist
    await new Promise((r) => setTimeout(r, 80));

    // Step 2: Select हिंदी via poll.vote
    await sendWebhook({
      event: 'poll.vote',
      sessionId,
      data: { pollMessageId: langPoll.messageId, chatId: '123456789@lid', voterId: '123456789@lid', selectedOptions: ['हिंदी'], timestampMs: Date.now() },
    });
    const menuPoll = await waitForSent(++count);
    expect(menuPoll.kind).toBe('poll');
    expect(menuPoll.options).toContain('अपॉइंटमेंट बुक करें');

    // Duplicate vote on already-consumed language poll is ignored
    const beforeDup = sent.length;
    await sendWebhook({
      event: 'poll.vote',
      sessionId,
      data: { pollMessageId: langPoll.messageId, chatId: '123456789@lid', voterId: '123456789@lid', selectedOptions: ['हिंदी'], timestampMs: Date.now() + 1 },
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(sent.length).toBe(beforeDup);

    // Step 3: Select Book Appointment (Hindi) -> Branch poll
    await sendWebhook({
      event: 'poll.vote',
      sessionId,
      data: { pollMessageId: menuPoll.messageId, chatId: `${patientPhone}@c.us`, voterId: `${patientPhone}@c.us`, selectedOptions: ['अपॉइंटमेंट बुक करें'], timestampMs: Date.now() + 2 },
    });
    const branchPoll = await waitForSent(++count);
    expect(branchPoll.kind).toBe('poll');
    expect(branchPoll.options).toEqual(['Main Branch', 'West Branch']);

    // Step 4: Select Main Branch -> Doctor poll (2 active doctors)
    await sendWebhook({
      event: 'poll.vote',
      sessionId,
      data: { pollMessageId: branchPoll.messageId, chatId: `${patientPhone}@c.us`, voterId: `${patientPhone}@c.us`, selectedOptions: ['Main Branch'], timestampMs: Date.now() + 3 },
    });
    const doctorPoll = await waitForSent(++count);
    expect(doctorPoll.kind).toBe('poll');
    const priyaOption = doctorPoll.options!.find((o) => o.includes('Dr. Priya Nair'))!;
    expect(priyaOption).toBeTruthy();

    // Step 5: Select Dr. Priya Nair -> Date poll
    await sendWebhook({
      event: 'poll.vote',
      sessionId,
      data: { pollMessageId: doctorPoll.messageId, chatId: `${patientPhone}@c.us`, voterId: `${patientPhone}@c.us`, selectedOptions: [priyaOption], timestampMs: Date.now() + 4 },
    });
    const datePoll = await waitForSent(++count);
    expect(datePoll.kind).toBe('poll');
    expect(datePoll.options!.length).toBeGreaterThanOrEqual(2);

    // Step 6: Select last available date so appointment is > 24h away (so H2 reminder definitely schedules)
    const pickedDate = datePoll.options![datePoll.options!.length - 1];
    await sendWebhook({
      event: 'poll.vote',
      sessionId,
      data: { pollMessageId: datePoll.messageId, chatId: `${patientPhone}@c.us`, voterId: `${patientPhone}@c.us`, selectedOptions: [pickedDate], timestampMs: Date.now() + 5 },
    });
    const slotPoll = await waitForSent(++count);
    expect(slotPoll.kind).toBe('poll');
    expect(slotPoll.options!.length).toBeGreaterThanOrEqual(2);

    // Step 7: Select Slot -> asks for patient name (text)
    await sendWebhook({
      event: 'poll.vote',
      sessionId,
      data: { pollMessageId: slotPoll.messageId, chatId: `${patientPhone}@c.us`, voterId: `${patientPhone}@c.us`, selectedOptions: [slotPoll.options![0]], timestampMs: Date.now() + 6 },
    });
    const namePrompt = await waitForSent(++count);
    expect(namePrompt.kind).toBe('text');
    expect(namePrompt.text).toContain('नाम');

    // Step 8: Enter name -> Confirm summary poll (Hindi)
    await sendWebhook({
      event: 'message.received',
      sessionId,
      data: { id: 'in-name-hi', from: `${patientPhone}@c.us`, type: 'text', body: 'सुनीता वर्मा', fromMe: false },
    });
    const confirmPoll = await waitForSent(++count);
    expect(confirmPoll.kind).toBe('poll');
    expect(confirmPoll.options).toContain('बुकिंग कन्फर्म करें');

    // Step 9: Confirm booking -> PENDING_APPROVAL + Hindi acknowledgement + persisted Hindi preference
    await sendWebhook({
      event: 'poll.vote',
      sessionId,
      data: { pollMessageId: confirmPoll.messageId, chatId: `${patientPhone}@c.us`, voterId: `${patientPhone}@c.us`, selectedOptions: ['बुकिंग कन्फर्म करें'], timestampMs: Date.now() + 7 },
    });
    const bookedReply = await waitForSent(++count);
    expect(bookedReply.text).toContain('स्वीकृति');

    const { rows: [appt] } = await h.owner.query(
      `SELECT id, appointment_number, status, patient_id, starts_at FROM appointments WHERE tenant_id = $1 AND source = 'WHATSAPP' ORDER BY created_at DESC LIMIT 1`,
      [clinic.id],
    );
    expect(appt.status).toBe('PENDING_APPROVAL');

    const { rows: [pat] } = await h.owner.query(
      `SELECT preferred_language, is_verified, registration_source FROM patients WHERE id = $1`,
      [appt.patient_id],
    );
    expect(pat.preferred_language).toBe('hi');
    expect(pat.is_verified).toBe(false);
    expect(pat.registration_source).toBe('WHATSAPP');

    // Step 10: Admin approves appointment (twice to verify duplicate prevention)
    const approve1 = await clinic.admin.post(`/appointments/${appt.id}/approve`, {});
    expect(approve1.status).toBe(200);
    const approve2 = await clinic.admin.post(`/appointments/${appt.id}/approve`, {});
    expect(approve2.status).toBe(409);

    // Process outbox sweep -> one Hindi confirmation notification sent + H2 reminder scheduled
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });
    const confirmMsg = await waitForSent(++count);
    expect(confirmMsg.text).toContain('कन्फर्म हो गई है');
    expect(confirmMsg.text).toContain('10 मिनट पहले');

    const { rows: confirmDeliveries } = await h.owner.query(
      `SELECT id, language, status FROM notification_deliveries WHERE tenant_id = $1 AND appointment_id = $2 AND channel = 'WHATSAPP' AND event_type = 'appointment.confirmed'`,
      [clinic.id, appt.id],
    );
    expect(confirmDeliveries).toHaveLength(1);
    expect(confirmDeliveries[0].language).toBe('hi');
    expect(confirmDeliveries[0].status).toBe('ACCEPTED');

    // Outbound automated message was logged inside conversation thread with encrypted body!
    const { rows: [waLog] } = await h.owner.query(
      `SELECT conversation_id, body_encrypted, status FROM whatsapp_messages WHERE tenant_id = $1 AND appointment_id = $2 AND template_name LIKE 'appointment_confirmed%' ORDER BY created_at DESC LIMIT 1`,
      [clinic.id, appt.id],
    );
    expect(waLog.conversation_id).toBeTruthy();
    expect(waLog.body_encrypted).toBeTruthy();
    expect(waLog.status).toBe('SENT');

    // Step 11: Verify H2 reminder is scheduled for EXACTLY 2 hours before starts_at
    const startsAt = new Date(appt.starts_at);
    const expectedH2 = new Date(startsAt.getTime() - 120 * 60_000);
    const { rows: [rem] } = await h.owner.query(
      `SELECT id, kind, status, scheduled_for FROM appointment_reminders WHERE tenant_id = $1 AND appointment_id = $2 AND kind = 'H2'`,
      [clinic.id, appt.id],
    );
    expect(rem.status).toBe('SCHEDULED');
    expect(new Date(rem.scheduled_for).getTime()).toBe(expectedH2.getTime());

    // Step 12: Simulate worker restart + controllable clock reaching exact 2h mark
    const directRem = await automation.enqueueDueReminders(clinic.id, new Date(expectedH2.getTime() + 1000));
    expect(directRem.processed, JSON.stringify({ expectedH2, rem, directRem })).toBeGreaterThanOrEqual(1);
    const freshSweep = await automation.runSweepTick(new Date(expectedH2.getTime() + 1000), { tenantId: clinic.id });
    expect(freshSweep.deliveriesAttempted).toBeGreaterThanOrEqual(1);
    const remMsgs = sent.slice(count);
    expect(remMsgs.some((m) => m.text?.includes('2 घंटे बाकी'))).toBe(true);

    const { rows: [remDel] } = await h.owner.query(
      `SELECT language, status FROM notification_deliveries WHERE tenant_id = $1 AND appointment_id = $2 AND channel = 'WHATSAPP' AND event_type = 'appointment.reminder_2h'`,
      [clinic.id, appt.id],
    );
    expect(remDel.language).toBe('hi');
    expect(remDel.status).toBe('ACCEPTED');
  });

  it('retries failed provider deliveries, skips reminders on cancel/reject, recalculates on reschedule, and reuses existing patient', async () => {
    const cipher = await h.app.get(CryptoService).forTenant({ tenantId: clinic.id, userId: '' });
    const existingPhone = '+919777766666';
    const phoneIndex = cipher.lookup('patients.phone_encrypted', existingPhone);

    // Pre-create English patient with consent
    const patRes = await clinic.admin.post('/clinic/patients', { fullName: 'Rohan Kulkarni', phone: existingPhone });
    expect(patRes.status).toBe(201);
    const patientId = patRes.body.id;

    const { rows: [notice] } = await h.owner.query(`SELECT id FROM privacy_notices WHERE tenant_id = $1 LIMIT 1`, [clinic.id]);
    await clinic.admin.post(`/clinic/patients/${patientId}/consents`, {
      purpose: 'APPOINTMENT_MESSAGES', action: 'GRANTED', method: 'IN_PERSON', givenBy: 'PATIENT', noticeId: notice.id,
    });

    // Book via English text commands directly (verifying patient reuse & text fallback!)
    const sendTxt = (text: string) => booking.handleInboundMessage({
      tenantId: clinic.id, accountId: null, fromPhone: existingPhone, phoneIndex, text,
    });
    const r1 = await sendTxt('Hi');
    expect(r1!.reply).toContain('हिंदी');
    const enMenu = await sendTxt('English');
    expect(enMenu!.reply).toContain('Book Appointment');
    const brMenu = await sendTxt('1'); // book -> branch list
    expect(brMenu!.reply).toContain('Main Branch');
    const docMenu = await sendTxt('1'); // Main Branch -> doctor
    expect(docMenu!.reply).toContain('Dr. Priya Nair');
    const dateMenu = await sendTxt('2'); // Dr. Priya Nair (alphabetical after Dr. Arjun Rao) -> dates
    expect(dateMenu!.reply).toContain('Available dates');
    const slotList = await sendTxt('5'); // date >= 4 days out
    expect(slotList!.reply).toContain('Available times');
    const slotMenu = await sendTxt('1'); // slot -> skips ENTER_NAME because existing patient is reused!
    expect(slotMenu!.reply).toContain('Rohan Kulkarni');
    const booked = await sendTxt('CONFIRM');
    expect(booked!.patientId).toBe(patientId);

    const { rows: patCnt } = await h.owner.query(
      `SELECT count(*)::int AS cnt FROM patients WHERE tenant_id = $1 AND phone_index = $2`,
      [clinic.id, phoneIndex],
    );
    expect(patCnt[0].cnt).toBe(1);

    // Approve with simulated provider failure -> FAILED with retry backoff -> retry succeeds
    forceSendFailCount = 1;
    const apptId = booked!.appointmentId!;
    expect((await clinic.admin.post(`/appointments/${apptId}/approve`, {})).status).toBe(200);
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });

    const { rows: [failedDel] } = await h.owner.query(
      `SELECT id, status, attempt_count, next_retry_at FROM notification_deliveries WHERE tenant_id = $1 AND appointment_id = $2 AND channel = 'WHATSAPP' AND event_type = 'appointment.confirmed'`,
      [clinic.id, apptId],
    );
    expect(failedDel.status).toBe('FAILED');
    expect(failedDel.attempt_count).toBe(1);
    expect(failedDel.next_retry_at).toBeTruthy();

    // Advance controllable clock past retry backoff -> retry succeeds!
    const retryTime = new Date(new Date(failedDel.next_retry_at).getTime() + 1000);
    await automation.runSweepTick(retryTime, { tenantId: clinic.id });
    const { rows: [retriedDel] } = await h.owner.query(
      `SELECT status, attempt_count, language FROM notification_deliveries WHERE id = $1`,
      [failedDel.id],
    );
    expect(retriedDel.status).toBe('ACCEPTED');
    expect(retriedDel.attempt_count).toBe(2);
    expect(retriedDel.language).toBe('en');

    // Reschedule via WhatsApp -> cancels old reminder & schedules new H2 reminder
    const { rows: [oldRem] } = await h.owner.query(
      `SELECT id, scheduled_for FROM appointment_reminders WHERE tenant_id = $1 AND appointment_id = $2 AND kind = 'H2' AND status = 'SCHEDULED'`,
      [clinic.id, apptId],
    );
    expect(oldRem).toBeTruthy();

    await sendTxt('MENU');
    await sendTxt('3'); // Reschedule
    await sendTxt('1'); // pick appointment
    await sendTxt('6'); // pick later date
    await sendTxt('2'); // pick slot
    const reschedReply = await sendTxt('1'); // confirm reschedule
    expect(reschedReply!.reply).toContain('rescheduled');

    await automation.runSweepTick(new Date(), { tenantId: clinic.id });
    const { rows: remsAfter } = await h.owner.query(
      `SELECT id, status, scheduled_for FROM appointment_reminders WHERE tenant_id = $1 AND appointment_id = $2 AND kind = 'H2' ORDER BY created_at ASC`,
      [clinic.id, apptId],
    );
    expect(remsAfter.some((r) => r.id === oldRem.id && r.status === 'CANCELLED')).toBe(true);
    expect(remsAfter.some((r) => r.id !== oldRem.id && r.status === 'SCHEDULED')).toBe(true);

    // Cancel via WhatsApp -> cancels remaining reminders & confirms cancellation
    await sendTxt('MENU');
    await sendTxt('4'); // Cancel
    await sendTxt('1'); // pick appointment
    const cancelReply = await sendTxt('1'); // confirm cancel
    expect(cancelReply!.reply).toContain('cancelled');

    await automation.runSweepTick(new Date(), { tenantId: clinic.id });
    const { rows: activeRems } = await h.owner.query(
      `SELECT count(*)::int AS cnt FROM appointment_reminders WHERE tenant_id = $1 AND appointment_id = $2 AND status = 'SCHEDULED'`,
      [clinic.id, apptId],
    );
    expect(activeRems[0].cnt).toBe(0);

    // Verify rejected appointment cancels reminders & never sends reminder
    await sendTxt('BOOK');
    await sendTxt('1'); // Main Branch
    await sendTxt('2'); // Dr. Priya Nair
    await sendTxt('5'); // Date
    await sendTxt('3'); // Slot
    const rejBook = await sendTxt('CONFIRM');
    const rejId = rejBook!.appointmentId!;
    expect((await clinic.admin.post(`/appointments/${rejId}/reject`, { reason: 'Doctor unavailable' })).status).toBe(200);
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });

    const { rows: [rejDel] } = await h.owner.query(
      `SELECT status FROM notification_deliveries WHERE tenant_id = $1 AND appointment_id = $2 AND channel = 'WHATSAPP' AND event_type = 'appointment.rejected'`,
      [clinic.id, rejId],
    );
    expect(rejDel.status).toBe('ACCEPTED');
    const { rows: rejRems } = await h.owner.query(
      `SELECT count(*)::int AS cnt FROM appointment_reminders WHERE tenant_id = $1 AND appointment_id = $2`,
      [clinic.id, rejId],
    );
    expect(rejRems[0].cnt).toBe(0);
  });

  it('exposes real automation status and updates toggles via PATCH /integrations/whatsapp/automation', async () => {
    const before = await clinic.admin.get('/integrations/whatsapp/status');
    expect(before.status).toBe(200);
    expect(before.body.automation.hasPublishedPrivacyNotice).toBe(true);
    expect(before.body.automation.approvalConfirmationEnabled).toBe(true);
    expect(before.body.automation.reminder2hEnabled).toBe(true);
    expect(before.body.automation.interactiveBookingEnabled).toBe(true);

    const updated = await clinic.admin.patch('/integrations/whatsapp/automation', {
      defaultLanguage: 'hi',
      interactiveBookingEnabled: false,
      reminder2hEnabled: false,
    });
    expect(updated.status).toBe(200);
    expect(updated.body.defaultLanguage).toBe('hi');
    expect(updated.body.interactiveBookingEnabled).toBe(false);
    expect(updated.body.reminder2hEnabled).toBe(false);

    // Delivery logs expose patientName, language, scheduledFor, sentAt, failureReason (never raw phone)
    const logs = await clinic.admin.get('/notification-deliveries?channel=WHATSAPP&pageSize=20');
    expect(logs.status).toBe(200);
    expect(logs.body.items.length).toBeGreaterThan(0);
    expect(logs.body.items.some((d: { language: string }) => d.language === 'hi')).toBe(true);
    expect(logs.body.items.some((d: { patientName: string | null }) => Boolean(d.patientName))).toBe(true);
    expect(JSON.stringify(logs.body)).not.toContain('9888877777');
    expect(JSON.stringify(logs.body)).not.toContain('9777766666');

    // Restore settings cleanly
    await clinic.admin.patch('/integrations/whatsapp/automation', {
      defaultLanguage: 'en',
      interactiveBookingEnabled: true,
      reminder2hEnabled: true,
    });
  });

  it('keeps db reference live for clean teardown', async () => {
    expect(db).toBeTruthy();
  });
});

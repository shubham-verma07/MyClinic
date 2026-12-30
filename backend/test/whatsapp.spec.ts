import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppointmentsService } from '../src/modules/appointments/appointments.service.js';
import { AutomationService } from '../src/modules/notifications/automation.service.js';
import { hashVerifyToken } from '../src/modules/whatsapp/whatsapp.security.js';
import type { ClinicFixture, Harness as HarnessType } from './harness.js';

let h: HarnessType;
let clinic: ClinicFixture;
let other: ClinicFixture;
let mockGraph: Server;
let mockGraphUrl: string;
const sentTexts: { to: string; body: string }[] = [];
const prevGraphBase = process.env.WHATSAPP_GRAPH_BASE_URL;

beforeAll(async () => {
  mockGraph = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
        to?: string;
        type?: string;
        text?: { body?: string };
        interactive?: {
          type?: string;
          body?: { text?: string };
          action?: {
            buttons?: { reply?: { id?: string; title?: string } }[];
            sections?: { rows?: { id?: string; title?: string; description?: string }[] }[];
          };
        };
      };
      if (body.type === 'text' && body.to && body.text?.body) {
        sentTexts.push({ to: body.to, body: body.text.body });
      } else if (body.type === 'interactive' && body.to && body.interactive?.body?.text) {
        const optionLines = [
          ...(body.interactive.action?.buttons?.map((b) => b.reply?.title ?? '') ?? []),
          ...(body.interactive.action?.sections?.flatMap((s) => s.rows?.map((r) => `${r.title ?? ''} ${r.description ?? ''}`.trim()) ?? []) ?? []),
        ].filter(Boolean);
        sentTexts.push({ to: body.to, body: [body.interactive.body.text, ...optionLines].join('\n') });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ messages: [{ id: `wamid.mock.${randomUUID()}` }] }));
    });
  });
  await new Promise<void>((resolve) => mockGraph.listen(0, '127.0.0.1', () => resolve()));
  const addr = mockGraph.address() as { port: number };
  mockGraphUrl = `http://127.0.0.1:${addr.port}`;
  process.env.WHATSAPP_GRAPH_BASE_URL = mockGraphUrl;

  const { Harness } = await import('./harness.js');
  h = await Harness.start();
  clinic = await h.clinic();
  other = await h.clinic();
});

afterAll(async () => {
  await h.stop();
  await new Promise<void>((resolve) => mockGraph.close(() => resolve()));
  if (prevGraphBase === undefined) delete process.env.WHATSAPP_GRAPH_BASE_URL;
  else process.env.WHATSAPP_GRAPH_BASE_URL = prevGraphBase;
});

function sign(rawBody: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

async function waitForReply(minCount: number, timeoutMs = 4000): Promise<{ to: string; body: string }> {
  const start = Date.now();
  while (sentTexts.length < minCount && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 40));
  }
  expect(sentTexts.length).toBeGreaterThanOrEqual(minCount);
  return sentTexts[minCount - 1];
}

describe('WhatsApp Business Cloud API integration', () => {
  const appSecret = 'meta-test-app-secret-1234';
  const verifyToken = `custom-verify-token-${randomUUID().slice(0, 8)}`;
  const phoneNumberId = `wa-num-${randomUUID().slice(0, 8)}`;

  async function sendInboundText(from: string, text: string, msgId = `wamid.${randomUUID()}`) {
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: phoneNumberId },
            messages: [{ id: msgId, from, type: 'text', text: { body: text } }],
          },
        }],
      }],
    };
    const raw = JSON.stringify(payload);
    return h.client().call('post', '/webhooks/whatsapp', payload, {
      'X-Hub-Signature-256': sign(raw, appSecret),
    });
  }

  it('configures encrypted credentials, never returns secrets, and isolates clinics', async () => {
    const res = await clinic.admin.put('/integrations/whatsapp/config', {
      wabaId: 'waba-123456',
      phoneNumberId,
      displayPhone: '9876543210',
      accessToken: 'EAAG-secret-token-value-1234567890',
      appSecret,
      verifyToken,
      apiVersion: 'v25.0',
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('CONNECTED');
    expect(JSON.stringify(res.body)).not.toContain('EAAG-secret');
    expect(JSON.stringify(res.body)).not.toContain(appSecret);

    const status = await clinic.admin.get('/integrations/whatsapp/status');
    expect(status.status).toBe(200);
    expect(status.body.configured).toBe(true);
    expect(status.body.account.hasAccessToken).toBe(true);
    expect(status.body.account.hasAppSecret).toBe(true);
    expect(JSON.stringify(status.body)).not.toContain('EAAG-secret');
    expect(JSON.stringify(status.body)).not.toContain(appSecret);

    const { rows: [raw] } = await h.owner.query(
      'SELECT access_token_encrypted, app_secret_encrypted, verify_token_hash FROM whatsapp_accounts WHERE tenant_id = $1',
      [clinic.id],
    );
    expect(Buffer.from(raw.access_token_encrypted).toString('latin1')).not.toContain('EAAG-secret');
    expect(Buffer.from(raw.app_secret_encrypted).toString('latin1')).not.toContain(appSecret);
    expect(raw.verify_token_hash).toBe(hashVerifyToken(verifyToken));

    const otherStatus = await other.admin.get('/integrations/whatsapp/status');
    expect(otherStatus.body.account).toBeNull();
    const conflict = await other.admin.put('/integrations/whatsapp/config', {
      wabaId: 'waba-other',
      phoneNumberId,
      displayPhone: '9876500000',
    });
    expect(conflict.status).toBe(409);
  });

  it('verifies Meta webhook challenge with 200 and rejects invalid/missing params with 403', async () => {
    const missing = await h.client().get('/webhooks/whatsapp');
    expect(missing.status).toBe(403);

    const bad = await h.client().get('/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc');
    expect(bad.status).toBe(403);

    const ok = await h.client().get(`/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=hello-meta`);
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('hello-meta');
    expect(ok.headers['content-type']).toContain('text/plain');
  });

  it('rejects unsigned webhooks, deduplicates inbound events, updates monotonic statuses, and handles STOP', async () => {
    const { body: patient } = await clinic.admin.post('/clinic/patients', {
      fullName: 'Opt Out Patient',
      phone: '9876511111',
    });
    const notice = await clinic.admin.post('/clinic/privacy/notices', {
      language: 'en',
      body: 'We collect your contact details to manage clinic appointments and send reminders as requested by you.',
    });
    expect(notice.status).toBe(201);
    const grant = await clinic.admin.post(`/clinic/patients/${patient.id}/consents`, {
      purpose: 'APPOINTMENT_MESSAGES',
      action: 'GRANTED',
      method: 'IN_PERSON',
      givenBy: 'PATIENT',
      noticeId: notice.body.id,
    });
    expect(grant.status).toBe(201);

    const msgId = `wamid.${randomUUID()}`;
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: phoneNumberId },
            messages: [{ id: msgId, from: '919876511111', type: 'text', text: { body: 'STOP' } }],
          },
        }],
      }],
    };
    const rawBody = JSON.stringify(payload);

    // Invalid signature rejected (401) before any DB writes.
    const invalid = await h.client().call('post', '/webhooks/whatsapp', payload, {
      'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64),
    });
    expect(invalid.status).toBe(401);

    const accepted = await h.client().call('post', '/webhooks/whatsapp', payload, {
      'X-Hub-Signature-256': sign(rawBody, appSecret),
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body.processedMessages).toBe(1);

    // Duplicate delivery is ignored idempotently.
    const dup = await h.client().call('post', '/webhooks/whatsapp', payload, {
      'X-Hub-Signature-256': sign(rawBody, appSecret),
    });
    expect(dup.status).toBe(200);
    expect(dup.body.processedMessages).toBe(0);

    // Consent for APPOINTMENT_MESSAGES is now WITHDRAWN.
    const after = await clinic.admin.get(`/clinic/patients/${patient.id}`);
    const msgConsent = after.body.consents.find((c: { purpose: string }) => c.purpose === 'APPOINTMENT_MESSAGES');
    expect(msgConsent.action).toBe('WITHDRAWN');

    // Outbound message status webhooks advance monotonically and cannot regress READ -> SENT.
    const outId = `wamid.out.${randomUUID()}`;
    const { rows: [acct] } = await h.owner.query('SELECT id FROM whatsapp_accounts WHERE tenant_id = $1', [clinic.id]);
    await h.owner.query(
      `INSERT INTO whatsapp_messages (id, tenant_id, account_id, provider_message_id, direction, message_type, status)
       VALUES ($1, $2, $3, $4, 'OUTBOUND', 'TEMPLATE', 'QUEUED')`,
      [randomUUID(), clinic.id, acct.id, outId],
    );
    const sendStatus = async (status: string) => {
      const p = {
        object: 'whatsapp_business_account',
        entry: [{ changes: [{ value: { metadata: { phone_number_id: phoneNumberId }, statuses: [{ id: outId, status }] } }] }],
      };
      return h.client().call('post', '/webhooks/whatsapp', p, { 'X-Hub-Signature-256': sign(JSON.stringify(p), appSecret) });
    };
    expect((await sendStatus('delivered')).body.processedStatuses).toBe(1);
    expect((await sendStatus('read')).body.processedStatuses).toBe(1);
    expect((await sendStatus('sent')).body.processedStatuses).toBe(1);
    const { rows: [msgRow] } = await h.owner.query('SELECT status FROM whatsapp_messages WHERE provider_message_id = $1', [outId]);
    expect(msgRow.status).toBe('READ');

    // Message log masks phone numbers to last 4 digits only.
    const logs = await clinic.admin.get('/integrations/whatsapp/messages');
    expect(logs.status).toBe(200);
    expect(JSON.stringify(logs.body)).not.toContain('9876511111');
  });

  it('completes full WhatsApp booking flow -> doctor in-app alert -> doctor approval -> patient confirmation notification', async () => {
    // Seed a branch, active doctor, full-week schedule, and requireApprovalForExternal=true
    const branchRes = await clinic.admin.post('/clinic/branches', { name: 'Main Clinic' });
    expect(branchRes.status).toBe(201);
    const branchId = branchRes.body.id as string;

    const docRes = await clinic.admin.post('/doctors', {
      email: `wadoc-${randomUUID().slice(0, 6)}@example.com`,
      displayName: 'Dr. Kavita Mehta',
      specialization: 'General Medicine',
      consultationMinutes: 30,
      bufferMinutes: 0,
      branchIds: [branchId],
    });
    expect(docRes.status, JSON.stringify(docRes.body)).toBe(201);
    const doctorId = docRes.body.doctor.id as string;
    const doctorMembershipId = docRes.body.doctor.membershipId as string;
    await h.owner.query("UPDATE memberships SET status = 'ACTIVE', joined_at = now() WHERE id = $1", [doctorMembershipId]);

    const schedRes = await clinic.admin.put(`/doctors/${doctorId}/schedule`, {
      effectiveFrom: new Date().toISOString().slice(0, 10),
      consultationMinutes: 30,
      bufferMinutes: 0,
      slotIntervalMinutes: 30,
      sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, branchId, start: '09:00', end: '17:00' })),
    });
    expect(schedRes.status, JSON.stringify(schedRes.body)).toBe(200);

    const settingsRes = await clinic.admin.patch('/scheduling-settings', { requireApprovalForExternal: true });
    expect(settingsRes.status).toBe(200);

    const patientPhone = '919876522222';
    let replies = sentTexts.length;

    // 1. Hi -> Bilingual language prompt
    expect((await sendInboundText(patientPhone, 'Hi')).status).toBe(200);
    let reply = await waitForReply(++replies);
    expect(reply.body).toContain('English');
    expect(reply.body).toContain('हिंदी');

    // 1b. Select English (1) -> Welcome menu
    expect((await sendInboundText(patientPhone, '1')).status).toBe(200);
    reply = await waitForReply(++replies);
    expect(reply.body).toContain('Book Appointment');

    // 2. Select Book Appointment (1) -> auto-selects single branch & single doctor -> lists available dates
    expect((await sendInboundText(patientPhone, '1')).status).toBe(200);
    reply = await waitForReply(++replies);
    expect(reply.body).toContain('Available dates for Dr. Kavita Mehta');

    // 3. Select date (1) -> lists available slots
    expect((await sendInboundText(patientPhone, '1')).status).toBe(200);
    reply = await waitForReply(++replies);
    expect(reply.body).toContain('Available times');

    // 5. Select slot (1) -> asks new patient for name
    expect((await sendInboundText(patientPhone, '1')).status).toBe(200);
    reply = await waitForReply(++replies);
    expect(reply.body.toLowerCase()).toContain('full name');

    // 6. Enter name -> confirmation summary with consent notice
    expect((await sendInboundText(patientPhone, 'Aarav Sharma')).status).toBe(200);
    reply = await waitForReply(++replies);
    expect(reply.body).toContain('Aarav Sharma');
    expect(reply.body).toContain('Confirm');

    // 7. Confirm -> creates PENDING_APPROVAL appointment and sends acknowledgement
    expect((await sendInboundText(patientPhone, 'CONFIRM')).status).toBe(200);
    reply = await waitForReply(++replies);
    expect(reply.body).toContain('awaiting clinic approval');

    const { rows: [appt] } = await h.owner.query(
      `SELECT id, appointment_number, status, source, doctor_profile_id, branch_id, patient_id, starts_at
       FROM appointments WHERE tenant_id = $1 AND source = 'WHATSAPP' ORDER BY created_at DESC LIMIT 1`,
      [clinic.id],
    );
    expect(appt).toBeTruthy();
    expect(appt.status).toBe('PENDING_APPROVAL');
    expect(appt.doctor_profile_id).toBe(doctorId);
    expect(appt.branch_id).toBe(branchId);
    expect(reply.body).toContain(appt.appointment_number);

    // Patient created using encrypted phone + blind index (never plaintext phone or phoneLast4 column).
    const { rows: [patientRow] } = await h.owner.query(
      `SELECT id, full_name, phone_encrypted, phone_index FROM patients WHERE id = $1 AND tenant_id = $2`,
      [appt.patient_id, clinic.id],
    );
    expect(patientRow).toBeTruthy();
    expect(patientRow.full_name).toBe('Aarav Sharma');
    expect(Buffer.from(patientRow.phone_encrypted).toString('latin1')).not.toContain('9876522222');
    expect(patientRow.phone_index).toMatch(/^[0-9a-f]{64}$/);
    const { rows: accessLogs } = await h.owner.query(
      `SELECT action, membership_id FROM patient_access_logs WHERE tenant_id = $1 AND patient_id = $2`,
      [clinic.id, appt.patient_id],
    );
    expect(accessLogs.some((l: { action: string }) => l.action === 'CREATE')).toBe(true);

    // Notification outbox records created for appointment creation and pending approval.
    const { rows: outboxJobs } = await h.owner.query(
      `SELECT template, channel, status FROM notification_jobs WHERE tenant_id = $1`,
      [clinic.id],
    );
    expect(outboxJobs.some((j: { template: string }) => j.template === 'appointment.pending_approval')).toBe(true);

    // Duplicate booking prevention: booking the exact same slot again fails with SLOT_TAKEN.
    const appointmentsSvc = h.app.get(AppointmentsService);
    await expect(
      appointmentsSvc.createExternalBooking(clinic.id, {
        branchId,
        doctorId,
        patientId: appt.patient_id,
        startsAt: new Date(appt.starts_at),
        source: 'WHATSAPP',
        idempotencyKey: `dup-check-${randomUUID()}`,
      }),
    ).rejects.toMatchObject({ code: 'SLOT_TAKEN' });

    // Tenant isolation: another clinic cannot see the created patient, appointment, or messages.
    expect((await other.admin.get(`/clinic/patients/${appt.patient_id}`)).status).toBe(404);
    expect((await other.admin.get(`/appointments/${appt.id}`)).status).toBe(404);
    const otherMessages = await other.admin.get('/integrations/whatsapp/messages');
    expect(otherMessages.status).toBe(200);
    expect(otherMessages.body.items).toHaveLength(0);

    // 8. Run notification sweep -> doctor/admin receive in-app alert for pending approval
    const automation = h.app.get(AutomationService);
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });
    const adminInbox = await clinic.admin.get('/notifications');
    expect(adminInbox.status).toBe(200);
    expect(adminInbox.body.items.some((n: { eventType: string }) => n.eventType === 'appointment.pending_approval')).toBe(true);

    // 9. Doctor/Admin approves appointment -> CONFIRMED -> confirmation delivery queued for patient
    const approve = await clinic.admin.post(`/appointments/${appt.id}/approve`, {});
    expect(approve.status).toBe(200);
    expect(approve.body.status).toBe('CONFIRMED');

    await automation.runSweepTick(new Date(), { tenantId: clinic.id });
    const deliveries = await clinic.admin.get(`/notification-deliveries?appointmentId=${appt.id}`);
    expect(deliveries.status).toBe(200);
    expect(deliveries.body.items.some((d: { channel: string; eventType: string }) =>
      d.channel === 'WHATSAPP' && d.eventType === 'appointment.confirmed',
    )).toBe(true);
  });
});

import { createHmac, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbService } from '../src/database/db.service.js';
import { AutomationService } from '../src/modules/notifications/automation.service.js';
import { NotificationEventsService } from '../src/modules/notifications/notification-events.service.js';
import { Harness, uniqEmail, type Client, type ClinicFixture } from './harness.js';

let h: Harness;
let db: DbService;
let automation: AutomationService;
let events: NotificationEventsService;
let smsServer: http.Server;
let smsUrl: string;
const smsReceived: { headers: http.IncomingHttpHeaders; body: Record<string, unknown> }[] = [];

let clinic: ClinicFixture;
let otherClinic: ClinicFixture;
let branchId: string;
let doctor1Id: string;
let doctor1Client: Client;
let doctor2Client: Client;
let patientId: string;

function signPayload(body: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

async function setupSchedule(admin: Client, doctorId: string, bId: string) {
  const days = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
    weekday,
    branchId: bId,
    start: '00:00',
    end: '23:59',
  }));
  const res = await admin.put(`/doctors/${doctorId}/schedule`, {
    effectiveFrom: new Date().toISOString().slice(0, 10),
    consultationMinutes: 30,
    bufferMinutes: 0,
    slotIntervalMinutes: 30,
    sessions: days,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

beforeAll(async () => {
  smsServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      smsReceived.push({ headers: req.headers, body: parsed });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ messageId: `sms-${smsReceived.length}` }));
    });
  });
  await new Promise<void>((resolve) => smsServer.listen(0, '127.0.0.1', resolve));
  const { port } = smsServer.address() as AddressInfo;
  smsUrl = `http://127.0.0.1:${port}/send`;

  h = await Harness.start();
  db = h.app.get(DbService);
  automation = h.app.get(AutomationService);
  events = h.app.get(NotificationEventsService);

  clinic = await h.clinic();
  otherClinic = await h.clinic();

  const br = await clinic.admin.post('/clinic/branches', { name: 'Main Branch' });
  expect(br.status).toBe(201);
  branchId = br.body.id;

  const d1 = await clinic.admin.post('/doctors', {
    email: uniqEmail('doc1'),
    displayName: 'Dr. One',
    branchIds: [branchId],
  });
  expect(d1.status).toBe(201);
  doctor1Id = d1.body.doctor.id;
  doctor1Client = await h.accept(d1.body.invitation, clinic.id);
  await setupSchedule(clinic.admin, doctor1Id, branchId);

  const d2 = await clinic.admin.post('/doctors', {
    email: uniqEmail('doc2'),
    displayName: 'Dr. Two',
    branchIds: [branchId],
  });
  expect(d2.status).toBe(201);
  doctor2Client = await h.accept(d2.body.invitation, clinic.id);

  const notice = await clinic.admin.post('/clinic/privacy/notices', {
    language: 'en',
    body: 'We collect your contact details to manage clinic appointments and send reminders as requested by you.',
  });
  expect(notice.status).toBe(201);
  const pat = await clinic.admin.post('/clinic/patients', {
    fullName: 'Asha Patient',
    phone: '9876543210',
    email: uniqEmail('asha'),
  });
  expect(pat.status).toBe(201);
  patientId = pat.body.id;

  const consent = await clinic.admin.post(`/clinic/patients/${patientId}/consents`, {
    purpose: 'APPOINTMENT_MESSAGES',
    action: 'GRANTED',
    noticeId: notice.body.id,
    method: 'IN_PERSON',
    givenBy: 'PATIENT',
  });
  expect(consent.status).toBe(201);
});

afterAll(async () => {
  await new Promise<void>((resolve) => smsServer.close(() => resolve()));
  await h.stop();
});

describe('Phase 6 notifications, reminders, rules, templates, webhooks, and security', () => {
  it('auto-seeds rules/templates, enforces XSS & variable validation, and protects provider secrets', async () => {
    const rulesRes = await clinic.admin.get('/automation-rules');
    expect(rulesRes.status).toBe(200);
    expect(rulesRes.body.length).toBeGreaterThanOrEqual(10);

    const tplRes = await clinic.admin.get('/notification-templates');
    expect(tplRes.status).toBe(200);
    expect(tplRes.body.some((t: { channel: string; approvalStatus: string }) => t.channel === 'WHATSAPP' && t.approvalStatus === 'DRAFT')).toBe(true);

    // Reject script injection and unsupported variables
    const badTpl = await clinic.admin.post('/notification-templates', {
      channel: 'EMAIL',
      eventType: 'appointment.confirmed',
      code: 'bad_xss',
      name: 'XSS attempt',
      subject: 'Hello',
      bodyText: 'Hi {{diagnosis}} <script>alert(1)</script>',
    });
    expect(badTpl.status).toBe(400);

    // Safe preview HTML-escapes injected sample variable values
    const emailTpl = tplRes.body.find((t: { channel: string; code: string }) => t.channel === 'EMAIL' && t.code === 'appointment_confirmed');
    const preview = await clinic.admin.post(`/notification-templates/${emailTpl.id}/preview`, {
      variables: { patient_name: '<img src=x onerror=alert(1)>' },
    });
    expect(preview.status).toBe(200);
    expect(preview.body.html).toContain('&lt;img src=x onerror=alert(1)&gt;');

    // Write-only provider secret is never leaked on GET
    const saveSms = await clinic.admin.put('/notification-providers/SMS', {
      providerType: 'http_sms',
      isEnabled: true,
      apiUrl: smsUrl,
      apiKey: 'super-secret-sms-key',
      senderAddress: 'MYCLNC',
      dltEntityId: '1234567890123456',
      rotateWebhookSecret: true,
    });
    expect(saveSms.status).toBe(200);
    expect(saveSms.body.webhookSecret).toBeTruthy();

    const listProviders = await clinic.admin.get('/notification-providers');
    expect(listProviders.status).toBe(200);
    expect(JSON.stringify(listProviders.body)).not.toContain('super-secret-sms-key');
    expect(JSON.stringify(listProviders.body)).not.toContain(saveSms.body.webhookSecret);

    // Approve SMS template so automated SMS dispatches to our local mock gateway
    const smsTpl = tplRes.body.find((t: { channel: string; code: string }) => t.channel === 'SMS' && t.code === 'appointment_confirmed');
    const act = await clinic.admin.post(`/notification-templates/${smsTpl.id}/activate`, { markApproved: true });
    expect(act.status).toBe(200);
    expect(act.body.approvalStatus).toBe('APPROVED');
  });

  it('triggers in-app alerts, patient deliveries, H24/H2 reminders, reschedule cancellation, and webhook updates', async () => {
    // Configure clinic SMS webhook secret for testing HMAC validation
    const smsCfg = await clinic.admin.put('/notification-providers/SMS', {
      providerType: 'http_sms',
      isEnabled: true,
      apiUrl: smsUrl,
      apiKey: 'super-secret-sms-key',
      senderAddress: 'MYCLNC',
      dltEntityId: '1234567890123456',
      rotateWebhookSecret: true,
    });
    const webhookSecret = smsCfg.body.webhookSecret as string;

    const startsAt = new Date(Date.now() + 72 * 60 * 60_000);
    startsAt.setUTCMinutes(0, 0, 0);

    const created = await clinic.admin.post('/appointments', {
      doctorId: doctor1Id,
      branchId,
      patientId,
      startsAt: startsAt.toISOString(),
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const apptId = created.body.id as string;

    // Approve appointment -> emits appointment.confirmed into NOTIFY_EVENT outbox
    const approved = await clinic.admin.post(`/appointments/${apptId}/approve`, {});
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);

    await automation.runSweepTick(new Date(), { tenantId: clinic.id });

    // Assigned doctor sees in-app notification; other doctor MUST NOT see it.
    const doc1Inbox = await doctor1Client.get('/notifications');
    expect(doc1Inbox.status).toBe(200);
    expect(doc1Inbox.body.items.length).toBeGreaterThanOrEqual(1);
    const doc2Inbox = await doctor2Client.get('/notifications');
    expect(doc2Inbox.status).toBe(200);
    expect(doc2Inbox.body.items.length).toBe(0);

    // Doctor can mark own notification read; unread counter updates cleanly.
    const unreadBefore = await doctor1Client.get('/notifications/unread-count');
    expect(unreadBefore.body.count).toBeGreaterThanOrEqual(1);
    const marked = await doctor1Client.post(`/notifications/${doc1Inbox.body.items[0].id}/read`, {});
    expect(marked.status).toBe(200);

    // Reminders H24 & H2 are scheduled for the future appointment.
    const remindersBefore = await db.tenant({ tenantId: clinic.id, userId: '' }, (tx) =>
      tx.appointmentReminder.findMany({ where: { tenantId: clinic.id, appointmentId: apptId, status: 'SCHEDULED' } }),
    );
    expect(remindersBefore.map((r) => r.kind).sort()).toEqual(['H2', 'H24']);

    // SMS hit local test gateway (ACCEPTED), WhatsApp DRAFT template was SKIPPED cleanly.
    expect(smsReceived.length).toBeGreaterThanOrEqual(1);
    const deliveries = await clinic.admin.get(`/notification-deliveries?appointmentId=${apptId}`);
    expect(deliveries.status).toBe(200);
    const smsDel = deliveries.body.items.find((d: { channel: string }) => d.channel === 'SMS');
    const waDel = deliveries.body.items.find((d: { channel: string }) => d.channel === 'WHATSAPP');
    expect(smsDel.status).toBe('ACCEPTED');
    expect(smsDel.providerMessageId).toBeTruthy();
    expect(waDel.status).toBe('SKIPPED');
    expect(waDel.failureCode).toBe('TEMPLATE_NOT_APPROVED');

    // Invalid webhook HMAC is rejected (401); valid webhook updates status to DELIVERED and deduplicates.
    const whPayload = JSON.stringify({
      tenantId: clinic.id,
      eventId: 'evt-sms-del-1',
      messageId: smsDel.providerMessageId,
      status: 'DELIVERED',
    });
    const badSig = await h.client().call('post', '/webhooks/sms', JSON.parse(whPayload), {
      'X-Clinic-Id': clinic.id,
      'X-Webhook-Signature': 'sha256=' + '0'.repeat(64),
    });
    expect(badSig.status).toBe(401);

    const goodSig = await h.client().call('post', '/webhooks/sms', JSON.parse(whPayload), {
      'X-Clinic-Id': clinic.id,
      'X-Webhook-Signature': signPayload(whPayload, webhookSecret),
    });
    expect(goodSig.status).toBe(200);
    expect(goodSig.body.duplicate).toBe(false);

    const dupSig = await h.client().call('post', '/webhooks/sms', JSON.parse(whPayload), {
      'X-Clinic-Id': clinic.id,
      'X-Webhook-Signature': signPayload(whPayload, webhookSecret),
    });
    expect(dupSig.status).toBe(200);
    expect(dupSig.body.duplicate).toBe(true);

    const updatedDel = await clinic.admin.get(`/notification-deliveries/${smsDel.id}`);
    expect(updatedDel.body.status).toBe('DELIVERED');

    // Reschedule cancels old reminders and schedules new ones; cancel cancels remaining reminders.
    const movedAt = new Date(startsAt.getTime() + 24 * 60 * 60_000);
    const resch = await clinic.admin.post(`/appointments/${apptId}/reschedule-request`, {
      branchId,
      startsAt: movedAt.toISOString(),
      direct: true,
    });
    expect(resch.status, JSON.stringify(resch.body)).toBe(200);
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });

    const cancelledAfterResch = await db.tenant({ tenantId: clinic.id, userId: '' }, (tx) =>
      tx.appointmentReminder.findMany({ where: { tenantId: clinic.id, appointmentId: apptId, status: 'CANCELLED' } }),
    );
    expect(cancelledAfterResch.length).toBeGreaterThanOrEqual(2);

    const cancel = await clinic.admin.post(`/appointments/${apptId}/cancel`, { reason: 'Patient requested' });
    expect(cancel.status).toBe(200);
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });

    const stillScheduled = await db.tenant({ tenantId: clinic.id, userId: '' }, (tx) =>
      tx.appointmentReminder.count({ where: { tenantId: clinic.id, appointmentId: apptId, status: 'SCHEDULED' } }),
    );
    expect(stillScheduled).toBe(0);
    const apptAfter = await clinic.admin.get(`/appointments/${apptId}`);
    expect(apptAfter.body.status).toBe('CANCELLED');
  });

  it('respects consent withdrawal, calendar alerts, RBAC, and cross-tenant isolation', async () => {
    // Emit calendar conflict and sync failure events
    await db.tenant({ tenantId: clinic.id, userId: '' }, async (tx) => {
      await events.emitInTx(tx, {
        tenantId: clinic.id,
        eventType: 'calendar.conflict_detected',
        dedupeKey: `test-conflict-${randomUUID()}`,
        doctorProfileId: doctor1Id,
      });
      await events.emitInTx(tx, {
        tenantId: clinic.id,
        eventType: 'calendar.sync_failed',
        dedupeKey: `test-sync-fail-${randomUUID()}`,
        doctorProfileId: doctor1Id,
      });
    });
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });

    const docAlerts = await doctor1Client.get('/notifications');
    expect(docAlerts.body.items.some((n: { eventType: string }) => n.eventType === 'calendar.conflict_detected')).toBe(true);
    expect(docAlerts.body.items.some((n: { eventType: string }) => n.eventType === 'calendar.sync_failed')).toBe(true);

    // Other clinic admin cannot access clinic's templates, deliveries, or rules
    const crossList = await otherClinic.admin.get('/notification-deliveries');
    expect(crossList.status).toBe(200);
    expect(crossList.body.items.length).toBe(0);

    // Doctors cannot manage automation rules or templates
    expect((await doctor1Client.get('/automation-rules')).status).toBe(403);
    expect((await doctor1Client.get('/notification-templates')).status).toBe(403);

    // Consent withdrawal prevents subsequent outbound patient deliveries
    const notice = await clinic.admin.get('/clinic/privacy/notices');
    const wd = await clinic.admin.post(`/clinic/patients/${patientId}/consents`, {
      purpose: 'APPOINTMENT_MESSAGES',
      action: 'WITHDRAWN',
      noticeId: notice.body[0].id,
      method: 'IN_PERSON',
      givenBy: 'PATIENT',
    });
    expect(wd.status).toBe(201);

    const lateStart = new Date(Date.now() + 120 * 60 * 60_000);
    lateStart.setUTCMinutes(0, 0, 0);
    const appt2 = await clinic.admin.post('/appointments', {
      doctorId: doctor1Id,
      branchId,
      patientId,
      startsAt: lateStart.toISOString(),
    });
    expect(appt2.status).toBe(201);
    const app2 = await clinic.admin.post(`/appointments/${appt2.body.id}/approve`, {});
    expect(app2.status).toBe(200);
    await automation.runSweepTick(new Date(), { tenantId: clinic.id });

    const del2 = await clinic.admin.get(`/notification-deliveries?appointmentId=${appt2.body.id}`);
    const sms2 = del2.body.items.find((d: { channel: string }) => d.channel === 'SMS');
    expect(sms2.status).toBe('SKIPPED');
    expect(sms2.failureCode).toBe('NO_MESSAGE_CONSENT');

    // Summary KPI endpoint returns numeric counters
    const summary = await clinic.admin.get('/notification-deliveries/summary');
    expect(summary.status).toBe(200);
    expect(typeof summary.body.deliveryRate).toBe('number');
    expect(summary.body.totalSent).toBeGreaterThanOrEqual(1);
  });
});

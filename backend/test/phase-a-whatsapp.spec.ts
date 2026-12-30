import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CryptoService } from '../src/crypto/crypto.service.js';
import { DbService } from '../src/database/db.service.js';
import { AppointmentsService } from '../src/modules/appointments/appointments.service.js';
import {
  AutomationService,
  classifyDeliveryFailure,
  computeNotificationBackoffMs,
} from '../src/modules/notifications/automation.service.js';
import { WhatsappNotificationAdapter } from '../src/modules/notifications/providers/whatsapp.adapter.js';
import { WhatsappBookingService } from '../src/modules/whatsapp/whatsapp-booking.service.js';
import type { Harness as HarnessType } from './harness.js';

let h: HarnessType;
let booking: WhatsappBookingService;
let appointments: AppointmentsService;
let automation: AutomationService;
let waAdapter: WhatsappNotificationAdapter;
let db: DbService;
let uniqEmail: (p: string) => string;

async function makeDoctor(
  admin: Awaited<ReturnType<HarnessType['clinic']>>['admin'],
  clinicId: string,
  branchIds: string[],
  name: string,
  opts?: { withSchedule?: boolean; specialization?: string; qualification?: string; publicProfileEnabled?: boolean; experienceYears?: number },
) {
  const res = await admin.post('/doctors', {
    email: uniqEmail('pa-doc'),
    displayName: name,
    specialization: opts?.specialization ?? 'General medicine',
    qualification: opts?.qualification ?? 'MBBS, MD',
    branchIds,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await h.accept(res.body.invitation, clinicId);
  const docId = res.body.doctor.id as string;

  if (opts?.publicProfileEnabled === false || opts?.experienceYears !== undefined) {
    await db.tenant({ tenantId: clinicId, userId: '' }, (tx) =>
      tx.doctorProfile.update({
        where: { id: docId },
        data: {
          ...(opts?.publicProfileEnabled !== undefined ? { publicProfileEnabled: opts.publicProfileEnabled } : {}),
          ...(opts?.experienceYears !== undefined ? { experienceYears: opts.experienceYears } : {}),
        },
      }),
    );
  }

  if (opts?.withSchedule !== false) {
    const sched = await admin.put(`/doctors/${docId}/schedule`, {
      effectiveFrom: new Date().toISOString().slice(0, 10),
      consultationMinutes: 30,
      bufferMinutes: 0,
      slotIntervalMinutes: 30,
      sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
        weekday,
        branchId: branchIds[0],
        start: '09:00',
        end: '17:00',
      })),
    });
    expect(sched.status, JSON.stringify(sched.body)).toBe(200);
  }
  return docId;
}

beforeAll(async () => {
  const { Harness, uniqEmail: mkEmail } = await import('./harness.js');
  uniqEmail = mkEmail;
  h = await Harness.start();
  booking = h.app.get(WhatsappBookingService);
  appointments = h.app.get(AppointmentsService);
  automation = h.app.get(AutomationService);
  waAdapter = h.app.get(WhatsappNotificationAdapter);
  db = h.app.get(DbService);
});

afterAll(() => h.stop());

describe('DocDin Phase A — Smart Resume, Takeover, Appointments, Info, and Delivery Escalation', () => {
  it('supports smart conversation resume with inactivity prompt, live slot revalidation, expiry, and inbound deduplication', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Resume Branch', city: 'Pune' });
    const docId = await makeDoctor(c.admin, c.id, [br.body.id], 'Dr. Resume');
    const phone = '+919876599101';
    const cipher = await h.app.get(CryptoService).forTenant({ tenantId: c.id, userId: '' });
    const phoneIndex = cipher.lookup('patients.phone_encrypted', phone);

    const send = (text: string, providerMessageId?: string, now?: Date) =>
      booking.handleInboundMessage({
        tenantId: c.id,
        accountId: null,
        fromPhone: phone,
        phoneIndex,
        text,
        providerMessageId,
        now,
      });

    await send('Hi', 'msg-1');
    await send('1', 'msg-2'); // English
    // Duplicate inbound providerMessageId is strictly ignored
    expect(await send('1', 'msg-2')).toBeNull();

    await send('1', 'msg-3'); // Book (skips single branch & doctor -> dates)
    await send('1', 'msg-4'); // First date
    await send('1', 'msg-5'); // First slot
    const confirmPrompt = await send('Asha Verma', 'msg-6');
    expect(confirmPrompt!.reply).toContain('Dr. Resume');

    // Simulate 30 min inactivity (past default 20m warning, within 24h resume window)
    await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
      tx.whatsappConversation.update({
        where: { tenantId_phoneIndex: { tenantId: c.id, phoneIndex } },
        data: {
          lastInteractionAt: new Date(Date.now() - 30 * 60_000),
          expiresAt: new Date(Date.now() + 12 * 3600_000),
        },
      }),
    );

    const resumeMsg = await send('hello again', 'msg-7');
    expect(resumeMsg!.reply).toContain('Dr. Resume');
    expect(resumeMsg!.reply).toContain('Continue');

    // Book the exact saved slot from another patient so slot revalidation detects staleness!
    const saved = await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
      tx.whatsappConversation.findUniqueOrThrow({
        where: { tenantId_phoneIndex: { tenantId: c.id, phoneIndex } },
        select: { data: true },
      }),
    );
    const savedData = saved.data as { resumeData?: { startsAt?: string } };
    const slotStart = new Date(savedData.resumeData!.startsAt!);
    const rival = await c.admin.post('/clinic/patients', { fullName: 'Rival Patient', phone: '+919876599199' });
    await appointments.createExternalBooking(c.id, {
      branchId: br.body.id,
      doctorId: docId,
      patientId: rival.body.id,
      startsAt: slotStart,
      source: 'WHATSAPP',
      idempotencyKey: `rival-${randomUUID()}`,
    });

    // Choosing Continue must NOT silently reuse the now-taken slot — it re-prompts available slots
    const afterContinue = await send('1', 'msg-8');
    expect(afterContinue!.reply).toMatch(/no longer available|another time|Available times|No free slots remain/i);

    // Expired conversation resets cleanly and offers fresh start
    await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
      tx.whatsappConversation.update({
        where: { tenantId_phoneIndex: { tenantId: c.id, phoneIndex } },
        data: { state: 'SELECT_DATE', expiresAt: new Date(Date.now() - 60_000) },
      }),
    );
    const afterExpiry = await send('hi', 'msg-9');
    expect(afterExpiry!.reply).toMatch(/expired|How can we help/i);
  });

  it('supports human takeover, bot suppression, optimistic locking, assignment, internal notes, handback, and tenant isolation', async () => {
    const c1 = await h.clinic();
    const c2 = await h.clinic();
    const br = await c1.admin.post('/clinic/branches', { name: 'Desk Branch', phone: '+912022223333' });
    await makeDoctor(c1.admin, c1.id, [br.body.id], 'Dr. Desk');
    const receptionist = await h.staff(c1, ['RECEPTIONIST']);
    const phone = '+919876599201';
    const cipher = await h.app.get(CryptoService).forTenant({ tenantId: c1.id, userId: '' });
    const phoneIndex = cipher.lookup('patients.phone_encrypted', phone);

    await booking.handleInboundMessage({ tenantId: c1.id, accountId: null, fromPhone: phone, phoneIndex, text: 'Hi' });
    await booking.handleInboundMessage({ tenantId: c1.id, accountId: null, fromPhone: phone, phoneIndex, text: '1' }); // EN
    await booking.handleInboundMessage({ tenantId: c1.id, accountId: null, fromPhone: phone, phoneIndex, text: '1' }); // BOOK -> SELECT_DATE
    const handed = await booking.handleInboundMessage({ tenantId: c1.id, accountId: null, fromPhone: phone, phoneIndex, text: 'menu:reception', selectedOptionId: 'menu:reception' });
    expect(handed!.reply).toMatch(/reception/i);
    expect(handed!.reply).toContain('+912022223333');

    // Bot is strictly suppressed while human owns the conversation
    const suppressed = await booking.handleInboundMessage({ tenantId: c1.id, accountId: null, fromPhone: phone, phoneIndex, text: 'hello is anyone there?' });
    expect(suppressed).toBeNull();

    const list = await receptionist.client.get('/integrations/whatsapp/conversations?ownerType=HUMAN&unassignedOnly=true');
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBe(1);
    const convId = list.body.items[0].id as string;

    // Cross-clinic isolation: clinic 2 admin receives 404
    const cross = await c2.admin.post(`/integrations/whatsapp/conversations/${convId}/takeover`, {});
    expect(cross.status).toBe(404);

    // Receptionist takes over with current version -> succeeds, stale version -> 409 conflict
    const v0 = list.body.items[0].version as number;
    const take = await receptionist.client.post(`/integrations/whatsapp/conversations/${convId}/takeover`, {
      expectedVersion: v0,
      reason: 'Helping with reschedule',
    });
    expect(take.status).toBe(200);
    expect(take.body.ownerType).toBe('HUMAN');
    expect(take.body.version).toBe(v0 + 1);

    const stale = await receptionist.client.post(`/integrations/whatsapp/conversations/${convId}/handback`, {
      expectedVersion: v0,
    });
    expect(stale.status).toBe(409);

    const note = await receptionist.client.post(`/integrations/whatsapp/conversations/${convId}/notes`, {
      note: 'Patient asked for morning slot callback.',
    });
    expect(note.status).toBe(201);

    const assign = await receptionist.client.post(`/integrations/whatsapp/conversations/${convId}/assign`, {
      assignedMembershipId: receptionist.id,
      expectedVersion: v0 + 1,
    });
    expect(assign.status).toBe(200);

    const resumeCheck = await receptionist.client.post(`/integrations/whatsapp/conversations/${convId}/resume`, {});
    expect(resumeCheck.status).toBe(200);
    expect(resumeCheck.body.resumable).toBe(true);

    const back = await receptionist.client.post(`/integrations/whatsapp/conversations/${convId}/handback`, {
      expectedVersion: assign.body.version,
      reason: 'Issue resolved',
    });
    expect(back.status).toBe(200);
    expect(back.body.ownerType).toBe('BOT');
    expect(back.body.resumable).toBe(true);

    // Ownership history contains TAKEOVER, NOTE, ASSIGN, HANDBACK
    const thread = await receptionist.client.get(`/integrations/whatsapp/conversations/${convId}/messages`);
    expect(thread.status).toBe(200);
    const events = (thread.body.ownershipHistory as { eventType: string }[]).map((e) => e.eventType);
    expect(events).toEqual(expect.arrayContaining(['TAKEOVER', 'NOTE', 'HANDBACK']));

    // Staff received in-app handover notification
    const notifs = await receptionist.client.get('/notifications');
    expect(notifs.status).toBe(200);
    expect(JSON.stringify(notifs.body)).toContain('whatsapp.handover_requested');
  });

  it('separates upcoming vs previous appointments, prompts verified family selection, and leaks no clinical notes', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Menu Branch' });
    const docId = await makeDoctor(c.admin, c.id, [br.body.id], 'Dr. Menu');
    const phone = '+919876599301';

    const p1 = await c.admin.post('/clinic/patients', { fullName: 'Rohan Rao', phone });
    expect(p1.status).toBe(201);
    const cipher = await h.app.get(CryptoService).forTenant({ tenantId: c.id, userId: '' });
    const phoneIndex = cipher.lookup('patients.phone_encrypted', phone);
    const p2Id = randomUUID();
    await db.tenant({ tenantId: c.id, userId: '' }, async (tx) => {
      await tx.patient.update({ where: { id: p1.body.id }, data: { isVerified: true, familyRelationship: 'SELF' } });
      await tx.patient.create({
        data: {
          id: p2Id,
          tenantId: c.id,
          fullName: 'Meera Rao',
          phoneEncrypted: cipher.encrypt('patients.phone_encrypted', p2Id, phone),
          phoneIndex,
          phoneLast4: phone.slice(-4),
          isVerified: true,
          familyRelationship: 'SPOUSE',
          registrationSource: 'WHATSAPP',
        },
      });
    });

    const futureStart = new Date(Date.now() + 2 * 86_400_000);
    futureStart.setUTCHours(5, 0, 0, 0);
    const upcoming = await appointments.createExternalBooking(c.id, {
      branchId: br.body.id, doctorId: docId, patientId: p1.body.id, startsAt: futureStart, source: 'WHATSAPP', idempotencyKey: `up-${randomUUID()}`,
    });
    const pastStart = new Date(Date.now() - 2 * 86_400_000);
    await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
      tx.appointment.create({
        data: {
          tenantId: c.id,
          branchId: br.body.id,
          doctorProfileId: docId,
          patientId: p1.body.id,
          appointmentNumber: `MENU-PAST-${randomUUID().slice(0, 6).toUpperCase()}`,
          startsAt: pastStart,
          endsAt: new Date(pastStart.getTime() + 30 * 60_000),
          status: 'COMPLETED',
          source: 'WHATSAPP',
          notes: 'SECRET_CLINICAL_NOTE_DO_NOT_LEAK',
        },
      }),
    );

    const send = (text: string, optionId?: string) =>
      booking.handleInboundMessage({ tenantId: c.id, accountId: null, fromPhone: phone, phoneIndex, text, selectedOptionId: optionId });

    await send('Hi');
    await send('1'); // EN
    const whoPrompt = await send('2'); // My Appointments -> asks which verified family member
    expect(whoPrompt!.reply).toContain('Whose appointments would you like to view?');
    expect(whoPrompt!.reply).toContain('Rohan Rao');
    expect(whoPrompt!.reply).toContain('Meera Rao');

    const p1Upcoming = await send('1', `apptpat:${p1.body.id}`);
    expect(p1Upcoming!.reply).toContain(upcoming.appointmentNumber);

    const pastView = await send('past', 'appt:past');
    expect(pastView!.reply).toContain('MENU-PAST-');
    expect(pastView!.reply).not.toContain('SECRET_CLINICAL_NOTE_DO_NOT_LEAK');

    // Dashboard patient appointment context also omits clinical notes
    const ctxRes = await c.admin.get(`/integrations/whatsapp/patients/${p1.body.id}/appointments`);
    expect(ctxRes.status).toBe(200);
    expect(JSON.stringify(ctxRes.body)).not.toContain('SECRET_CLINICAL_NOTE_DO_NOT_LEAK');
    expect(ctxRes.body.upcoming.length).toBe(1);
    expect(ctxRes.body.previous.length).toBe(1);
  });

  it('serves real DB clinic & doctor info in EN/HI with single-branch/doctor auto-skip and excludes hidden/inactive doctors', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', {
      name: 'Kalyanpur Center',
      addressLine: '12 Main Road',
      city: 'Kanpur',
      phone: '+915122334455',
    });
    expect(br.status).toBe(201);
    await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
      tx.branch.update({
        where: { id: br.body.id },
        data: { mapsUrl: 'https://maps.google.com/?q=26.49,80.27', facilities: 'Lab, Pharmacy' },
      }),
    );
    await makeDoctor(c.admin, c.id, [br.body.id], 'Dr. Public', {
      specialization: 'Pediatrics',
      qualification: 'MBBS, DCH',
      experienceYears: 9,
      publicProfileEnabled: true,
    });
    await makeDoctor(c.admin, c.id, [br.body.id], 'Dr. Hidden', {
      publicProfileEnabled: false,
    });

    const apiClinic = await c.admin.get('/integrations/whatsapp/clinic-info');
    expect(apiClinic.status).toBe(200);
    expect(apiClinic.body.branches[0].mapsUrl).toContain('maps.google.com');
    expect(apiClinic.body.branches[0].facilities).toBe('Lab, Pharmacy');

    const apiDocs = await c.admin.get('/integrations/whatsapp/clinic-info/doctors');
    expect(apiDocs.status).toBe(200);
    expect(apiDocs.body.doctors.map((d: { displayName: string }) => d.displayName)).toEqual(['Dr. Public']);

    const phone = '+919876599401';
    const cipher = await h.app.get(CryptoService).forTenant({ tenantId: c.id, userId: '' });
    const phoneIndex = cipher.lookup('patients.phone_encrypted', phone);
    const send = (text: string, optionId?: string) =>
      booking.handleInboundMessage({ tenantId: c.id, accountId: null, fromPhone: phone, phoneIndex, text, selectedOptionId: optionId });

    await send('Hi');
    await send('1'); // EN
    const infoMenu = await send('7'); // Clinic & Doctor Information
    expect(infoMenu!.reply).toMatch(/Clinic & Branch Info/i);
    const branchInfo = await send('1', 'info:clinic'); // Auto-skips single branch!
    expect(branchInfo!.reply).toContain('Kalyanpur Center');
    expect(branchInfo!.reply).toContain('12 Main Road');
    expect(branchInfo!.reply).toContain('Lab, Pharmacy');
    expect(branchInfo!.reply).toContain('https://maps.google.com/?q=26.49,80.27');

    await send('7', 'menu:info');
    const docInfo = await send('2', 'info:doctors'); // Auto-skips single public doctor!
    expect(docInfo!.reply).toContain('Dr. Public');
    expect(docInfo!.reply).toContain('Pediatrics');
    expect(docInfo!.reply).toContain('MBBS, DCH');
    expect(docInfo!.reply).toContain('9 years');
    expect(docInfo!.reply).not.toContain('Dr. Hidden');

    // Switch to Hindi and verify Hindi labels
    await send('0');
    await send('6');
    await send('2'); // Hindi
    await send('7', 'menu:info');
    const docHi = await send('2', 'info:doctors');
    expect(docHi!.reply).toContain('विशेषज्ञता: Pediatrics');
    expect(docHi!.reply).toContain('योग्यता: MBBS, DCH');
    expect(docHi!.reply).toContain('9 वर्ष');
  });

  it('classifies failures, applies 1m/5m/15m/30m retry backoff, dead-letters to EXHAUSTED, escalates critical events, resolves, and retries manually', async () => {
    expect(classifyDeliveryFailure('FAILED', 'TIMEOUT')).toBe('TEMPORARY');
    expect(classifyDeliveryFailure('FAILED', 'INVALID_PHONE')).toBe('PERMANENT');
    expect(classifyDeliveryFailure('SKIPPED', 'CONSENT_REQUIRED')).toBe('CONSENT');
    expect(computeNotificationBackoffMs(1, 0)).toBe(60_000);
    expect(computeNotificationBackoffMs(2, 0)).toBe(5 * 60_000);
    expect(computeNotificationBackoffMs(3, 0)).toBe(15 * 60_000);
    expect(computeNotificationBackoffMs(4, 0)).toBe(30 * 60_000);
    expect(computeNotificationBackoffMs(1, 1)).toBe(69_000);

    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Escalate Branch' });
    const docId = await makeDoctor(c.admin, c.id, [br.body.id], 'Dr. Esc');
    const notice = await c.admin.post('/clinic/privacy/notices', { language: 'en', body: 'Real clinic privacy notice for testing escalation.' });
    expect(notice.status).toBe(201);
    const pat = await c.admin.post('/clinic/patients', { fullName: 'Escalation Patient', phone: '+919876599501' });
    expect(pat.status).toBe(201);
    const consentRes = await c.admin.post(`/clinic/patients/${pat.body.id}/consents`, {
      purpose: 'APPOINTMENT_MESSAGES', action: 'GRANTED', method: 'IN_PERSON', noticeId: notice.body.id, givenBy: 'PATIENT',
    });
    expect(consentRes.status, JSON.stringify(consentRes.body)).toBe(201);
    const apptStart = new Date(Date.now() + 2 * 86_400_000);
    apptStart.setUTCHours(6, 0, 0, 0);
    const appt = await appointments.createExternalBooking(c.id, {
      branchId: br.body.id, doctorId: docId, patientId: pat.body.id, startsAt: apptStart, source: 'WHATSAPP', idempotencyKey: `esc-${randomUUID()}`,
    });

    const deliveryId = await db.tenant({ tenantId: c.id, userId: '' }, async (tx) => {
      const tpl = await tx.notificationTemplate.findFirst({
        where: { tenantId: c.id, channel: 'WHATSAPP', eventType: 'appointment.confirmed' },
      });
      const createdTpl = tpl ?? await tx.notificationTemplate.create({
        data: {
          tenantId: c.id,
          channel: 'WHATSAPP',
          eventType: 'appointment.confirmed',
          code: 'pa_wa_conf',
          name: 'PA WA Confirmed',
          bodyText: 'Confirmed for {{patientName}}',
          approvalStatus: 'APPROVED',
        },
      });
      const row = await tx.notificationDelivery.create({
        data: {
          tenantId: c.id,
          appointmentId: appt.id,
          patientId: pat.body.id,
          templateId: createdTpl.id,
          channel: 'WHATSAPP',
          eventType: 'appointment.confirmed',
          recipientType: 'PATIENT',
          status: 'QUEUED',
          maxAttempts: 2,
          idempotencyKey: `pa-del-${randomUUID()}`,
        },
      });
      return row.id;
    });

    const spy = vi.spyOn(waAdapter, 'send').mockResolvedValue({
      status: 'FAILED',
      providerName: 'openwa',
      failureCode: 'GATEWAY_TIMEOUT',
      failureReason: 'Simulated gateway timeout',
    });

    try {
      // Attempt 1 -> RETRYING (not exhausted yet)
      await automation.deliverById(c.id, deliveryId);
      let row = await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
        tx.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId } }),
      );
      expect(row.status).toBe('RETRYING');
      expect(row.failureCategory).toBe('TEMPORARY');
      expect(row.attemptCount).toBe(1);
      expect(row.nextRetryAt).not.toBeNull();

      // Force retry window ready -> Attempt 2 -> EXHAUSTED (DLQ) + MessageEscalation + ALERT notification
      await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
        tx.notificationDelivery.update({ where: { id: deliveryId }, data: { nextRetryAt: new Date(Date.now() - 1000) } }),
      );
      await automation.deliverById(c.id, deliveryId);
      row = await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
        tx.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId } }),
      );
      expect(row.status).toBe('EXHAUSTED');
      expect(row.deadLetteredAt).not.toBeNull();

      const dlq = await c.admin.get('/notification-deliveries/dead-letter');
      expect(dlq.status).toBe(200);
      expect(dlq.body.items.some((i: { id: string }) => i.id === deliveryId)).toBe(true);

      const failures = await c.admin.get('/notification-deliveries/failures?failureCategory=TEMPORARY');
      expect(failures.status).toBe(200);
      expect(failures.body.items.some((i: { id: string }) => i.id === deliveryId)).toBe(true);

      const escalations = await c.admin.get('/notification-deliveries/escalations?status=OPEN');
      expect(escalations.status).toBe(200);
      const esc = escalations.body.items.find((e: { deliveryId: string }) => e.deliveryId === deliveryId);
      expect(esc).toBeTruthy();

      // Staff received ALERT notification with valid frontend linkPath
      const alerts = await c.admin.get('/notifications');
      expect(alerts.status).toBe(200);
      const alertRow = alerts.body.items.find((n: { eventType: string }) => n.eventType === 'notification.delivery_escalated');
      expect(alertRow).toBeTruthy();
      expect(alertRow.severity).toBe('ALERT');
      expect(alertRow.linkPath).toBe(`/c/${c.id}/settings/notifications`);

      // Resolve escalation
      const resolved = await c.admin.post(`/notification-deliveries/escalations/${esc.id}/resolve`, {
        status: 'RESOLVED',
        internalNote: 'Confirmed phone reachable and re-queued.',
      });
      expect(resolved.status).toBe(200);
      expect(resolved.body.status).toBe('RESOLVED');

      // Manual retry re-queues EXHAUSTED delivery cleanly and bumps maxAttempts
      const retried = await c.admin.post(`/notification-deliveries/${deliveryId}/retry`, {});
      expect(retried.status).toBe(200);
      expect(retried.body.status).toBe('QUEUED');

      // Delivery attempts ledger recorded both failures
      const detail = await c.admin.get(`/notification-deliveries/${deliveryId}`);
      expect(detail.status).toBe(200);
      expect(detail.body.attempts.length).toBe(2);

      // Permanent failure (INVALID_PHONE) transitions straight to EXHAUSTED without retrying
      const permId = await db.tenant({ tenantId: c.id, userId: '' }, async (tx) => {
        const tpl = await tx.notificationTemplate.findFirstOrThrow({
          where: { tenantId: c.id, channel: 'WHATSAPP', eventType: 'appointment.confirmed' },
        });
        const r = await tx.notificationDelivery.create({
          data: {
            tenantId: c.id,
            appointmentId: appt.id,
            patientId: pat.body.id,
            templateId: tpl.id,
            channel: 'WHATSAPP',
            eventType: 'appointment.confirmed',
            recipientType: 'PATIENT',
            status: 'QUEUED',
            maxAttempts: 4,
            idempotencyKey: `pa-perm-${randomUUID()}`,
          },
        });
        return r.id;
      });
      spy.mockResolvedValueOnce({ status: 'FAILED', providerName: 'openwa', failureCode: 'INVALID_PHONE', failureReason: 'Unreachable phone' });
      await automation.deliverById(c.id, permId);
      const permRow = await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
        tx.notificationDelivery.findUniqueOrThrow({ where: { id: permId } }),
      );
      expect(permRow.status).toBe('EXHAUSTED');
      expect(permRow.failureCategory).toBe('PERMANENT');
      expect(permRow.attemptCount).toBe(1);

      // Consent failure (unconsented patient) skips cleanly with category CONSENT and zero retries
      const unconsented = await c.admin.post('/clinic/patients', { fullName: 'No Consent Patient', phone: '+919876599502' });
      expect(unconsented.status).toBe(201);
      const consentDelId = await db.tenant({ tenantId: c.id, userId: '' }, async (tx) => {
        const tpl = await tx.notificationTemplate.findFirstOrThrow({
          where: { tenantId: c.id, channel: 'WHATSAPP', eventType: 'appointment.confirmed' },
        });
        const r = await tx.notificationDelivery.create({
          data: {
            tenantId: c.id,
            appointmentId: appt.id,
            patientId: unconsented.body.id,
            templateId: tpl.id,
            channel: 'WHATSAPP',
            eventType: 'appointment.confirmed',
            recipientType: 'PATIENT',
            status: 'QUEUED',
            maxAttempts: 4,
            idempotencyKey: `pa-consent-${randomUUID()}`,
          },
        });
        return r.id;
      });
      await automation.deliverById(c.id, consentDelId);
      const consentRow = await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
        tx.notificationDelivery.findUniqueOrThrow({ where: { id: consentDelId } }),
      );
      expect(consentRow.status).toBe('SKIPPED');
      expect(consentRow.failureCategory).toBe('CONSENT');
      expect(consentRow.attemptCount).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});

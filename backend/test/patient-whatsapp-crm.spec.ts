import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CryptoService } from '../src/crypto/crypto.service.js';
import { DbService } from '../src/database/db.service.js';
import { PatientsService } from '../src/modules/privacy/patients.service.js';
import { WhatsappBookingService } from '../src/modules/whatsapp/whatsapp-booking.service.js';
import { WhatsappMessageService } from '../src/modules/whatsapp/services/whatsapp-message.service.js';
import type { ClinicFixture, Harness as HarnessType } from './harness.js';

let h: HarnessType;
let clinicA: ClinicFixture;
let clinicB: ClinicFixture;

beforeAll(async () => {
  const { Harness } = await import('./harness.js');
  h = await Harness.start();
  clinicA = await h.clinic();
  clinicB = await h.clinic();
});

afterAll(async () => {
  await h.stop();
});

describe('Automatic WhatsApp patient registration, CRM 360, inbox, and analytics', () => {
  it('registers WhatsApp patients as unverified, reuses existing records, prevents concurrent duplicates, and isolates clinics', async () => {
    const patientsSvc = h.app.get(PatientsService);
    const cryptoSvc = h.app.get(CryptoService);
    const db = h.app.get(DbService);
    const phone = '+919811100001';

    const cipherA = await cryptoSvc.forTenant({ tenantId: clinicA.id, userId: '' });
    const cipherB = await cryptoSvc.forTenant({ tenantId: clinicB.id, userId: '' });
    const phoneIndexA = cipherA.lookup('patients.phone_encrypted', phone);
    const phoneIndexB = cipherB.lookup('patients.phone_encrypted', phone);
    expect(phoneIndexA).not.toBe(phoneIndexB);

    // Concurrent calls for the same number in Clinic A must create exactly ONE patient.
    const [r1, r2] = await Promise.all([
      db.tenant({ tenantId: clinicA.id, userId: '' }, (tx) =>
        patientsSvc.findOrCreateFromWhatsapp({
          tx, tenantId: clinicA.id, cipher: cipherA, fromPhone: phone, phoneIndex: phoneIndexA, fullName: 'Synthetic Concurrent A',
        }),
      ),
      db.tenant({ tenantId: clinicA.id, userId: '' }, (tx) =>
        patientsSvc.findOrCreateFromWhatsapp({
          tx, tenantId: clinicA.id, cipher: cipherA, fromPhone: phone, phoneIndex: phoneIndexA, fullName: 'Synthetic Concurrent B',
        }),
      ),
    ]);
    expect(r1.patientId).toBe(r2.patientId);
    expect([r1.created, r2.created].filter(Boolean)).toHaveLength(1);

    // Reusing existing patient must NOT overwrite fullName.
    const reused = await db.tenant({ tenantId: clinicA.id, userId: '' }, (tx) =>
      patientsSvc.findOrCreateFromWhatsapp({
        tx, tenantId: clinicA.id, cipher: cipherA, fromPhone: phone, phoneIndex: phoneIndexA, fullName: 'Attempted Overwrite Name',
      }),
    );
    expect(reused.created).toBe(false);
    expect(reused.patientId).toBe(r1.patientId);

    // Same phone in Clinic B creates an isolated separate patient record.
    const otherClinicPat = await db.tenant({ tenantId: clinicB.id, userId: '' }, (tx) =>
      patientsSvc.findOrCreateFromWhatsapp({
        tx, tenantId: clinicB.id, cipher: cipherB, fromPhone: phone, phoneIndex: phoneIndexB, fullName: 'Synthetic Clinic B Patient',
      }),
    );
    expect(otherClinicPat.created).toBe(true);
    expect(otherClinicPat.patientId).not.toBe(r1.patientId);

    // Verify encrypted DB storage & unverified WHATSAPP metadata.
    const { rows: [raw] } = await h.owner.query(
      'SELECT full_name, phone_encrypted, phone_index, phone_last4, registration_source, is_verified FROM patients WHERE id = $1',
      [r1.patientId],
    );
    expect(Buffer.from(raw.phone_encrypted).toString('latin1')).not.toContain('9811100001');
    expect(raw.phone_index).toMatch(/^[0-9a-f]{64}$/);
    expect(raw.phone_last4).toBe('0001');
    expect(raw.registration_source).toBe('WHATSAPP');
    expect(raw.is_verified).toBe(false);
    expect(raw.full_name).not.toBe('Attempted Overwrite Name');

    // Invalid phone and missing/short name are rejected cleanly.
    await expect(
      db.tenant({ tenantId: clinicA.id, userId: '' }, (tx) =>
        patientsSvc.findOrCreateFromWhatsapp({
          tx, tenantId: clinicA.id, cipher: cipherA, fromPhone: 'not-a-phone', phoneIndex: '0'.repeat(64), fullName: 'Valid Name',
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_PHONE' });

    await expect(
      db.tenant({ tenantId: clinicA.id, userId: '' }, (tx) =>
        patientsSvc.findOrCreateFromWhatsapp({
          tx, tenantId: clinicA.id, cipher: cipherA, fromPhone: '+919811100009', phoneIndex: cipherA.lookup('patients.phone_encrypted', '+919811100009'), fullName: 'A',
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_NAME' });

    // Shared family phone allowed via manual creation only with explicit flag.
    const dupBlocked = await clinicA.admin.post('/clinic/patients', { fullName: 'Family Member', phone });
    expect(dupBlocked.status).toBe(409);
    const familyAllowed = await clinicA.admin.post('/clinic/patients', {
      fullName: 'Family Member', phone, allowDuplicatePhone: true, internalNotes: 'Shares household phone',
    });
    expect(familyAllowed.status).toBe(201);
    expect(familyAllowed.body.registrationSource).toBe('MANUAL');
    expect(familyAllowed.body.isVerified).toBe(true);
    expect(familyAllowed.body.internalNotes).toBe('Shares household phone');
  });

  it('supports Patient list filters, blind-index search, verification toggle, Patient 360, inbox, and role-scoped analytics', async () => {
    const receptionist = (await h.staff(clinicA, ['RECEPTIONIST'])).client;
    const doctor = (await h.staff(clinicA, ['DOCTOR'])).client;

    const branchRes = await clinicA.admin.post('/clinic/branches', { name: 'CRM Branch' });
    expect(branchRes.status).toBe(201);
    const branchId = branchRes.body.id as string;

    const docRes = await clinicA.admin.post('/doctors', {
      email: `crmdoc-${randomUUID().slice(0, 6)}@example.com`,
      displayName: 'Dr. CRM Test',
      specialization: 'General Medicine',
      consultationMinutes: 30,
      bufferMinutes: 0,
      branchIds: [branchId],
    });
    expect(docRes.status).toBe(201);
    const doctorId = docRes.body.doctor.id as string;
    await h.owner.query("UPDATE memberships SET status = 'ACTIVE', joined_at = now() WHERE id = $1", [docRes.body.doctor.membershipId]);
    await clinicA.admin.put(`/doctors/${doctorId}/schedule`, {
      effectiveFrom: new Date().toISOString().slice(0, 10),
      consultationMinutes: 30,
      bufferMinutes: 0,
      slotIntervalMinutes: 30,
      sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, branchId, start: '09:00', end: '17:00' })),
    });

    // End-to-end booking with zero privacy notices -> unverified WHATSAPP patient linked to appointment.
    const phone = '+919822200002';
    const cipher = await h.app.get(CryptoService).forTenant({ tenantId: clinicA.id, userId: '' });
    const phoneIndex = cipher.lookup('patients.phone_encrypted', phone);
    const booking = h.app.get(WhatsappBookingService);
    const msgSvc = h.app.get(WhatsappMessageService);

    await h.app.get(DbService).tenant({ tenantId: clinicA.id, userId: '' }, async (tx) => {
      const thread = await msgSvc.upsertConversationThread(tx, {
        tenantId: clinicA.id, accountId: null, patientId: null, phoneIndex, phone, cipher,
        direction: 'INBOUND', preview: 'Hi there', incrementUnread: true,
      });
      const msgId = randomUUID();
      await tx.whatsappMessage.create({
        data: {
          id: msgId,
          tenantId: clinicA.id,
          conversationId: thread.id,
          direction: 'INBOUND',
          messageType: 'TEXT',
          phoneIndex,
          phoneLast4: '0002',
          summary: 'Command: HELP',
          bodyEncrypted: cipher.encrypt('whatsapp_messages.body_encrypted', msgId, 'Secret hello from patient'),
          isRead: false,
          status: 'DELIVERED',
        },
      });
    });

    const send = (text: string) => booking.handleInboundMessage({
      tenantId: clinicA.id, accountId: null, fromPhone: phone, phoneIndex, text,
    });
    await send('Hi');
    await send('1'); // language -> English
    await send('1'); // book -> auto-selects single branch & single doctor -> dates
    await send('1'); // date
    await send('1'); // slot
    await send('WhatsApp New Patient');
    const booked = await send('CONFIRM');
    expect(booked?.appointmentId).toBeTruthy();
    expect(booked?.reply).toContain('Automated approval updates and WhatsApp reminders are paused');
    const patientId = booked!.patientId!;

    // Message body stored encrypted (no plaintext in DB).
    const { rows: [rawMsg] } = await h.owner.query(
      'SELECT body_encrypted FROM whatsapp_messages WHERE tenant_id = $1 AND phone_last4 = $2 AND body_encrypted IS NOT NULL LIMIT 1',
      [clinicA.id, '0002'],
    );
    expect(Buffer.from(rawMsg.body_encrypted).toString('latin1')).not.toContain('Secret hello');

    // Patient list filters & masked phone.
    const waList = await clinicA.admin.get('/clinic/patients?registrationSource=WHATSAPP&isVerified=false');
    expect(waList.status).toBe(200);
    const entry = waList.body.items.find((p: { id: string }) => p.id === patientId);
    expect(entry).toBeTruthy();
    expect(entry.phone).toBe('••••0002');
    expect(entry.totalAppointments).toBe(1);
    expect(entry.lastAppointmentAt).toBeTruthy();
    expect(entry.internalNotes).toBeUndefined();

    // Blind-index exact phone lookup finds the patient.
    const lookup = await clinicA.admin.get('/clinic/patients?phone=%2B919822200002');
    expect(lookup.status).toBe(200);
    expect(lookup.body.items.some((p: { id: string }) => p.id === patientId)).toBe(true);

    // Patient 360° profile reports missing privacy notice & appointment stats.
    const detail = await clinicA.admin.get(`/clinic/patients/${patientId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.hasPublishedPrivacyNotice).toBe(false);
    expect(detail.body.registrationSource).toBe('WHATSAPP');
    expect(detail.body.isVerified).toBe(false);
    expect(detail.body.appointmentStats.total).toBe(1);

    // Verify identity RBAC: doctor forbidden (403), receptionist allowed (200).
    expect((await doctor.post(`/clinic/patients/${patientId}/verify`, { verified: true })).status).toBe(403);
    const verified = await receptionist.post(`/clinic/patients/${patientId}/verify`, { verified: true });
    expect(verified.status).toBe(200);
    expect(verified.body.isVerified).toBe(true);

    // Cross-tenant isolation.
    expect((await clinicB.admin.get(`/clinic/patients/${patientId}`)).status).toBe(404);
    expect((await clinicB.admin.get(`/clinic/patients/${patientId}/communications`)).status).toBe(404);

    // Patient communications shows decrypted WhatsApp history for authorized staff.
    const comms = await clinicA.admin.get(`/clinic/patients/${patientId}/communications`);
    expect(comms.status).toBe(200);
    expect(comms.body.whatsapp.items.some((m: { body: string | null }) => m.body === 'Secret hello from patient')).toBe(true);

    // Inbox RBAC, unread count clear, handover pause & assignment.
    expect((await doctor.get('/integrations/whatsapp/conversations')).status).toBe(403);
    const convs = await receptionist.get('/integrations/whatsapp/conversations?unreadOnly=true');
    expect(convs.status).toBe(200);
    const conv = convs.body.items.find((c: { patientId: string | null }) => c.patientId === patientId);
    expect(conv).toBeTruthy();
    expect(conv.unreadCount).toBeGreaterThanOrEqual(1);

    const thread = await receptionist.get(`/integrations/whatsapp/conversations/${conv.id}/messages`);
    expect(thread.status).toBe(200);
    expect(thread.body.conversation.unreadCount).toBe(0);
    expect(thread.body.messages.some((m: { body: string | null }) => m.body === 'Secret hello from patient')).toBe(true);

    const handover = await receptionist.patch(`/integrations/whatsapp/conversations/${conv.id}`, {
      status: 'HANDED_OVER',
      automationPaused: true,
    });
    expect(handover.status).toBe(200);
    expect(handover.body.automationPaused).toBe(true);

    // Tenant-scoped analytics: admin sees full patient & doctor distribution; pure doctor has patients=null.
    const adminAnalytics = await clinicA.admin.get('/clinic/analytics');
    expect(adminAnalytics.status).toBe(200);
    expect(adminAnalytics.body.patients.whatsapp).toBeGreaterThanOrEqual(2);
    expect(adminAnalytics.body.patients.verified).toBeGreaterThanOrEqual(1);
    expect(adminAnalytics.body.appointments.total).toBeGreaterThanOrEqual(1);
    expect(adminAnalytics.body.bySource.some((s: { source: string; count: number }) => s.source === 'WHATSAPP' && s.count >= 1)).toBe(true);

    const docAnalytics = await doctor.get('/clinic/analytics');
    expect(docAnalytics.status).toBe(200);
    expect(docAnalytics.body.patients).toBeNull();
    expect(docAnalytics.body.byDoctor).toHaveLength(0);
  });
});

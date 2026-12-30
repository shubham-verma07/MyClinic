import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CryptoService } from '../src/crypto/crypto.service.js';
import { AppointmentsService } from '../src/modules/appointments/appointments.service.js';
import { WhatsappBookingService } from '../src/modules/whatsapp/whatsapp-booking.service.js';
import type { ClinicFixture, Client, Harness as HarnessType } from './harness.js';

let h: HarnessType;
let booking: WhatsappBookingService;
let appointments: AppointmentsService;
let clinic: ClinicFixture;
let otherClinic: ClinicFixture;
let branchId: string;
let doctorId: string;
let doctorClient: Client;
let uniqEmail: (p: string) => string;

beforeAll(async () => {
  const { Harness, uniqEmail: mkEmail } = await import('./harness.js');
  uniqEmail = mkEmail;
  h = await Harness.start();
  booking = h.app.get(WhatsappBookingService);
  appointments = h.app.get(AppointmentsService);
  clinic = await h.clinic();
  otherClinic = await h.clinic();

  await clinic.admin.patch('/clinic/profile', { name: 'Sunrise Family Clinic', phone: '+919999911122' });
  const br = await clinic.admin.post('/clinic/branches', { name: 'Rawatpur', city: 'Kanpur', phone: '+919999911133' });
  expect(br.status).toBe(201);
  branchId = br.body.id;

  const doc = await clinic.admin.post('/doctors', {
    email: uniqEmail('fam-doc'),
    displayName: 'Dr. Asha Kulkarni',
    specialization: 'Family Medicine',
    branchIds: [branchId],
  });
  expect(doc.status).toBe(201);
  doctorId = doc.body.doctor.id;
  doctorClient = await h.accept(doc.body.invitation, clinic.id);

  const sched = await clinic.admin.put(`/doctors/${doctorId}/schedule`, {
    effectiveFrom: new Date().toISOString().slice(0, 10),
    consultationMinutes: 30,
    bufferMinutes: 0,
    slotIntervalMinutes: 30,
    sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
      weekday,
      branchId,
      start: '09:00',
      end: '17:00',
    })),
  });
  expect(sched.status, JSON.stringify(sched.body)).toBe(200);

  // Publish a real test privacy notice for this clinic fixture
  const notice = await clinic.admin.post('/clinic/privacy/notices', {
    language: 'en',
    body: 'Synthetic test privacy notice for family booking verification.',
  });
  expect(notice.status).toBe(201);
});

afterAll(() => h.stop());

describe('WhatsApp family-member appointments, patient suggestions & duplicate prevention', () => {
  it('enforces self/family selection, verified patient suggestions, per-patient duplicate blocking, disambiguation, RBAC & reassign audit', async () => {
    const phone = '+919876500111';
    const cipher = await h.app.get(CryptoService).forTenant({ tenantId: clinic.id, userId: '' });
    const phoneIndex = cipher.lookup('patients.phone_encrypted', phone);
    const send = (text: string, selectedOptionId?: string) =>
      booking.handleInboundMessage({
        tenantId: clinic.id,
        accountId: null,
        fromPhone: phone,
        phoneIndex,
        text,
        selectedOptionId,
        now: new Date(),
      });

    // 1. Shubham books for himself (1 branch + 1 doctor -> skips BOTH branch & doctor straight to dates!)
    await send('Hi');
    await send('2'); // Hindi
    await send('1'); // Book Appointment -> dates
    await send('1'); // Date 1
    await send('1'); // Slot 1
    const confirmSelf = await send('Shubham Verma');
    expect(confirmSelf!.reply).toContain('Shubham Verma');
    const bookedSelf = await send('1');
    expect(bookedSelf!.appointmentId).toBeTruthy();
    expect(bookedSelf!.reply).toContain('स्वीकृति की प्रतीक्षा में है');
    const shubhamId = bookedSelf!.patientId!;
    const shubhamApptId = bookedSelf!.appointmentId!;

    // Verify stored as SELF with encrypted phone (no plaintext in bytes)
    const { rows: [shubhamRow] } = await h.owner.query(
      'SELECT full_name, family_relationship, phone_encrypted, is_verified FROM patients WHERE id = $1',
      [shubhamId],
    );
    expect(shubhamRow.full_name).toBe('Shubham Verma');
    expect(shubhamRow.family_relationship).toBe('SELF');
    expect(shubhamRow.is_verified).toBe(false);
    expect(Buffer.from(shubhamRow.phone_encrypted).toString('latin1')).not.toContain('9876500111');

    // 2. Unverified number MUST NOT expose existing registered patient names!
    await send('MENU');
    const unverifiedTarget = await send('1');
    expect(unverifiedTarget!.reply).toContain('क्या आप अपने लिए अपॉइंटमेंट बुक करना चाहते हैं');
    expect(unverifiedTarget!.reply).not.toContain('Shubham Verma');
    expect(unverifiedTarget!.interactive?.options.map((o) => o.id)).toEqual(['target:self', 'target:family']);

    // 3. Shubham attempts another booking for himself (PENDING_APPROVAL counts as active!) -> BLOCKED with warning
    const dupWarnUnverified = await send('1'); // अपने लिए
    expect(dupWarnUnverified!.reply).toContain('आपकी इस नाम से पहले से एक अपॉइंटमेंट बुक है');
    expect(dupWarnUnverified!.reply).toContain('+919999911122');
    expect(dupWarnUnverified!.reply).toContain('https://wa.me/919999911122');
    expect(dupWarnUnverified!.reply).toContain('स्वीकृति लंबित');

    // Direct API guard also blocks duplicate active booking on a different date for the same patient
    const futureDay = new Date(Date.now() + 3 * 86_400_000);
    futureDay.setUTCHours(5, 0, 0, 0); // 10:30 IST
    await expect(
      appointments.createExternalBooking(clinic.id, {
        branchId,
        doctorId,
        patientId: shubhamId,
        startsAt: futureDay,
        source: 'WHATSAPP',
        idempotencyKey: `dup-diff-day-${randomUUID()}`,
      }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_ACTIVE_APPOINTMENT' });

    // 4. Shubham books for his Father on the same date -> ALLOWED, separate patient record
    const askFatherName = await send('2'); // दूसरे परिवार के सदस्य के लिए बुक करें
    expect(askFatherName!.reply).toContain('परिवार के सदस्य');
    const askFatherRel = await send('Rajesh Verma');
    expect(askFatherRel!.interactive?.options.map((o) => o.id)).toEqual([
      'rel:FATHER', 'rel:MOTHER', 'rel:SPOUSE', 'rel:CHILD', 'rel:OTHER',
    ]);
    await send('1'); // Father -> skips branch & doctor straight to dates
    await send('1'); // Same date
    await send('1'); // Next available slot
    const fatherBooked = await send('1'); // Confirm
    expect(fatherBooked!.appointmentId).toBeTruthy();
    const fatherId = fatherBooked!.patientId!;
    const fatherApptId = fatherBooked!.appointmentId!;
    expect(fatherId).not.toBe(shubhamId);

    // 5. Shubham books for his Mother on the same date at a different slot -> ALLOWED
    await send('MENU');
    await send('1'); // Book -> unverified SELECT_BOOKING_TARGET
    await send('2'); // Family member
    await send('Sunita Verma');
    await send('2'); // Mother -> skips branch & doctor straight to dates
    await send('1'); // Same date
    await send('1'); // Next available slot
    const motherBooked = await send('1');
    expect(motherBooked!.appointmentId).toBeTruthy();
    const motherId = motherBooked!.patientId!;
    const motherApptId = motherBooked!.appointmentId!;
    expect(new Set([shubhamId, fatherId, motherId]).size).toBe(3);

    // Existing Shubham name was never overwritten!
    const { rows: [shubhamAfter] } = await h.owner.query('SELECT full_name FROM patients WHERE id = $1', [shubhamId]);
    expect(shubhamAfter.full_name).toBe('Shubham Verma');

    // Multiple unverified records on shared phone -> My Appointments requires reception verification (no details leaked!)
    await send('MENU');
    const blockedMyAppts = await send('2');
    expect(blockedMyAppts!.reply).toContain('पहचान सत्यापित');
    expect(blockedMyAppts!.reply).not.toContain('Dr. Asha Kulkarni');

    // 6. Staff verifies all 3 + adds 4th family member (Wife) with same phone -> list shows all 4 verified names, NO appointment details!
    expect((await clinic.admin.post(`/clinic/patients/${shubhamId}/verify`, { verified: true })).status).toBe(200);
    expect((await clinic.admin.post(`/clinic/patients/${fatherId}/verify`, { verified: true })).status).toBe(200);
    expect((await clinic.admin.post(`/clinic/patients/${motherId}/verify`, { verified: true })).status).toBe(200);
    const wifeRes = await clinic.admin.post('/clinic/patients', {
      fullName: 'Priya Verma',
      phone,
      familyRelationship: 'SPOUSE',
      allowDuplicatePhone: true,
      isVerified: true,
    });
    expect(wifeRes.status).toBe(201);
    const wifeId = wifeRes.body.id as string;

    // Patient 360 exposes sharedPhonePatients without plaintext phone
    const shubhamDetail = await clinic.admin.get(`/clinic/patients/${shubhamId}`);
    expect(shubhamDetail.status).toBe(200);
    expect(shubhamDetail.body.sharedPhonePatients.map((p: { id: string }) => p.id).sort()).toEqual(
      [fatherId, motherId, wifeId].sort(),
    );

    // Verified phone shows ALL 4 registered family members + new option, zero appointment details!
    await send('MENU');
    const listPrompt = await send('1');
    expect(listPrompt!.reply).toContain('इस मोबाइल नंबर से पहले से निम्न मरीज रजिस्टर हैं');
    expect(listPrompt!.reply).toContain('Shubham Verma — स्वयं');
    expect(listPrompt!.reply).toContain('Rajesh Verma — पिता');
    expect(listPrompt!.reply).toContain('Sunita Verma — माता');
    expect(listPrompt!.reply).toContain('Priya Verma — पति/पत्नी');
    expect(listPrompt!.reply).toContain('नए परिवार के सदस्य के लिए बुक करें');
    expect(listPrompt!.reply).not.toContain('Dr. Asha Kulkarni');
    expect(listPrompt!.reply).not.toContain('PENDING_APPROVAL');

    // Select Father -> BLOCKED (active appointment)
    const fatherBlocked = await send('2', `patient:${fatherId}`);
    expect(fatherBlocked!.reply).toContain('आपकी इस नाम से पहले से एक अपॉइंटमेंट बुक है');
    expect(fatherBlocked!.patientId).toBe(fatherId);

    // Select Wife (no active appointment!) -> ALLOWED, skips branch & doctor straight to dates!
    await send('MENU');
    await send('1');
    const wifePick = await send('4', `patient:${wifeId}`);
    expect(wifePick!.reply).toContain('उपलब्ध तारीखें');
    await send('1');
    await send('1');
    const wifeBooked = await send('1');
    expect(wifeBooked!.patientId).toBe(wifeId);
    expect(wifeBooked!.appointmentId).toBeTruthy();

    // 7. Cancel Mother's appointment -> Mother can rebook immediately!
    expect((await clinic.admin.post(`/appointments/${motherApptId}/cancel`, { reason: 'Change of plans' })).status).toBe(200);
    await send('MENU');
    await send('1');
    const motherRebook = await send('3', `patient:${motherId}`);
    expect(motherRebook!.reply).toContain('उपलब्ध तारीखें');
    await send('1');
    await send('1');
    const motherRebooked = await send('1');
    expect(motherRebooked!.patientId).toBe(motherId);
    expect(motherRebooked!.appointmentId).not.toBe(motherApptId);

    // 8. Complete Shubham's appointment -> Shubham can book a new appointment!
    await h.owner.query(
      `UPDATE appointments SET status = 'CONFIRMED', starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour' WHERE id = $1`,
      [shubhamApptId],
    );
    expect((await clinic.admin.post(`/appointments/${shubhamApptId}/complete`, {})).status).toBe(200);
    await send('MENU');
    await send('1');
    const shubhamAfterComplete = await send('1', `patient:${shubhamId}`);
    expect(shubhamAfterComplete!.reply).toContain('उपलब्ध तारीखें');

    // 9. Reschedule Father's existing appointment -> updates existing record, NO duplicate created!
    const nextResched = new Date(Date.now() + 4 * 86_400_000);
    nextResched.setUTCHours(6, 0, 0, 0);
    const resched = await clinic.admin.post(`/appointments/${fatherApptId}/reschedule-request`, {
      branchId,
      startsAt: nextResched.toISOString(),
      direct: true,
    });
    expect(resched.status).toBe(200);
    const { rows: [fatherCount] } = await h.owner.query(
      `SELECT count(*)::int AS cnt FROM appointments WHERE tenant_id = $1 AND patient_id = $2 AND status IN ('PENDING_APPROVAL','CONFIRMED','RESCHEDULE_REQUESTED')`,
      [clinic.id, fatherId],
    );
    expect(fatherCount.cnt).toBe(1);

    // 10. Two different patients with the SAME NAME -> disambiguated by DOB, never merged automatically!
    const sameName1 = await clinic.admin.post('/clinic/patients', {
      fullName: 'Amit Verma',
      phone,
      dateOfBirth: '1990-01-10',
      familyRelationship: 'OTHER',
      allowDuplicatePhone: true,
    });
    expect(sameName1.status).toBe(201);
    const sameName2 = await clinic.admin.post('/clinic/patients', {
      fullName: 'Amit Verma',
      phone,
      dateOfBirth: '1962-08-22',
      familyRelationship: 'OTHER',
      allowDuplicatePhone: true,
    });
    expect(sameName2.status).toBe(201);
    expect(sameName1.body.id).not.toBe(sameName2.body.id);

    await send('MENU');
    await send('1'); // SELECT_PATIENT
    await send('patient:new'); // Book for a new family member
    await send('Amit Verma');
    const disambigPrompt = await send('rel:OTHER');
    expect(disambigPrompt!.reply).toContain('जन्म तिथि');
    const matchedAmit = await send('1962-08-22');
    expect(matchedAmit!.reply).toContain('उपलब्ध तारीखें');
    expect(matchedAmit!.patientId).toBe(sameName2.body.id);

    // 11. Security: cross-tenant isolation & unauthorized reassign denied; authorized reassign writes audit history!
    expect((await otherClinic.admin.get(`/appointments/${fatherApptId}`)).status).toBe(404);
    expect((await otherClinic.admin.post(`/appointments/${fatherApptId}/reassign-patient`, { patientId: shubhamId })).status).toBe(404);
    expect((await doctorClient.post(`/appointments/${fatherApptId}/reassign-patient`, { patientId: shubhamId })).status).toBe(403);

    const reassign = await clinic.admin.post(`/appointments/${fatherApptId}/reassign-patient`, {
      patientId: shubhamId,
      reason: 'Mistakenly linked to father during intake',
    });
    expect(reassign.status).toBe(200);
    expect(reassign.body.patient.id).toBe(shubhamId);
    const { rows: auditRows } = await h.owner.query(
      `SELECT action, metadata FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2 AND action = 'appointment.patient_reassigned'`,
      [clinic.id, fatherApptId],
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].metadata).toMatchObject({ fromPatientId: fatherId, toPatientId: shubhamId });
  });
});

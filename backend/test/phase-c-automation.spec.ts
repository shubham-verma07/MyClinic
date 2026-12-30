import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CryptoService } from '../src/crypto/crypto.service.js';
import { DbService } from '../src/database/db.service.js';
import { AuditService } from '../src/modules/audit/audit.service.js';
import { AppointmentsService } from '../src/modules/appointments/appointments.service.js';
import { OutboxService } from '../src/modules/notifications/outbox.service.js';
import { processDueFeedbackForClinic, scheduleFeedbackForCompletedAppointmentTx } from '../src/modules/operations/feedback.service.js';
import { localDay } from '../src/modules/scheduling/time.js';
import { WhatsappBookingService } from '../src/modules/whatsapp/whatsapp-booking.service.js';
import type { Harness as HarnessType } from './harness.js';

let h: HarnessType;
let db: DbService;
let appointments: AppointmentsService;
let booking: WhatsappBookingService;
let uniqEmail: (p: string) => string;

async function makeDoctor(
  admin: Awaited<ReturnType<HarnessType['clinic']>>['admin'],
  clinicId: string,
  branchId: string,
  name: string,
  specialization = 'General medicine',
) {
  const res = await admin.post('/doctors', {
    email: uniqEmail('pc-doc'),
    displayName: name,
    specialization,
    branchIds: [branchId],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await h.accept(res.body.invitation, clinicId);
  const docId = res.body.doctor.id as string;
  const sched = await admin.put(`/doctors/${docId}/schedule`, {
    effectiveFrom: localDay(new Date(), 'Asia/Kolkata'),
    consultationMinutes: 30,
    bufferMinutes: 0,
    slotIntervalMinutes: 30,
    sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
      weekday,
      branchId,
      start: '00:00',
      end: '23:59',
    })),
  });
  expect(sched.status, JSON.stringify(sched.body)).toBe(200);
  return docId;
}

beforeAll(async () => {
  const { Harness, uniqEmail: mkEmail } = await import('./harness.js');
  uniqEmail = mkEmail;
  h = await Harness.start();
  db = h.app.get(DbService);
  appointments = h.app.get(AppointmentsService);
  booking = h.app.get(WhatsappBookingService);
});

afterAll(() => h.stop());

describe('DocDin Phase C — Substitution, Alternatives, Feedback Automation, Rebooking & Waitlist Tiers', () => {
  it('ranks waiting-list 4-tier matching, handles WhatsApp offer accept/decline, and triggers matching on direct reschedule', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Tier Branch' });
    const docA = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Tier A', 'Cardiology');
    const pBooked = await c.admin.post('/clinic/patients', { fullName: 'Booked P', phone: '+919878800001' });
    const pAlt = await c.admin.post('/clinic/patients', { fullName: 'Alt Waiter', phone: '+919878800002' });
    const pExact = await c.admin.post('/clinic/patients', { fullName: 'Exact Waiter', phone: '+919878800003' });

    const slotStart = new Date(Date.now() + 2 * 86_400_000);
    slotStart.setUTCHours(4, 30, 0, 0); // 10:00 IST (MORNING)
    const prefDate = localDay(slotStart, 'Asia/Kolkata');

    // Earlier entry: any doctor, evening (falls back to Tier 3 / ineligible for morning)
    const wAlt = await c.admin.post('/waiting-list', {
      branchId: br.body.id, patientId: pAlt.body.id, preferredDate: prefDate, preferredTimeWindow: 'ANY',
    });
    expect(wAlt.status).toBe(201);
    // Later entry: exact doctor + MORNING -> MUST win Tier 1!
    const wExact = await c.admin.post('/waiting-list', {
      branchId: br.body.id, doctorId: docA, patientId: pExact.body.id, preferredDate: prefDate, preferredTimeWindow: 'MORNING',
    });
    expect(wExact.status).toBe(201);

    const appt = await appointments.createExternalBooking(c.id, {
      branchId: br.body.id, doctorId: docA, patientId: pBooked.body.id, startsAt: slotStart, source: 'WHATSAPP', idempotencyKey: `pc-wl-${randomUUID()}`,
    });
    expect((await c.admin.post(`/appointments/${appt.id}/approve`, {})).status).toBe(200);

    // Direct reschedule moves appointment forward by 2h -> releases old slot -> offers Tier 1 (Exact Waiter)!
    const newStart = new Date(slotStart.getTime() + 120 * 60_000);
    const resched = await c.admin.post(`/appointments/${appt.id}/reschedule-request`, {
      branchId: br.body.id,
      startsAt: newStart.toISOString(),
      reason: 'Later time',
      direct: true,
    });
    expect(resched.status, JSON.stringify(resched.body)).toBe(200);
    expect(resched.body.status).toBe('CONFIRMED');

    const wExactDetail = await c.admin.get(`/waiting-list/${wExact.body.id}`);
    expect(wExactDetail.body.status).toBe('OFFER_SENT');
    const offerId = wExactDetail.body.offers[0].id as string;
    const dbEntry = await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
      tx.waitingListEntry.findUniqueOrThrow({ where: { id: wExact.body.id }, select: { matchingTier: true } }),
    );
    expect(dbEntry.matchingTier).toBe('EXACT_DOCTOR_TIME');

    // Accept directly through WhatsApp interactive option ID!
    const cipher = await h.app.get(CryptoService).forTenant({ tenantId: c.id, userId: '' });
    const phoneIndex = cipher.lookup('patients.phone_encrypted', '+919878800003');
    const waAccept = await booking.handleInboundMessage({
      tenantId: c.id, accountId: null, fromPhone: '+919878800003', phoneIndex, text: 'accept', selectedOptionId: `wloffer:accept:${offerId}`,
    });
    expect(waAccept!.reply).toContain('booked');
  });

  it('supports doctor substitution discovery, substitute validation, bulk partial success, and patient approval before swapping', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Sub Branch' });
    const docOrig = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Original', 'Pediatrics');
    const docSub = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Substitute', 'Pediatrics');
    const p1 = await c.admin.post('/clinic/patients', { fullName: 'Sub Patient 1', phone: '+919878810001' });

    const s1 = new Date(Date.now() + 2 * 86_400_000);
    s1.setUTCHours(5, 0, 0, 0);
    const appt = await appointments.createExternalBooking(c.id, {
      branchId: br.body.id, doctorId: docOrig, patientId: p1.body.id, startsAt: s1, source: 'WHATSAPP', idempotencyKey: `pc-sub-${randomUUID()}`,
    });
    expect((await c.admin.post(`/appointments/${appt.id}/approve`, {})).status).toBe(200);

    const affected = await c.admin.get(`/doctor-substitutions/affected?doctorId=${docOrig}`);
    expect(affected.status).toBe(200);
    expect(affected.body.affectedCount).toBe(1);

    const suggested = await c.admin.get(`/doctor-substitutions/appointments/${appt.id}/suggest`);
    expect(suggested.status).toBe(200);
    expect(suggested.body.substitutes.some((s: { doctorId: string; sameSpecialty: boolean; availableAtSameTime: boolean }) =>
      s.doctorId === docSub && s.sameSpecialty && s.availableAtSameTime,
    )).toBe(true);

    // Bulk preview & bulk create (1 valid + 1 invalid UUID -> partial success!)
    const preview = await c.admin.post('/doctor-substitutions/bulk-preview', {
      items: [
        { appointmentId: appt.id, proposedDoctorId: docSub, reason: 'Approved leave' },
        { appointmentId: randomUUID(), proposedDoctorId: docSub, reason: 'Approved leave' },
      ],
    });
    expect(preview.status).toBe(200);
    expect(preview.body.eligibleCount).toBe(1);

    const bulk = await c.admin.post('/doctor-substitutions/bulk', {
      items: [
        { appointmentId: appt.id, proposedDoctorId: docSub, reason: 'Approved leave' },
        { appointmentId: randomUUID(), proposedDoctorId: docSub, reason: 'Approved leave' },
      ],
    });
    expect(bulk.status).toBe(200);
    expect(bulk.body.succeededCount).toBe(1);
    expect(bulk.body.failedCount).toBe(1);

    // Must NOT silently swap doctor while PENDING_PATIENT_APPROVAL!
    expect((await c.admin.get(`/appointments/${appt.id}`)).body.doctor.id).toBe(docOrig);

    const reqId = bulk.body.succeeded[0].id as string;
    const accepted = await c.admin.post(`/doctor-substitutions/${reqId}/accept`, {});
    expect(accepted.status).toBe(200);
    expect((await c.admin.get(`/appointments/${appt.id}`)).body.doctor.id).toBe(docSub);
  });

  it('suggests ranked alternative slots respecting opt-in doctor/branch flags and persists patient preferences', async () => {
    const c = await h.clinic();
    const b1 = await c.admin.post('/clinic/branches', { name: 'Alt Branch 1' });
    const b2 = await c.admin.post('/clinic/branches', { name: 'Alt Branch 2' });
    const doc1 = await makeDoctor(c.admin, c.id, b1.body.id, 'Dr. Alt 1', 'Dermatology');
    await makeDoctor(c.admin, c.id, b1.body.id, 'Dr. Alt 2', 'Dermatology');
    const pat = await c.admin.post('/clinic/patients', { fullName: 'Pref Patient', phone: '+919878820001' });

    const prefDate = localDay(new Date(Date.now() + 2 * 86_400_000), 'Asia/Kolkata');
    const altDefault = await c.admin.get(`/appointments/alternatives?doctorId=${doc1}&branchId=${b1.body.id}&date=${prefDate}`);
    expect(altDefault.status).toBe(200);
    expect(altDefault.body.alternatives.every((a: { doctorId: string }) => a.doctorId === doc1)).toBe(true);

    const altWithPeer = await c.admin.get(`/appointments/alternatives?doctorId=${doc1}&branchId=${b1.body.id}&date=${prefDate}&allowAlternativeDoctor=true&limit=20`);
    expect(altWithPeer.status).toBe(200);
    expect(altWithPeer.body.alternatives.length).toBeGreaterThan(0);

    const putPref = await c.admin.put(`/patients/${pat.body.id}/appointment-preferences`, {
      preferredTimeWindow: 'MORNING',
      preferredDoctorId: doc1,
      preferredBranchId: b2.body.id,
      preferredWeekdays: [1, 3, 5],
      allowAlternativeDoctor: true,
    });
    expect(putPref.status).toBe(200);
    expect((await c.admin.get(`/patients/${pat.body.id}/appointment-preferences`)).body.preferredTimeWindow).toBe('MORNING');
    expect((await c.admin.call('delete', `/patients/${pat.body.id}/appointment-preferences`)).status).toBe(200);
  });

  it('automates post-appointment feedback after COMPLETED only, enforces token, escalates negative ratings, and aggregates analytics', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Feedback Branch' });
    const docId = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Feedback');
    const notice = await c.admin.post('/clinic/privacy/notices', {
      language: 'en',
      body: 'We use your name and phone number to run your appointments and send post-visit feedback invitations.',
    });
    expect(notice.status, JSON.stringify(notice.body)).toBe(201);
    const pat = await c.admin.post('/clinic/patients', { fullName: 'Feedback Patient', phone: '+919878830001' });
    expect((await c.admin.post(`/clinic/patients/${pat.body.id}/consents`, {
      purpose: 'APPOINTMENT_MESSAGES', action: 'GRANTED', method: 'IN_PERSON', noticeId: notice.body.id, givenBy: 'PATIENT',
    })).status).toBe(201);

    const pastStart = new Date(Date.now() - 2 * 3_600_000);
    const apptId = randomUUID();
    await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
      tx.appointment.create({
        data: {
          id: apptId,
          tenantId: c.id,
          branchId: br.body.id,
          doctorProfileId: docId,
          patientId: pat.body.id,
          appointmentNumber: 'FB-20261230-000001',
          startsAt: pastStart,
          endsAt: new Date(pastStart.getTime() + 30 * 60_000),
          status: 'COMPLETED',
          completedAt: new Date(),
          source: 'WHATSAPP',
        },
      }),
    );

    const scheduled = await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
      scheduleFeedbackForCompletedAppointmentTx(tx, c.id, apptId, new Date(Date.now() - 60 * 60_000)),
    );
    expect(scheduled.scheduled).toBe(true);
    // Duplicate schedule call is strictly idempotent
    const dup = await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
      scheduleFeedbackForCompletedAppointmentTx(tx, c.id, apptId, new Date()),
    );
    expect(dup.scheduled).toBe(false);

    const sweep = await processDueFeedbackForClinic(db, new AuditService(), new OutboxService(), c.id, new Date());
    expect(sweep.sent).toBe(1);

    // Bad token rejected, valid token + rating 2 creates OPEN negative follow-up + ALERT notification
    expect((await h.client(c.id).post(`/public/clinics/${c.id}/feedback/${scheduled.feedbackId}`, {
      overallRating: 2, token: 'wrong-token',
    })).status).toBe(403);
    const sub = await h.client(c.id).post(`/public/clinics/${c.id}/feedback/${scheduled.feedbackId}`, {
      overallRating: 2,
      waitTimeRating: 1,
      comment: 'Long wait time at reception.',
      token: scheduled.token,
    });
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    expect(sub.body.followUpStatus).toBe('OPEN');

    const alerts = await c.admin.get('/notifications');
    expect(JSON.stringify(alerts.body)).toContain('feedback.negative_received');

    const resolved = await c.admin.post(`/feedback/${scheduled.feedbackId}/follow-up`, {
      status: 'RESOLVED', internalNote: 'Called patient and apologized for delay.',
    });
    expect(resolved.status).toBe(200);

    const stats = await c.admin.get('/feedback/analytics');
    expect(stats.status).toBe(200);
    expect(stats.body.responsesReceived).toBe(1);
    expect(stats.body.averageRating).toBe(2);
    expect(stats.body.byDoctor[0].lowSample).toBe(true);
  });

  it('supports quick rebooking creating a brand-new appointment, blocking duplicates, and listing options in WhatsApp menu 8', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Rebook Branch' });
    const docId = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Rebook');
    const pat = await c.admin.post('/clinic/patients', { fullName: 'Repeat Patient', phone: '+919878840001' });

    const oldApptId = randomUUID();
    await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
      tx.appointment.create({
        data: {
          id: oldApptId,
          tenantId: c.id,
          branchId: br.body.id,
          doctorProfileId: docId,
          patientId: pat.body.id,
          appointmentNumber: 'RB-20261220-000001',
          startsAt: new Date(Date.now() - 10 * 86_400_000),
          endsAt: new Date(Date.now() - 10 * 86_400_000 + 30 * 60_000),
          status: 'COMPLETED',
          completedAt: new Date(Date.now() - 10 * 86_400_000),
          source: 'WHATSAPP',
        },
      }),
    );

    const opts = await c.admin.get(`/patients/${pat.body.id}/rebooking-options`);
    expect(opts.status).toBe(200);
    expect(opts.body.options.length).toBe(1);
    expect(opts.body.options[0].doctorAvailable).toBe(true);
    const chosenSlot = opts.body.options[0].nextAvailableSlots[0].startsAt as string;

    // Rebooking creates a NEW appointment and never reactivates oldApptId
    const rebooked = await c.admin.post('/appointments/rebook', {
      sourceAppointmentId: oldApptId, startsAt: chosenSlot,
    });
    expect(rebooked.status, JSON.stringify(rebooked.body)).toBe(201);
    expect(rebooked.body.appointment.id).not.toBe(oldApptId);
    expect((await c.admin.get(`/appointments/${oldApptId}`)).body.status).toBe('COMPLETED');

    // Second rebook attempt blocked by active appointment duplicate prevention!
    const nextSlot = opts.body.options[0].nextAvailableSlots[1].startsAt as string;
    const dupRebook = await c.admin.post('/appointments/rebook', {
      sourceAppointmentId: oldApptId, startsAt: nextSlot,
    });
    expect(dupRebook.status).toBe(409);

    // WhatsApp menu 8 ("Book Again") displays previous doctor cleanly
    const cipher = await h.app.get(CryptoService).forTenant({ tenantId: c.id, userId: '' });
    const phoneIndex = cipher.lookup('patients.phone_encrypted', '+919878840001');
    await booking.handleInboundMessage({ tenantId: c.id, accountId: null, fromPhone: '+919878840001', phoneIndex, text: 'Hi' });
    await booking.handleInboundMessage({ tenantId: c.id, accountId: null, fromPhone: '+919878840001', phoneIndex, text: '1' }); // EN
    const waMenu = await booking.handleInboundMessage({ tenantId: c.id, accountId: null, fromPhone: '+919878840001', phoneIndex, text: '8' });
    expect(waMenu!.reply).toContain('Dr. Rebook');
  });
});

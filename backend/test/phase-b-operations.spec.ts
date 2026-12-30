import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbService } from '../src/database/db.service.js';
import { AuditService } from '../src/modules/audit/audit.service.js';
import { AppointmentsService } from '../src/modules/appointments/appointments.service.js';
import { OutboxService } from '../src/modules/notifications/outbox.service.js';
import { flagEligibleNoShowsForClinic } from '../src/modules/operations/no-show.service.js';
import { expireDueWaitlistOffersForClinic, WaitingListService } from '../src/modules/operations/waiting-list.service.js';
import { AvailabilityService } from '../src/modules/scheduling/availability.service.js';
import { localDay } from '../src/modules/scheduling/time.js';
import type { Harness as HarnessType } from './harness.js';

let h: HarnessType;
let db: DbService;
let appointments: AppointmentsService;
let availability: AvailabilityService;
let waitlist: WaitingListService;
let uniqEmail: (p: string) => string;

async function makeDoctor(
  admin: Awaited<ReturnType<HarnessType['clinic']>>['admin'],
  clinicId: string,
  branchId: string,
  name: string,
) {
  const res = await admin.post('/doctors', {
    email: uniqEmail('pb-doc'),
    displayName: name,
    specialization: 'General medicine',
    branchIds: [branchId],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const client = await h.accept(res.body.invitation, clinicId);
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
  return { docId, client };
}

beforeAll(async () => {
  const { Harness, uniqEmail: mkEmail } = await import('./harness.js');
  uniqEmail = mkEmail;
  h = await Harness.start();
  db = h.app.get(DbService);
  appointments = h.app.get(AppointmentsService);
  availability = h.app.get(AvailabilityService);
  waitlist = h.app.get(WaitingListService);
});

afterAll(() => h.stop());

describe('DocDin Phase B — Waitlist, Walk-in, Check-in, Daily Queue, and No-show', () => {
  it('matches cancelled slots to waitlist, enforces single-winner concurrent accept, handles decline & expiry cascade', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Waitlist Branch' });
    const { docId } = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Wait');
    const p1 = await c.admin.post('/clinic/patients', { fullName: 'Booked Patient', phone: '+919877700001' });
    const p2 = await c.admin.post('/clinic/patients', { fullName: 'Waiter One', phone: '+919877700002' });
    const p3 = await c.admin.post('/clinic/patients', { fullName: 'Waiter Two', phone: '+919877700003' });
    expect(p1.status).toBe(201);
    expect(p2.status).toBe(201);
    expect(p3.status).toBe(201);

    const slotStart = new Date(Date.now() + 2 * 86_400_000);
    slotStart.setUTCHours(5, 0, 0, 0); // 10:30 IST
    const prefDate = localDay(slotStart, 'Asia/Kolkata');

    // Add Waiter One (NORMAL) and Waiter Two (PRIORITY)
    const w1 = await c.admin.post('/waiting-list', {
      branchId: br.body.id, doctorId: docId, patientId: p2.body.id, preferredDate: prefDate, preferredTimeWindow: 'MORNING', priority: 'NORMAL',
    });
    expect(w1.status).toBe(201);
    // Duplicate active entry blocked
    const w1Dup = await c.admin.post('/waiting-list', {
      branchId: br.body.id, doctorId: docId, patientId: p2.body.id, preferredDate: prefDate,
    });
    expect(w1Dup.status).toBe(409);

    const w2 = await c.admin.post('/waiting-list', {
      branchId: br.body.id, doctorId: docId, patientId: p3.body.id, preferredDate: prefDate, preferredTimeWindow: 'MORNING', priority: 'PRIORITY',
    });
    expect(w2.status).toBe(201);

    // Book & approve p1, then cancel -> automatically offers released slot to PRIORITY waiter (p3)!
    const appt = await appointments.createExternalBooking(c.id, {
      branchId: br.body.id, doctorId: docId, patientId: p1.body.id, startsAt: slotStart, source: 'WHATSAPP', idempotencyKey: `wl-seed-${randomUUID()}`,
    });
    expect((await c.admin.post(`/appointments/${appt.id}/approve`, {})).status).toBe(200);
    const cancel = await c.admin.post(`/appointments/${appt.id}/cancel`, { reason: 'Patient cancelled' });
    expect(cancel.status).toBe(200);

    const w2Detail = await c.admin.get(`/waiting-list/${w2.body.id}`);
    expect(w2Detail.status).toBe(200);
    expect(w2Detail.body.status).toBe('OFFER_SENT');
    const offer1Id = w2Detail.body.offers[0].id as string;

    // Decline cascades immediately to Waiter One!
    const decl = await c.admin.post(`/waiting-list/offers/${offer1Id}/decline`, { reason: 'Busy' });
    expect(decl.status).toBe(200);
    expect(decl.body.nextOffer.offered).toBe(true);

    const w1Detail = await c.admin.get(`/waiting-list/${w1.body.id}`);
    expect(w1Detail.body.status).toBe('OFFER_SENT');
    const offer2Id = w1Detail.body.offers[0].id as string;

    // Concurrent acceptance -> exactly 1 succeeds!
    const results = await Promise.allSettled([
      waitlist.acceptOffer(c.id, offer2Id, {}),
      waitlist.acceptOffer(c.id, offer2Id, {}),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);

    const w1After = await c.admin.get(`/waiting-list/${w1.body.id}`);
    expect(w1After.body.status).toBe('FULFILLED');

    // Offer expiration sweep releases hold and expires offer cleanly
    const p4 = await c.admin.post('/clinic/patients', { fullName: 'Expiry Patient', phone: '+919877700004' });
    const w4 = await c.admin.post('/waiting-list', {
      branchId: br.body.id, doctorId: docId, patientId: p4.body.id, preferredDate: prefDate,
    });
    const slot2 = new Date(slotStart.getTime() + 60 * 60_000);
    const manOffer = await c.admin.post(`/waiting-list/${w4.body.id}/offer`, { doctorId: docId, startsAt: slot2.toISOString() });
    expect(manOffer.status).toBe(200);
    await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
      tx.waitingListOffer.update({ where: { id: manOffer.body.id }, data: { expiresAt: new Date(Date.now() - 10_000) } }),
    );
    const swept = await expireDueWaitlistOffersForClinic(db, new AuditService(), new OutboxService(), availability, c.id, new Date());
    expect(swept.expiredOffers).toBe(1);
    const w4After = await c.admin.get(`/waiting-list/${w4.body.id}`);
    expect(w4After.body.status).toBe('OFFER_EXPIRED');
  });

  it('registers walk-ins with capacity checks, duplicate phone guard, priority auth, and immediate queue numbering', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Walk-in Branch' });
    const { docId, client: docClient } = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Walk');
    const receptionist = await h.staff(c, ['RECEPTIONIST']);

    // Lower daily walk-in capacity to 2
    expect((await c.admin.patch('/scheduling-settings', { walkInDailyCapacityPerDoctor: 2 })).status).toBe(200);

    // Doctor cannot register EMERGENCY priority (no appointment:manage/create)
    expect((await docClient.post('/appointments/walk-in', {
      branchId: br.body.id, doctorId: docId, patientName: 'Nope', priority: 'EMERGENCY',
    })).status).toBe(403);

    // New walk-in patient 1
    const wi1 = await receptionist.client.post('/appointments/walk-in', {
      branchId: br.body.id, doctorId: docId, patientName: 'Walk One', patientPhone: '+919877710001', priority: 'NORMAL', visitReason: 'Follow-up',
    });
    expect(wi1.status, JSON.stringify(wi1.body)).toBe(201);
    expect(wi1.body.appointment.source).toBe('WALK_IN');
    expect(wi1.body.queueEntry.queueNumber).toBe(1);

    // Duplicate phone blocked unless allowSharedPhone=true
    const dup = await receptionist.client.post('/appointments/walk-in', {
      branchId: br.body.id, doctorId: docId, patientName: 'Walk Spouse', patientPhone: '+919877710001',
    });
    expect(dup.status).toBe(409);

    const wi2 = await receptionist.client.post('/appointments/walk-in', {
      branchId: br.body.id, doctorId: docId, patientName: 'Walk Spouse', patientPhone: '+919877710001', allowSharedPhone: true, priority: 'PRIORITY',
    });
    expect(wi2.status, JSON.stringify(wi2.body)).toBe(201);
    expect(wi2.body.queueEntry.queueNumber).toBe(2);

    // Capacity reached (3rd walk-in blocked)
    const wi3 = await receptionist.client.post('/appointments/walk-in', {
      branchId: br.body.id, doctorId: docId, patientName: 'Walk Three',
    });
    expect(wi3.status).toBe(409);
  });

  it('enforces check-in rules, self-check-in token verification, concurrent queue numbers, priority call-next, doctor isolation, and consultation completion', async () => {
    const c = await h.clinic();
    const c2 = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Queue Branch' });
    const { docId: docA, client: docAClient } = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Queue A');
    const { docId: docB } = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Queue B');

    const p1 = await c.admin.post('/clinic/patients', { fullName: 'Normal P1', phone: '+919877720001' });
    const p2 = await c.admin.post('/clinic/patients', { fullName: 'Emergency P2', phone: '+919877720002' });
    const p3 = await c.admin.post('/clinic/patients', { fullName: 'Self Checkin P3', phone: '+919877720003' });

    const slotBaseMs = Math.ceil((Date.now() + 5 * 60_000) / (30 * 60_000)) * (30 * 60_000);
    const s1 = new Date(slotBaseMs);
    const s2 = new Date(slotBaseMs + 30 * 60_000);
    const s3 = new Date(slotBaseMs + 60 * 60_000);

    const a1 = await appointments.createExternalBooking(c.id, {
      branchId: br.body.id, doctorId: docA, patientId: p1.body.id, startsAt: s1, source: 'WHATSAPP', idempotencyKey: `q-1-${randomUUID()}`,
    });
    // Pending approval appointment CANNOT check in!
    expect((await c.admin.post(`/appointments/${a1.id}/check-in`, { allowLate: true })).status).toBe(409);

    const a2 = await appointments.createExternalBooking(c.id, {
      branchId: br.body.id, doctorId: docA, patientId: p2.body.id, startsAt: s2, source: 'WHATSAPP', idempotencyKey: `q-2-${randomUUID()}`,
    });
    const a3 = await appointments.createExternalBooking(c.id, {
      branchId: br.body.id, doctorId: docA, patientId: p3.body.id, startsAt: s3, source: 'WHATSAPP', idempotencyKey: `q-3-${randomUUID()}`,
    });
    expect((await c.admin.post(`/appointments/${a1.id}/approve`, {})).status).toBe(200);
    expect((await c.admin.post(`/appointments/${a2.id}/approve`, {})).status).toBe(200);
    expect((await c.admin.post(`/appointments/${a3.id}/approve`, {})).status).toBe(200);

    // Concurrent check-ins -> unique queue numbers 1 and 2!
    const [ci1, ci2] = await Promise.all([
      c.admin.post(`/appointments/${a1.id}/check-in`, { allowLate: true }),
      c.admin.post(`/appointments/${a2.id}/check-in`, { allowLate: true }),
    ]);
    expect(ci1.status).toBe(200);
    expect(ci2.status).toBe(200);
    expect(new Set([ci1.body.queueEntry.queueNumber, ci2.body.queueEntry.queueNumber])).toEqual(new Set([1, 2]));
    // Duplicate check-in blocked
    expect((await c.admin.post(`/appointments/${a1.id}/check-in`, { allowLate: true })).status).toBe(409);

    // Self check-in token verification (disabled by default -> 403)
    const tok = await c.admin.post(`/appointments/${a3.id}/check-in-token`, {});
    expect(tok.status).toBe(200);
    expect((await h.client(c.id).post(`/public/clinics/${c.id}/check-in`, { appointmentId: a3.id, token: tok.body.token })).status).toBe(403);
    expect((await c.admin.patch('/scheduling-settings', { selfCheckInEnabled: true, earlyCheckInMinutes: 240 })).status).toBe(200);
    expect((await h.client(c.id).post(`/public/clinics/${c.id}/check-in`, { appointmentId: a3.id, token: 'wrong-token' })).status).toBe(403);
    const selfCi = await h.client(c.id).post(`/public/clinics/${c.id}/check-in`, { appointmentId: a3.id, token: tok.body.token, method: 'QR_CODE' });
    expect(selfCi.status, JSON.stringify(selfCi.body)).toBe(200);

    // Elevate P2 to EMERGENCY priority (preserving arrival time!)
    const q2Id = ci2.body.queueEntry.id as string;
    const prioRes = await c.admin.post(`/patient-queue/${q2Id}/priority`, { priority: 'EMERGENCY', priorityReason: 'Urgent clinical review requested by desk' });
    expect(prioRes.status).toBe(200);

    // Doctor isolation: Doctor A cannot read Doctor B's queue; cross-clinic 404
    expect((await docAClient.get(`/patient-queue/doctor/${docB}`)).status).toBe(404);
    expect((await c2.admin.get(`/patient-queue/doctor/${docA}`)).body.items?.length ?? 0).toBe(0);

    // Call-next picks EMERGENCY P2 first!
    const [call1, call2] = await Promise.all([
      c.admin.post('/patient-queue/call-next', { branchId: br.body.id, doctorId: docA }),
      c.admin.post('/patient-queue/call-next', { branchId: br.body.id, doctorId: docA }),
    ]);
    expect(call1.status).toBe(200);
    expect(call2.status).toBe(200);
    expect(call1.body.id).not.toBe(call2.body.id);
    const firstCalled = call1.body.priority === 'EMERGENCY' ? call1.body : call2.body;
    expect(firstCalled.id).toBe(q2Id);

    // Invalid jump CALLED -> COMPLETED rejected; CALLED -> IN_CONSULTATION -> COMPLETED succeeds & completes appointment!
    expect((await docAClient.post(`/patient-queue/${firstCalled.id}/complete`, {})).status).toBe(409);
    expect((await docAClient.post(`/patient-queue/${firstCalled.id}/start-consultation`, {})).status).toBe(200);
    expect((await docAClient.post(`/patient-queue/${firstCalled.id}/complete`, {})).status).toBe(200);
    const apptDetail = await c.admin.get(`/appointments/${a2.id}`);
    expect(apptDetail.body.status).toBe('COMPLETED');
    expect((await c.admin.post(`/appointments/${a2.id}/check-out`, {})).status).toBe(200);
  });

  it('flags overdue confirmed appointments for no-show review without auto-confirming, distinguishes excused absences, and computes analytics', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'NoShow Branch' });
    const { docId } = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. NoShow');
    const p1 = await c.admin.post('/clinic/patients', { fullName: 'Missed Patient', phone: '+919877730001' });
    const p2 = await c.admin.post('/clinic/patients', { fullName: 'Excused Patient', phone: '+919877730002' });

    const pastStart = new Date(Date.now() - 45 * 60_000);
    const pastEnd = new Date(pastStart.getTime() + 30 * 60_000);
    const pastStart2 = new Date(Date.now() - 90 * 60_000);
    const pastEnd2 = new Date(pastStart2.getTime() + 30 * 60_000);

    const [a1Id, a2Id] = [randomUUID(), randomUUID()];
    await db.tenant({ tenantId: c.id, userId: '' }, async (tx) => {
      await tx.appointment.createMany({
        data: [
          { id: a1Id, tenantId: c.id, branchId: br.body.id, doctorProfileId: docId, patientId: p1.body.id, appointmentNumber: 'NS-20261230-000001', startsAt: pastStart, endsAt: pastEnd, status: 'CONFIRMED', source: 'WHATSAPP' },
          { id: a2Id, tenantId: c.id, branchId: br.body.id, doctorProfileId: docId, patientId: p2.body.id, appointmentNumber: 'NS-20261230-000002', startsAt: pastStart2, endsAt: pastEnd2, status: 'CONFIRMED', source: 'WHATSAPP' },
        ],
      });
    });

    const flagged = await flagEligibleNoShowsForClinic(db, new AuditService(), c.id, new Date());
    expect(flagged).toBe(2);
    // Must NOT auto-confirm NO_SHOW!
    expect((await c.admin.get(`/appointments/${a1Id}`)).body.status).toBe('CONFIRMED');

    // Confirm a1 as NO_SHOW, excuse a2
    const conf = await c.admin.post(`/appointments/${a1Id}/no-show/confirm`, { reason: 'DID_NOT_ARRIVE', notes: 'Called twice' });
    expect(conf.status).toBe(200);
    expect((await c.admin.get(`/appointments/${a1Id}`)).body.status).toBe('NO_SHOW');

    const exc = await c.admin.post(`/appointments/${a2Id}/no-show/excuse`, { notes: 'Medical transport delay' });
    expect(exc.status).toBe(200);

    const analytics = await c.admin.get('/no-show/analytics');
    expect(analytics.status).toBe(200);
    expect(analytics.body.totals.eligibleAppointments).toBe(2);
    expect(analytics.body.totals.confirmedNoShows).toBe(1);
    expect(analytics.body.totals.excusedAbsences).toBe(1);
    expect(analytics.body.totals.noShowRatePercent).toBe(50);
  });
});

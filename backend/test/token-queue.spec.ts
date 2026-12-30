import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbService } from '../src/database/db.service.js';
import { AppointmentsService } from '../src/modules/appointments/appointments.service.js';
import { QueueEventsService, type QueueStreamEvent } from '../src/modules/operations/queue-events.service.js';
import { localDay } from '../src/modules/scheduling/time.js';
import type { Harness as HarnessType } from './harness.js';

let h: HarnessType;
let db: DbService;
let appointments: AppointmentsService;
let queueEvents: QueueEventsService;
let uniqEmail: (p: string) => string;

async function makeDoctor(
  admin: Awaited<ReturnType<HarnessType['clinic']>>['admin'],
  clinicId: string,
  branchId: string,
  name: string,
  consultationMinutes = 20,
) {
  const res = await admin.post('/doctors', {
    email: uniqEmail('tq-doc'),
    displayName: name,
    specialization: 'General medicine',
    branchIds: [branchId],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const client = await h.accept(res.body.invitation, clinicId);
  const docId = res.body.doctor.id as string;
  const sched = await admin.put(`/doctors/${docId}/schedule`, {
    effectiveFrom: localDay(new Date(), 'Asia/Kolkata'),
    consultationMinutes,
    bufferMinutes: 0,
    slotIntervalMinutes: consultationMinutes,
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
  queueEvents = h.app.get(QueueEventsService);
});

afterAll(() => h.stop());

describe('DocDin Clinic Token & Live Queue Management Module', () => {
  it('generates concurrent formatted tokens, prevents duplicate active tokens, respects prefix/resetPolicy, and enforces RBAC', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Main OPD' });
    const { docId: docA, client: docAClient } = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Token A', 15);
    const { docId: docB } = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Token B', 15);
    const recep = await h.staff(c, ['RECEPTIONIST']);

    // RBAC: receptionist cannot update queue settings or manage TV display tokens
    expect((await recep.client.put('/queue/settings', { tokenPrefix: 'NOPE' })).status).toBe(403);
    expect((await recep.client.post('/queue/display-tokens', { label: 'Blocked' })).status).toBe(403);
    expect((await docAClient.put('/queue/settings', { tokenPrefix: 'NOPE' })).status).toBe(403);

    // Admin configures prefix, padding, doctor room, and syncAppointmentOnComplete=false
    const cfgRes = await c.admin.put('/queue/settings', {
      tokenPrefix: 'OPD',
      numberPadding: 3,
      resetPolicy: 'DAILY',
      defaultConsultationMinutes: 15,
      syncAppointmentOnComplete: false,
      tvShowNextCount: 4,
      tvAudioEnabled: false,
      doctorRooms: [{ branchId: br.body.id, doctorProfileId: docA, consultationRoom: 'Room 101', tokenPrefix: 'DA' }],
    });
    expect(cfgRes.status, JSON.stringify(cfgRes.body)).toBe(200);
    expect(cfgRes.body.effective.tokenPrefix).toBe('OPD');
    expect(cfgRes.body.effective.syncAppointmentOnComplete).toBe(false);
    expect(cfgRes.body.doctorRooms[0].consultationRoom).toBe('Room 101');

    // Receptionist creates 2 concurrent walk-in tokens
    const [w1, w2] = await Promise.all([
      recep.client.post('/appointments/walk-in', {
        branchId: br.body.id, doctorId: docA, patientName: 'Token Patient One', patientPhone: '+919879900001',
      }),
      recep.client.post('/appointments/walk-in', {
        branchId: br.body.id, doctorId: docA, patientName: 'Token Patient Two', patientPhone: '+919879900002',
      }),
    ]);
    expect(w1.status, JSON.stringify(w1.body)).toBe(201);
    expect(w2.status, JSON.stringify(w2.body)).toBe(201);
    const codes = new Set([w1.body.queueEntry.tokenCode, w2.body.queueEntry.tokenCode]);
    expect(codes).toEqual(new Set(['DA-001', 'DA-002']));
    expect(w1.body.queueEntry.consultationRoom).toBe('Room 101');
    expect(w1.body.queueEntry.trackingPath).toMatch(/^\/q\/[A-Za-z0-9_-]{20,}$/);

    // Duplicate token for the same appointment rejected
    const dupCheckIn = await recep.client.post(`/appointments/${w1.body.appointment.id}/check-in`, { allowLate: true });
    expect(dupCheckIn.status).toBe(409);

    // Doctor A cannot manage Doctor B's queue session
    expect((await docAClient.post('/queue/sessions/status', { branchId: br.body.id, doctorId: docB, status: 'PAUSED' })).status).toBe(403);
  });

  it('supports SKIPPED, RE-CALL, REORDER, CANCELLED, NO_SHOW, immutable history, SSE events, and syncAppointmentOnComplete=false', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Flow Branch' });
    const { docId } = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Flow', 20);
    const recep = await h.staff(c, ['RECEPTIONIST']);

    expect((await c.admin.put('/queue/settings', { syncAppointmentOnComplete: false })).status).toBe(200);

    const w1 = await recep.client.post('/appointments/walk-in', { branchId: br.body.id, doctorId: docId, patientName: 'Flow One' });
    const w2 = await recep.client.post('/appointments/walk-in', { branchId: br.body.id, doctorId: docId, patientName: 'Flow Two' });
    const w3 = await recep.client.post('/appointments/walk-in', { branchId: br.body.id, doctorId: docId, patientName: 'Flow Three' });
    const q1 = w1.body.queueEntry.id as string;
    const q2 = w2.body.queueEntry.id as string;
    const q3 = w3.body.queueEntry.id as string;

    const received: QueueStreamEvent[] = [];
    const unsub = queueEvents.subscribe(c.id, (evt) => received.push(evt));
    try {
      // Reorder q2 ahead of q1 within same priority tier
      const reord = await recep.client.post(`/patient-queue/${q2}/reorder`, { manualOrderOffset: -5, reason: 'Senior citizen assistance' });
      expect(reord.status, JSON.stringify(reord.body)).toBe(200);

      // call-next picks q2 first!
      const called = await recep.client.post('/patient-queue/call-next', { branchId: br.body.id, doctorId: docId });
      expect(called.status).toBe(200);
      expect(called.body.id).toBe(q2);

      // Re-call increments recallCount
      const recalled = await recep.client.post(`/patient-queue/${q2}/recall`, { reason: 'Second announcement' });
      expect(recalled.status).toBe(200);
      expect(recalled.body.recallCount).toBe(1);

      // Skip -> recall -> start-consultation -> complete
      expect((await recep.client.post(`/patient-queue/${q2}/skip`, { reason: 'Stepped outside' })).status).toBe(200);
      expect((await recep.client.post(`/patient-queue/${q2}/recall`, {})).status).toBe(200);
      expect((await recep.client.post(`/patient-queue/${q2}/start-consultation`, {})).status).toBe(200);
      expect((await recep.client.post(`/patient-queue/${q2}/complete`, {})).status).toBe(200);

      // Because syncAppointmentOnComplete=false, appointment MUST remain CONFIRMED!
      const appt2 = await c.admin.get(`/appointments/${w2.body.appointment.id}`);
      expect(appt2.body.status).toBe('CONFIRMED');

      // Cancel q1 & mark q3 no-show
      expect((await recep.client.post(`/patient-queue/${q1}/cancel`, { reason: 'Left early' })).status).toBe(200);
      expect((await recep.client.post(`/patient-queue/${q3}/no-show`, { reason: 'Did not respond' })).status).toBe(200);

      // History captures every single transition
      const hist = await recep.client.get(`/patient-queue/${q2}/history`);
      expect(hist.status).toBe(200);
      const actions = hist.body.map((hRow: { action: string }) => hRow.action);
      expect(actions).toContain('queue.token_issued');
      expect(actions).toContain('queue.reordered');
      expect(actions).toContain('queue.recalled');
      expect(actions).toContain('queue.skipped');
      expect(actions).toContain('queue.completed');

      // SSE events emitted for live screens
      expect(received.some((e) => e.event === 'queue.recalled')).toBe(true);
      expect(received.some((e) => e.event === 'queue.skipped')).toBe(true);
      expect(received.some((e) => e.event === 'queue.completed')).toBe(true);
      expect(received.some((e) => e.event === 'queue.cancelled')).toBe(true);
      expect(received.some((e) => e.event === 'queue.no_show')).toBe(true);

      // Aaj Ka Hisaab daily summary matches real DB counts
      const summary = await recep.client.get('/patient-queue/summary');
      expect(summary.status).toBe(200);
      expect(summary.body.totals.total).toBe(3);
      expect(summary.body.totals.completed).toBe(1);
      expect(summary.body.totals.cancelled).toBe(1);
      expect(summary.body.totals.noShow).toBe(1);
      expect(summary.body.byDoctor[0].displayName).toBe('Dr. Flow');
      expect(summary.body.byBranch[0].name).toBe('Flow Branch');
    } finally {
      unsub();
    }
  });

  it('protects public Patient Mera Number and TV Display with opaque revocable tokens and zero PII leakage', async () => {
    const c = await h.clinic();
    const otherClinic = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Display Branch' });
    const { docId } = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Public', 15);
    await c.admin.put('/queue/settings', {
      doctorRooms: [{ branchId: br.body.id, doctorProfileId: docId, consultationRoom: 'Chamber 3' }],
      tvAnnouncementText: 'Please keep your token ready.',
    });

    const wi1 = await c.admin.post('/appointments/walk-in', {
      branchId: br.body.id, doctorId: docId, patientName: 'SECRET_NAME_ALPHA', patientPhone: '+919879911111', visitReason: 'Confidential rash',
    });
    const wi2 = await c.admin.post('/appointments/walk-in', {
      branchId: br.body.id, doctorId: docId, patientName: 'SECRET_NAME_BETA', patientPhone: '+919879922222', visitReason: 'Confidential fever',
    });

    const q1Token = (wi1.body.queueEntry.trackingPath as string).split('/q/')[1];
    const q2Token = (wi2.body.queueEntry.trackingPath as string).split('/q/')[1];

    // Sequential or guessed token rejected with 404
    expect((await h.client().get('/public/queue/track/T-001')).status).toBe(404);
    expect((await h.client().get('/public/queue/track/1')).status).toBe(404);
    expect((await h.client().get('/public/queue/display/invalid-token')).status).toBe(404);

    // Move wi1 to CALLED
    expect((await c.admin.post(`/patient-queue/${wi1.body.queueEntry.id}/call`, {})).status).toBe(200);

    // Patient Mera Number for wi2 shows position & estimate, ZERO other-patient PII or medical info
    const track = await h.client().get(`/public/queue/track/${q2Token}`);
    expect(track.status, JSON.stringify(track.body)).toBe(200);
    const trackRaw = JSON.stringify(track.body);
    expect(track.body.currentServingToken).toBe('T-001');
    expect(track.body.tokenCode).toBe('T-002');
    expect(track.body.patientsAhead).toBe(1);
    expect(track.body.consultationRoom).toBe('Chamber 3');
    expect(track.body.estimatedWait.isEstimate).toBe(true);
    expect(trackRaw).not.toContain('SECRET_NAME_ALPHA');
    expect(trackRaw).not.toContain('SECRET_NAME_BETA');
    expect(trackRaw).not.toContain('9879911111');
    expect(trackRaw).not.toContain('Confidential');

    // Create revocable TV display token
    const disp = await c.admin.post('/queue/display-tokens', { label: 'Main Lobby TV', branchId: br.body.id });
    expect(disp.status, JSON.stringify(disp.body)).toBe(201);
    const tvToken = disp.body.token as string;

    const board = await h.client().get(`/public/queue/display/${tvToken}`);
    expect(board.status, JSON.stringify(board.body)).toBe(200);
    const boardRaw = JSON.stringify(board.body);
    expect(board.body.featured.current.tokenCode).toBe('T-001');
    expect(board.body.announcementText).toBe('Please keep your token ready.');
    expect(boardRaw).not.toContain('SECRET_NAME_ALPHA');
    expect(boardRaw).not.toContain('SECRET_NAME_BETA');
    expect(boardRaw).not.toContain('98799');
    expect(boardRaw).not.toContain('Confidential');
    expect(boardRaw).not.toContain(wi1.body.appointment.appointmentNumber);

    // Other clinic cannot revoke this clinic's display token
    expect((await otherClinic.admin.call('delete', `/queue/display-tokens/${disp.body.id}`)).status).toBe(404);

    // Revoking immediately blocks public TV access
    expect((await c.admin.call('delete', `/queue/display-tokens/${disp.body.id}`)).status).toBe(200);
    expect((await h.client().get(`/public/queue/display/${tvToken}`)).status).toBe(404);

    // Disabling patient tracking blocks public Mera Number immediately
    expect((await c.admin.put('/queue/settings', { patientAccessEnabled: false })).status).toBe(200);
    expect((await h.client().get(`/public/queue/track/${q1Token}`)).status).toBe(403);
  });

  it('syncs eligible appointments, appointment cancellation, and continuous numbering (resetPolicy NEVER)', async () => {
    const c = await h.clinic();
    const br = await c.admin.post('/clinic/branches', { name: 'Appt Sync Branch' });
    const { docId } = await makeDoctor(c.admin, c.id, br.body.id, 'Dr. Sync', 30);
    const p1 = await c.admin.post('/clinic/patients', { fullName: 'Booked One', phone: '+919879933331' });
    const p2 = await c.admin.post('/clinic/patients', { fullName: 'Booked Two', phone: '+919879933332' });

    expect((await c.admin.put('/queue/settings', { tokenPrefix: 'C', resetPolicy: 'NEVER', numberPadding: 4 })).status).toBe(200);

    const start1 = new Date(Math.ceil((Date.now() + 10 * 60_000) / (30 * 60_000)) * (30 * 60_000));
    const start2 = new Date(start1.getTime() + 30 * 60_000);
    const a1 = await appointments.createExternalBooking(c.id, {
      branchId: br.body.id, doctorId: docId, patientId: p1.body.id, startsAt: start1, source: 'WHATSAPP', idempotencyKey: `tq-a1-${randomUUID()}`,
    });
    const a2 = await appointments.createExternalBooking(c.id, {
      branchId: br.body.id, doctorId: docId, patientId: p2.body.id, startsAt: start2, source: 'WHATSAPP', idempotencyKey: `tq-a2-${randomUUID()}`,
    });
    expect((await c.admin.post(`/appointments/${a1.id}/approve`, {})).status).toBe(200);
    expect((await c.admin.post(`/appointments/${a2.id}/approve`, {})).status).toBe(200);

    // Eligible appointments list contains both un-checked-in appointments
    const day = localDay(start1, 'Asia/Kolkata');
    const eligible = await c.admin.get(`/patient-queue/eligible-appointments?date=${day}&branchId=${br.body.id}`);
    expect(eligible.status).toBe(200);
    expect(eligible.body.items.map((i: { id: string }) => i.id)).toEqual(expect.arrayContaining([a1.id, a2.id]));

    // Check in a1 on day 1 -> C-0001; check in a2 via synthetic next-day sequence check -> C-0002!
    const ci1 = await c.admin.post(`/appointments/${a1.id}/check-in`, { allowLate: true });
    expect(ci1.status).toBe(200);
    expect(ci1.body.queueEntry.tokenCode).toBe('C-0001');

    // Move a2's start to next day and verify continuous sequence NEVER resets!
    const nextDayStart = new Date(start2.getTime() + 86_400_000);
    await db.tenant({ tenantId: c.id, userId: '' }, (tx) =>
      tx.appointment.update({ where: { id: a2.id }, data: { startsAt: nextDayStart, endsAt: new Date(nextDayStart.getTime() + 30 * 60_000) } }),
    );
    const ci2 = await c.admin.post(`/appointments/${a2.id}/check-in`, { allowLate: true });
    expect(ci2.status).toBe(200);
    expect(ci2.body.queueEntry.tokenCode).toBe('C-0002');

    // Cancelling appointment marks its queue entry CANCELLED and fires live SSE event!
    const events: QueueStreamEvent[] = [];
    const unsub = queueEvents.subscribe(c.id, (evt) => events.push(evt));
    try {
      const cancel = await c.admin.post(`/appointments/${a1.id}/cancel`, { reason: 'Patient called to cancel' });
      expect(cancel.status).toBe(200);
      expect(events.some((e) => e.event === 'queue.cancelled')).toBe(true);
      const qCheck = await c.admin.get(`/appointments/${a1.id}/check-in`);
      expect(qCheck.body.queueEntry.status).toBe('CANCELLED');
    } finally {
      unsub();
    }
  });
});

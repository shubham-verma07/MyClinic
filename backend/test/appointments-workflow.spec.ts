import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localDay } from '../src/modules/scheduling/time.js';
import { Harness, uniqEmail, type Client, type ClinicFixture } from './harness.js';

const MON = '2030-01-07';
const TUE = '2030-01-08';
const TODAY = localDay(new Date(), 'Asia/Kolkata');

let h: Harness;
beforeAll(async () => {
  h = await Harness.start();
});
afterAll(() => h.stop());

interface Fixture {
  clinic: ClinicFixture;
  admin: Client;
  main: string;
  second: string;
  doctor: { id: string; membershipId: string; client: Client };
  otherDoctor: { id: string; membershipId: string; client: Client };
  reception: Client;
  approverReception: Client;
  branchReception: Client;
  dualRole: { id: string; membershipId: string; client: Client };
  patient: { id: string; fullName: string; phone: string };
}

const at = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`).toISOString();

async function setupFixture(): Promise<Fixture> {
  const clinic = await h.clinic();

  const mkBranch = async (name: string) => {
    const res = await clinic.admin.post('/clinic/branches', { name });
    if (res.status !== 201) throw new Error(JSON.stringify(res.body));
    return res.body.id as string;
  };
  const [main, second] = [await mkBranch('Main'), await mkBranch('Second')];

  const mkDoctor = async (
    displayName: string,
    branchIds: string[],
    consultationMinutes = 30,
    extraRoles: string[] = [],
  ) => {
    const res = await clinic.admin.post('/doctors', {
      email: uniqEmail('doc'),
      displayName,
      branchIds,
      consultationMinutes,
    });
    if (res.status !== 201) throw new Error(JSON.stringify(res.body));
    const docId = res.body.doctor.id as string;
    const membershipId = res.body.doctor.membershipId as string;
    if (extraRoles.length > 0) {
      const upd = await clinic.admin.patch(`/clinic/staff/${membershipId}`, { roles: ['DOCTOR', ...extraRoles] });
      if (upd.status !== 200) throw new Error(JSON.stringify(upd.body));
    }
    const client = await h.accept(res.body.invitation, clinic.id);
    return { id: docId, membershipId, client };
  };

  const doctor = await mkDoctor('Dr. Rao', [main, second], 30);
  const otherDoctor = await mkDoctor('Dr. Iyer', [second], 30);
  const dualRole = await mkDoctor('Dr. Dual', [main], 30, ['RECEPTIONIST']);

  const schedRes = await clinic.admin.put(`/doctors/${doctor.id}/schedule`, {
    effectiveFrom: TODAY,
    sessions: [
      { weekday: 1, branchId: main, start: '10:00', end: '13:00' },
      { weekday: 2, branchId: second, start: '14:00', end: '16:00' },
    ],
  });
  if (schedRes.status !== 200) throw new Error(JSON.stringify(schedRes.body));

  const otherSched = await clinic.admin.put(`/doctors/${otherDoctor.id}/schedule`, {
    effectiveFrom: TODAY,
    sessions: [{ weekday: 1, branchId: second, start: '10:00', end: '12:00' }],
  });
  if (otherSched.status !== 200) throw new Error(JSON.stringify(otherSched.body));

  const dualSched = await clinic.admin.put(`/doctors/${dualRole.id}/schedule`, {
    effectiveFrom: TODAY,
    sessions: [{ weekday: 1, branchId: main, start: '10:00', end: '12:00' }],
  });
  if (dualSched.status !== 200) throw new Error(JSON.stringify(dualSched.body));

  const reception = (await h.staff(clinic, ['RECEPTIONIST'])).client;

  const approverStaff = await h.staff(clinic, ['RECEPTIONIST']);
  const grantRes = await clinic.admin.patch(`/clinic/staff/${approverStaff.id}`, { approvesAppointments: true });
  if (grantRes.status !== 200) throw new Error(JSON.stringify(grantRes.body));
  const approverReception = approverStaff.client;

  const brRes = await clinic.admin.post('/clinic/staff', {
    email: uniqEmail('brdesk'),
    displayName: 'Main Desk',
    roles: ['RECEPTIONIST'],
    branchIds: [main],
  });
  if (brRes.status !== 201) throw new Error(JSON.stringify(brRes.body));
  const branchReception = await h.accept(brRes.body.invitation, clinic.id);

  const phone = '+919876543210';
  const patRes = await clinic.admin.post('/clinic/patients', { fullName: 'Asha Verma', phone });
  if (patRes.status !== 201) throw new Error(JSON.stringify(patRes.body));

  return {
    clinic,
    admin: clinic.admin,
    main,
    second,
    doctor,
    otherDoctor,
    reception,
    approverReception,
    branchReception,
    dualRole,
    patient: { id: patRes.body.id as string, fullName: 'Asha Verma', phone },
  };
}

async function bookPending(f: Fixture, doctorId: string, branchId: string, startsAt: string) {
  const res = await f.reception.post('/appointments', {
    doctorId,
    branchId,
    patientId: f.patient.id,
    startsAt,
    notes: 'Private clinical note',
  });
  expect(res.status).toBe(201);
  expect(res.body.status).toBe('PENDING_APPROVAL');
  return res.body;
}

describe('POST /appointments/:id/approve', () => {
  it('approves PENDING_APPROVAL, enforces idempotency with masked phone, writes logs/outbox/audit', async () => {
    const f = await setupFixture();
    const appt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    const otherAppt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:30'));
    const key = `approve-${randomUUID()}`;

    const approved = await f.doctor.client.call('post', `/appointments/${appt.id}/approve`, undefined, {
      'Idempotency-Key': key,
    });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({
      id: appt.id,
      status: 'CONFIRMED',
      decidedBy: f.doctor.membershipId,
      approvalExpiresAt: null,
      patient: { id: f.patient.id, fullName: 'Asha Verma', phone: '••••3210' },
    });
    expect(approved.body.decidedAt).toBeTruthy();

    // Replay with same Idempotency-Key returns same body without storing plaintext phone
    const replay = await f.doctor.client.call('post', `/appointments/${appt.id}/approve`, undefined, {
      'Idempotency-Key': key,
    });
    expect(replay.status).toBe(200);
    expect(replay.body.status).toBe('CONFIRMED');
    expect(replay.body.decidedAt).toBe(approved.body.decidedAt);

    const { rows: idemRows } = await h.owner.query(
      `SELECT response_body FROM idempotency_records WHERE tenant_id = $1 AND scope = 'appointments.approve' AND idempotency_key = $2`,
      [f.clinic.id, key],
    );
    expect(idemRows).toHaveLength(1);
    expect(JSON.stringify(idemRows[0].response_body)).not.toContain('9876543210');

    // Reusing key on another appointment fails with IDEMPOTENCY_KEY_REUSED
    const reused = await f.doctor.client.call('post', `/appointments/${otherAppt.id}/approve`, undefined, {
      'Idempotency-Key': key,
    });
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    // Unauthorized actors cannot replay or probe another actor's Idempotency-Key
    const otherDocReplay = await f.otherDoctor.client.call('post', `/appointments/${appt.id}/approve`, undefined, {
      'Idempotency-Key': key,
    });
    expect(otherDocReplay.status).toBe(404);
    const otherDocProbe = await f.otherDoctor.client.call('post', `/appointments/${otherAppt.id}/approve`, undefined, {
      'Idempotency-Key': key,
    });
    expect(otherDocProbe.status).toBe(404);

    const dualReplay = await f.dualRole.client.call('post', `/appointments/${appt.id}/approve`, undefined, {
      'Idempotency-Key': key,
    });
    expect(dualReplay.status).toBe(403);
    expect(dualReplay.body.error.code).toBe('APPROVAL_FORBIDDEN');
    const dualProbe = await f.dualRole.client.call('post', `/appointments/${otherAppt.id}/approve`, undefined, {
      'Idempotency-Key': key,
    });
    expect(dualProbe.status).toBe(403);
    expect(dualProbe.body.error.code).toBe('APPROVAL_FORBIDDEN');

    // Status log, outbox, audit
    const { rows: logs } = await h.owner.query(
      `SELECT from_status, to_status, actor_type FROM appointment_status_logs WHERE tenant_id = $1 AND appointment_id = $2 ORDER BY created_at`,
      [f.clinic.id, appt.id],
    );
    expect(logs.at(-1)).toEqual({ from_status: 'PENDING_APPROVAL', to_status: 'CONFIRMED', actor_type: 'USER' });

    const { rows: jobs } = await h.owner.query(
      `SELECT event_type, payload FROM notification_jobs WHERE tenant_id = $1 AND payload->>'appointmentId' = $2`,
      [f.clinic.id, appt.id],
    );
    expect(jobs.map((j) => j.event_type)).toContain('appointment.approved');
    expect(JSON.stringify(jobs)).not.toContain('9876543210');
    expect(JSON.stringify(jobs)).not.toContain('Private clinical note');

    const { rows: audits } = await h.owner.query(
      `SELECT action FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2`,
      [f.clinic.id, appt.id],
    );
    expect(audits.map((a) => a.action)).toContain('appointment.approved');

    // Re-approving without key fails with INVALID_TRANSITION
    const again = await f.admin.post(`/appointments/${appt.id}/approve`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('enforces canApprove for pure receptionist, approver receptionist, other doctor, and dual-role doctor+receptionist', async () => {
    const f = await setupFixture();
    const raoAppt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    const dualAppt = await bookPending(f, f.dualRole.id, f.main, at(MON, '10:00'));
    const secondAppt = await bookPending(f, f.doctor.id, f.second, at(TUE, '14:00'));

    // Pure receptionist lacks appointment:approve
    expect((await f.reception.post(`/appointments/${raoAppt.id}/approve`)).status).toBe(403);

    // Other doctor is scoped out -> 404
    expect((await f.otherDoctor.client.post(`/appointments/${raoAppt.id}/approve`)).status).toBe(404);

    // Dual-role DOCTOR+RECEPTIONIST without approvesAppointments cannot approve Dr. Rao's appointment
    const dualCross = await f.dualRole.client.post(`/appointments/${raoAppt.id}/approve`);
    expect(dualCross.status).toBe(403);
    expect(dualCross.body.error.code).toBe('APPROVAL_FORBIDDEN');

    // Dual-role CAN approve own appointment
    expect((await f.dualRole.client.post(`/appointments/${dualAppt.id}/approve`)).status).toBe(200);

    // Receptionist with approvesAppointments CAN approve another doctor's appointment
    const appr = await f.approverReception.post(`/appointments/${secondAppt.id}/approve`);
    expect(appr.status).toBe(200);
    expect(appr.body.status).toBe('CONFIRMED');
  });

  it('commits EXPIRED transition inline when approvalExpiresAt has passed and returns 409 APPOINTMENT_EXPIRED', async () => {
    const f = await setupFixture();
    const appt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    await h.owner.query(
      `UPDATE appointments SET approval_expires_at = now() - interval '1 minute' WHERE id = $1`,
      [appt.id],
    );

    const key = `exp-${randomUUID()}`;
    const res = await f.admin.call('post', `/appointments/${appt.id}/approve`, undefined, { 'Idempotency-Key': key });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('APPOINTMENT_EXPIRED');

    // Verify EXPIRED committed even though HTTP status was 409
    const { rows: [row] } = await h.owner.query(
      `SELECT status, approval_expires_at FROM appointments WHERE id = $1`,
      [appt.id],
    );
    expect(row.status).toBe('EXPIRED');
    expect(row.approval_expires_at).toBeNull();

    const { rows: logs } = await h.owner.query(
      `SELECT from_status, to_status, actor_type FROM appointment_status_logs WHERE tenant_id = $1 AND appointment_id = $2 ORDER BY created_at`,
      [f.clinic.id, appt.id],
    );
    expect(logs.at(-1)).toEqual({ from_status: 'PENDING_APPROVAL', to_status: 'EXPIRED', actor_type: 'SYSTEM' });

    const { rows: jobs } = await h.owner.query(
      `SELECT event_type FROM notification_jobs WHERE tenant_id = $1 AND payload->>'appointmentId' = $2`,
      [f.clinic.id, appt.id],
    );
    expect(jobs.map((j) => j.event_type)).toContain('appointment.expired');

    const { rows: audits } = await h.owner.query(
      `SELECT action, actor_type FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2 AND action = 'appointment.expired'`,
      [f.clinic.id, appt.id],
    );
    expect(audits).toEqual([{ action: 'appointment.expired', actor_type: 'SYSTEM' }]);

    // Idempotent retry returns same APPOINTMENT_EXPIRED; fresh request returns INVALID_TRANSITION
    const retry = await f.admin.call('post', `/appointments/${appt.id}/approve`, undefined, { 'Idempotency-Key': key });
    expect(retry.status).toBe(409);
    expect(retry.body.error.code).toBe('APPOINTMENT_EXPIRED');

    const fresh = await f.admin.post(`/appointments/${appt.id}/approve`);
    expect(fresh.status).toBe(409);
    expect(fresh.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('returns 409 SLOT_CONFLICT with reason when schedule/leave overtakes the pending slot', async () => {
    const f = await setupFixture();
    const appt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));

    const leave = await f.admin.post(`/doctors/${f.doctor.id}/leaves`, {
      duration: 'FULL_DAY',
      category: 'PERSONAL',
      startDate: MON,
      endDate: MON,
    });
    expect(leave.status).toBe(201);

    const res = await f.admin.post(`/appointments/${appt.id}/approve`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLOT_CONFLICT');
    expect(res.body.error.message.toLowerCase()).toContain('leave');

    // Appointment stays PENDING_APPROVAL
    const { rows: [row] } = await h.owner.query(`SELECT status FROM appointments WHERE id = $1`, [appt.id]);
    expect(row.status).toBe('PENDING_APPROVAL');
  });
});

describe('POST /appointments/:id/reject', () => {
  it('validates required reason and rejects PENDING_APPROVAL terminally while releasing holds', async () => {
    const f = await setupFixture();
    const appt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));

    // Attach an open hold to verify cleanup on rejection
    const holdId = randomUUID();
    const { rows: [hold] } = await h.owner.query(
      `INSERT INTO appointment_holds (id, tenant_id, doctor_profile_id, branch_id, appointment_id, kind, starts_at, ends_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'APPROVAL', $6, $7, now() + interval '10 minutes') RETURNING id`,
      [holdId, f.clinic.id, f.doctor.id, f.main, appt.id, at(MON, '11:00'), at(MON, '11:30')],
    );

    expect((await f.admin.post(`/appointments/${appt.id}/reject`, {})).status).toBe(400);
    expect((await f.admin.post(`/appointments/${appt.id}/reject`, { reason: '   ' })).status).toBe(400);
    expect((await f.reception.post(`/appointments/${appt.id}/reject`, { reason: 'Busy' })).status).toBe(403);
    expect((await f.dualRole.client.post(`/appointments/${appt.id}/reject`, { reason: 'Busy' })).status).toBe(403);

    const res = await f.doctor.client.post(`/appointments/${appt.id}/reject`, { reason: 'Doctor unavailable' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: appt.id,
      status: 'REJECTED',
      approvalExpiresAt: null,
      decidedBy: f.doctor.membershipId,
      decisionReason: 'Doctor unavailable',
    });

    const { rows: holds } = await h.owner.query(`SELECT id FROM appointment_holds WHERE id = $1`, [hold.id]);
    expect(holds).toHaveLength(0);

    const { rows: jobs } = await h.owner.query(
      `SELECT event_type, payload FROM notification_jobs WHERE tenant_id = $1 AND payload->>'appointmentId' = $2`,
      [f.clinic.id, appt.id],
    );
    expect(jobs.map((j) => j.event_type)).toContain('appointment.rejected');

    // Terminal state rejects subsequent transitions
    expect((await f.admin.post(`/appointments/${appt.id}/approve`)).body.error.code).toBe('INVALID_TRANSITION');
    expect((await f.admin.post(`/appointments/${appt.id}/reject`, { reason: 'Again' })).body.error.code).toBe('INVALID_TRANSITION');
    expect((await f.admin.post(`/appointments/${appt.id}/complete`)).body.error.code).toBe('INVALID_TRANSITION');
    expect((await f.admin.post(`/appointments/${appt.id}/no-show`)).body.error.code).toBe('INVALID_TRANSITION');
  });

  it('restores CONFIRMED on RESCHEDULE_REQUESTED rejection without touching original slot and releases hold', async () => {
    const f = await setupFixture();
    const appt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    expect((await f.admin.post(`/appointments/${appt.id}/approve`)).status).toBe(200);

    // Rejecting a plain CONFIRMED appointment is forbidden
    const rejectConfirmed = await f.admin.post(`/appointments/${appt.id}/reject`, { reason: 'Nope' });
    expect(rejectConfirmed.status).toBe(409);
    expect(rejectConfirmed.body.error.code).toBe('INVALID_TRANSITION');

    // Simulate RESCHEDULE_REQUESTED with a RESCHEDULE hold and pending request row
    const { rows: [hold] } = await h.owner.query(
      `INSERT INTO appointment_holds (id, tenant_id, doctor_profile_id, branch_id, appointment_id, kind, starts_at, ends_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'RESCHEDULE', $6, $7, now() + interval '10 minutes') RETURNING id`,
      [randomUUID(), f.clinic.id, f.doctor.id, f.second, appt.id, at(TUE, '14:00'), at(TUE, '14:30')],
    );
    const { rows: [reqRow] } = await h.owner.query(
      `INSERT INTO appointment_reschedule_requests
         (id, tenant_id, appointment_id, status, previous_status, initiated_by_role, previous_branch_id, previous_starts_at, previous_ends_at, proposed_branch_id, proposed_starts_at, proposed_ends_at, hold_id)
       VALUES ($1, $2, $3, 'PENDING', 'CONFIRMED', 'PATIENT', $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [randomUUID(), f.clinic.id, appt.id, f.main, at(MON, '10:00'), at(MON, '10:30'), f.second, at(TUE, '14:00'), at(TUE, '14:30'), hold.id],
    );
    await h.owner.query(`UPDATE appointments SET status = 'RESCHEDULE_REQUESTED' WHERE id = $1`, [appt.id]);

    const res = await f.admin.post(`/appointments/${appt.id}/reject`, { reason: 'Proposed slot declined' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('CONFIRMED');
    expect(res.body.branch.id).toBe(f.main);
    expect(new Date(res.body.startsAt).toISOString()).toBe(at(MON, '10:00'));

    const { rows: [reqAfter] } = await h.owner.query(
      `SELECT status, decision_note, decided_at FROM appointment_reschedule_requests WHERE id = $1`,
      [reqRow.id],
    );
    expect(reqAfter.status).toBe('REJECTED');
    expect(reqAfter.decision_note).toBe('Proposed slot declined');
    expect(reqAfter.decided_at).toBeTruthy();

    const { rows: holds } = await h.owner.query(`SELECT id FROM appointment_holds WHERE id = $1`, [hold.id]);
    expect(holds).toHaveLength(0);
  });

  it('expires appointment when rejecting RESCHEDULE_REQUESTED whose previousStatus PENDING_APPROVAL lapsed', async () => {
    const f = await setupFixture();
    const appt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));

    const { rows: [hold] } = await h.owner.query(
      `INSERT INTO appointment_holds (id, tenant_id, doctor_profile_id, branch_id, appointment_id, kind, starts_at, ends_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'RESCHEDULE', $6, $7, now() + interval '10 minutes') RETURNING id`,
      [randomUUID(), f.clinic.id, f.doctor.id, f.second, appt.id, at(TUE, '14:00'), at(TUE, '14:30')],
    );
    const { rows: [reqRow] } = await h.owner.query(
      `INSERT INTO appointment_reschedule_requests
         (id, tenant_id, appointment_id, status, previous_status, initiated_by_role, previous_branch_id, previous_starts_at, previous_ends_at, proposed_branch_id, proposed_starts_at, proposed_ends_at, hold_id)
       VALUES ($1, $2, $3, 'PENDING', 'PENDING_APPROVAL', 'PATIENT', $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [randomUUID(), f.clinic.id, appt.id, f.main, at(MON, '10:00'), at(MON, '10:30'), f.second, at(TUE, '14:00'), at(TUE, '14:30'), hold.id],
    );
    await h.owner.query(
      `UPDATE appointments SET status = 'RESCHEDULE_REQUESTED', approval_expires_at = now() - interval '1 minute' WHERE id = $1`,
      [appt.id],
    );

    const res = await f.admin.post(`/appointments/${appt.id}/reject`, { reason: 'Cannot reschedule' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('EXPIRED');

    const { rows: [reqAfter] } = await h.owner.query(
      `SELECT status FROM appointment_reschedule_requests WHERE id = $1`,
      [reqRow.id],
    );
    expect(reqAfter.status).toBe('REJECTED');
    const { rows: holds } = await h.owner.query(`SELECT id FROM appointment_holds WHERE id = $1`, [hold.id]);
    expect(holds).toHaveLength(0);

    const { rows: jobs } = await h.owner.query(
      `SELECT event_type FROM notification_jobs WHERE tenant_id = $1 AND payload->>'appointmentId' = $2`,
      [f.clinic.id, appt.id],
    );
    expect(jobs.map((j) => j.event_type)).toContain('appointment.expired');
  });
});

describe('POST /appointments/:id/complete & /no-show', () => {
  it('enforces TOO_EARLY, CONFIRMED-only, branch/doctor scope, and terminal transitions', async () => {
    const f = await setupFixture();
    const pending = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    const futureConfirmed = await bookPending(f, f.doctor.id, f.main, at(MON, '10:30'));
    const readyComplete = await bookPending(f, f.doctor.id, f.main, at(MON, '11:00'));
    const readyNoShow = await bookPending(f, f.doctor.id, f.second, at(TUE, '14:00'));

    expect((await f.admin.post(`/appointments/${futureConfirmed.id}/approve`)).status).toBe(200);
    expect((await f.admin.post(`/appointments/${readyComplete.id}/approve`)).status).toBe(200);
    expect((await f.admin.post(`/appointments/${readyNoShow.id}/approve`)).status).toBe(200);

    // Move past start times to non-overlapping slots so appointments_no_overlap is satisfied
    await h.owner.query(
      `UPDATE appointments SET starts_at = now() - interval '3 hours', ends_at = now() - interval '150 minutes' WHERE id = $1`,
      [pending.id],
    );
    await h.owner.query(
      `UPDATE appointments SET starts_at = now() - interval '2 hours', ends_at = now() - interval '90 minutes' WHERE id = $1`,
      [readyComplete.id],
    );
    await h.owner.query(
      `UPDATE appointments SET starts_at = now() - interval '1 hour', ends_at = now() - interval '30 minutes' WHERE id = $1`,
      [readyNoShow.id],
    );

    // PENDING_APPROVAL cannot be completed or marked no-show
    expect((await f.admin.post(`/appointments/${pending.id}/complete`)).body.error.code).toBe('INVALID_TRANSITION');
    expect((await f.admin.post(`/appointments/${pending.id}/no-show`)).body.error.code).toBe('INVALID_TRANSITION');

    // Future CONFIRMED fails with 409 TOO_EARLY
    const earlyComplete = await f.admin.post(`/appointments/${futureConfirmed.id}/complete`);
    expect(earlyComplete.status).toBe(409);
    expect(earlyComplete.body.error.code).toBe('TOO_EARLY');
    const earlyNoShow = await f.doctor.client.post(`/appointments/${futureConfirmed.id}/no-show`);
    expect(earlyNoShow.status).toBe(409);
    expect(earlyNoShow.body.error.code).toBe('TOO_EARLY');

    // Other doctor gets 404; branch-scoped receptionist gets 404 on Second branch
    expect((await f.otherDoctor.client.post(`/appointments/${readyComplete.id}/complete`)).status).toBe(404);
    expect((await f.branchReception.post(`/appointments/${readyNoShow.id}/no-show`)).status).toBe(404);

    // Owning doctor marks readyComplete as COMPLETED
    const comp = await f.doctor.client.post(`/appointments/${readyComplete.id}/complete`);
    expect(comp.status).toBe(200);
    expect(comp.body.status).toBe('COMPLETED');
    expect(comp.body.completedAt).toBeTruthy();

    // Receptionist marks readyNoShow as NO_SHOW
    const ns = await f.reception.post(`/appointments/${readyNoShow.id}/no-show`);
    expect(ns.status).toBe(200);
    expect(ns.body.status).toBe('NO_SHOW');
    expect(ns.body.noShowAt).toBeTruthy();

    // Outbox & audit events recorded
    const { rows: compJobs } = await h.owner.query(
      `SELECT event_type FROM notification_jobs WHERE tenant_id = $1 AND payload->>'appointmentId' = $2`,
      [f.clinic.id, readyComplete.id],
    );
    expect(compJobs.map((j) => j.event_type)).toContain('appointment.completed');
    const { rows: nsJobs } = await h.owner.query(
      `SELECT event_type FROM notification_jobs WHERE tenant_id = $1 AND payload->>'appointmentId' = $2`,
      [f.clinic.id, readyNoShow.id],
    );
    expect(nsJobs.map((j) => j.event_type)).toContain('appointment.no_show');

    // Terminal transitions rejected
    expect((await f.admin.post(`/appointments/${readyComplete.id}/no-show`)).body.error.code).toBe('INVALID_TRANSITION');
    expect((await f.admin.post(`/appointments/${readyNoShow.id}/complete`)).body.error.code).toBe('INVALID_TRANSITION');
    expect((await f.admin.post(`/appointments/${readyComplete.id}/approve`)).body.error.code).toBe('INVALID_TRANSITION');
    expect((await f.admin.post(`/appointments/${readyComplete.id}/reject`, { reason: 'Late' })).body.error.code).toBe('INVALID_TRANSITION');
  });
});

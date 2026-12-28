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

describe('POST /appointments/:id/reschedule-request', () => {
  it('honors reschedulePolicy NONE, APPROVAL, and DIRECT for doctors/patients and lets staff bypass NONE', async () => {
    const f = await setupFixture();
    const appt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    expect((await f.admin.post(`/appointments/${appt.id}/approve`)).status).toBe(200);

    // NONE: doctor and asPatient are blocked; admin/receptionist may still propose or swap directly
    expect((await f.admin.patch('/scheduling-settings', { reschedulePolicy: 'NONE' })).status).toBe(200);
    const docBlocked = await f.doctor.client.post(`/appointments/${appt.id}/reschedule-request`, {
      branchId: f.second,
      startsAt: at(TUE, '14:00'),
      reason: 'Need afternoon',
    });
    expect(docBlocked.status).toBe(403);
    expect(docBlocked.body.error.code).toBe('RESCHEDULE_DISABLED');

    const patBlocked = await f.admin.post(`/appointments/${appt.id}/reschedule-request`, {
      branchId: f.second,
      startsAt: at(TUE, '14:00'),
      asPatient: true,
    });
    expect(patBlocked.status).toBe(403);
    expect(patBlocked.body.error.code).toBe('RESCHEDULE_DISABLED');

    // Admin with branch restriction check: branchReception cannot move to second branch
    const branchBlocked = await f.branchReception.post(`/appointments/${appt.id}/reschedule-request`, {
      branchId: f.second,
      startsAt: at(TUE, '14:00'),
    });
    expect(branchBlocked.status).toBe(404);

    // Admin default under NONE creates a PENDING proposal
    const adminProposal = await f.admin.post(`/appointments/${appt.id}/reschedule-request`, {
      branchId: f.second,
      startsAt: at(TUE, '14:00'),
      reason: 'Clinic move',
    });
    expect(adminProposal.status).toBe(200);
    expect(adminProposal.body.status).toBe('RESCHEDULE_REQUESTED');
    expect(adminProposal.body.rescheduleRequest.status).toBe('PENDING');
    expect(adminProposal.body.rescheduleRequest.previousStatus).toBe('CONFIRMED');
    expect((await f.admin.post(`/appointments/${appt.id}/reject`, { reason: 'Undo' })).status).toBe(200);

    // APPROVAL: doctor creates PENDING request + RESCHEDULE hold; original slot stays untouched
    expect((await f.admin.patch('/scheduling-settings', { reschedulePolicy: 'APPROVAL', approvalExpiryMinutes: 20 })).status).toBe(200);
    const pendingResched = await f.doctor.client.post(`/appointments/${appt.id}/reschedule-request`, {
      branchId: f.second,
      startsAt: at(TUE, '14:00'),
      reason: 'Doctor asked',
      direct: true, // Doctor cannot force direct under APPROVAL
    });
    expect(pendingResched.status).toBe(200);
    expect(pendingResched.body.status).toBe('RESCHEDULE_REQUESTED');
    expect(pendingResched.body.branch.id).toBe(f.main);
    expect(new Date(pendingResched.body.startsAt).toISOString()).toBe(at(MON, '10:00'));
    expect(pendingResched.body.rescheduleRequest).toMatchObject({
      status: 'PENDING',
      previousStatus: 'CONFIRMED',
      initiatedByRole: 'DOCTOR',
    });

    const { rows: holds } = await h.owner.query(
      `SELECT kind, branch_id, starts_at, expires_at FROM appointment_holds WHERE tenant_id = $1 AND appointment_id = $2`,
      [f.clinic.id, appt.id],
    );
    expect(holds).toHaveLength(1);
    expect(holds[0].kind).toBe('RESCHEDULE');
    expect(holds[0].branch_id).toBe(f.second);
    expect(new Date(holds[0].starts_at).toISOString()).toBe(at(TUE, '14:00'));

    const { rows: reqJobs } = await h.owner.query(
      `SELECT event_type FROM notification_jobs WHERE tenant_id = $1 AND payload->>'appointmentId' = $2`,
      [f.clinic.id, appt.id],
    );
    expect(reqJobs.map((j) => j.event_type)).toContain('appointment.reschedule_requested');

    // Rejecting restores CONFIRMED cleanly
    const restored = await f.admin.post(`/appointments/${appt.id}/reject`, { reason: 'Keep Monday' });
    expect(restored.status).toBe(200);
    expect(restored.body.status).toBe('CONFIRMED');
    expect(new Date(restored.body.startsAt).toISOString()).toBe(at(MON, '10:00'));

    // DIRECT: doctor swaps atomically, increments rescheduleCount, records APPROVED request + status log + outbox
    expect((await f.admin.patch('/scheduling-settings', { reschedulePolicy: 'DIRECT' })).status).toBe(200);
    const directRes = await f.doctor.client.post(`/appointments/${appt.id}/reschedule-request`, {
      branchId: f.second,
      startsAt: at(TUE, '14:30'),
      reason: 'Swapping directly',
    });
    expect(directRes.status).toBe(200);
    expect(directRes.body.status).toBe('CONFIRMED');
    expect(directRes.body.branch.id).toBe(f.second);
    expect(new Date(directRes.body.startsAt).toISOString()).toBe(at(TUE, '14:30'));
    expect(directRes.body.rescheduleCount).toBe(1);
    expect(directRes.body.rescheduleRequest.status).toBe('APPROVED');
    expect(new Date(directRes.body.rescheduleRequest.previousStartsAt).toISOString()).toBe(at(MON, '10:00'));
    expect(new Date(directRes.body.rescheduleRequest.proposedStartsAt).toISOString()).toBe(at(TUE, '14:30'));

    const { rows: directJobs } = await h.owner.query(
      `SELECT event_type FROM notification_jobs WHERE tenant_id = $1 AND payload->>'appointmentId' = $2`,
      [f.clinic.id, appt.id],
    );
    expect(directJobs.map((j) => j.event_type)).toContain('appointment.rescheduled');

    // Admin with direct:false still proposes even when policy is DIRECT
    const forcedPending = await f.admin.post(`/appointments/${appt.id}/reschedule-request`, {
      branchId: f.main,
      startsAt: at(MON, '11:00'),
      direct: false,
    });
    expect(forcedPending.status).toBe(200);
    expect(forcedPending.body.status).toBe('RESCHEDULE_REQUESTED');
    expect(forcedPending.body.rescheduleRequest.status).toBe('PENDING');
  });

  it('enforces maxReschedulesPerAppointment and preserves existing appointmentType duration when omitted', async () => {
    const f = await setupFixture();
    const settingsRes = await f.admin.patch('/scheduling-settings', {
      reschedulePolicy: 'DIRECT',
      maxReschedulesPerAppointment: 1,
      appointmentTypes: [{ code: 'LONG', label: 'Long Visit', durationMinutes: 60 }],
    });
    expect(settingsRes.status).toBe(200);

    const booked = await f.reception.post('/appointments', {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:00'),
      appointmentType: 'LONG',
    });
    expect(booked.status).toBe(201);
    expect((await f.admin.post(`/appointments/${booked.body.id}/approve`)).status).toBe(200);

    // Reschedule without appointmentType keeps 60-minute duration
    const first = await f.doctor.client.post(`/appointments/${booked.body.id}/reschedule-request`, {
      branchId: f.second,
      startsAt: at(TUE, '14:00'),
    });
    expect(first.status).toBe(200);
    expect(first.body.rescheduleCount).toBe(1);
    expect(new Date(first.body.endsAt).getTime() - new Date(first.body.startsAt).getTime()).toBe(60 * 60_000);
    expect(first.body.appointmentType).toBe('LONG');

    // Second reschedule hits MAX_RESCHEDULES_REACHED
    const second = await f.admin.post(`/appointments/${booked.body.id}/reschedule-request`, {
      branchId: f.main,
      startsAt: at(MON, '11:00'),
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('MAX_RESCHEDULES_REACHED');
  });

  it('rejects unknown appointmentType, inactive/taken target slots, and invalid status transitions', async () => {
    const f = await setupFixture();
    const appt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    const blocker = await bookPending(f, f.doctor.id, f.main, at(MON, '10:30'));

    const unknownType = await f.admin.post(`/appointments/${appt.id}/reschedule-request`, {
      branchId: f.main,
      startsAt: at(MON, '11:00'),
      appointmentType: 'NOPE',
    });
    expect(unknownType.status).toBe(400);

    const taken = await f.admin.post(`/appointments/${appt.id}/reschedule-request`, {
      branchId: f.main,
      startsAt: at(MON, '10:30'),
    });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('SLOT_TAKEN');

    expect((await f.admin.post(`/appointments/${blocker.id}/reject`, { reason: 'Done' })).status).toBe(200);
    const fromTerminal = await f.admin.post(`/appointments/${blocker.id}/reschedule-request`, {
      branchId: f.main,
      startsAt: at(MON, '11:00'),
    });
    expect(fromTerminal.status).toBe(409);
    expect(fromTerminal.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('prevents non-approvers from bypassing reschedulePolicy or auto-confirming PENDING_APPROVAL (and expires lapsed ones)', async () => {
    const f = await setupFixture();
    const confirmed = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    expect((await f.admin.post(`/appointments/${confirmed.id}/approve`)).status).toBe(200);
    const pending = await bookPending(f, f.doctor.id, f.main, at(MON, '10:30'));
    const pendingExpiry = pending.approvalExpiresAt;
    const expired = await bookPending(f, f.doctor.id, f.main, at(MON, '11:00'));
    await h.owner.query(
      `UPDATE appointments SET approval_expires_at = now() - interval '1 minute' WHERE id = $1`,
      [expired.id],
    );

    // 1. NONE: plain receptionist, dual-role (other doctor), and asPatient are blocked; approver receptionist bypasses
    expect((await f.admin.patch('/scheduling-settings', { reschedulePolicy: 'NONE' })).status).toBe(200);
    for (const [client, extra] of [
      [f.reception, {}],
      [f.dualRole.client, {}],
      [f.admin, { asPatient: true }],
    ] as const) {
      const rConf = await client.post(`/appointments/${confirmed.id}/reschedule-request`, {
        branchId: f.main,
        startsAt: at(MON, '11:30'),
        direct: true,
        ...extra,
      });
      expect(rConf.status).toBe(403);
      expect(rConf.body.error.code).toBe('RESCHEDULE_DISABLED');

      const rPend = await client.post(`/appointments/${pending.id}/reschedule-request`, {
        branchId: f.main,
        startsAt: at(MON, '11:30'),
        direct: true,
        ...extra,
      });
      expect(rPend.status).toBe(403);
      expect(rPend.body.error.code).toBe('RESCHEDULE_DISABLED');

      // Expired appointment must stay untouched when caller lacks permission under NONE
      const rExp = await client.post(`/appointments/${expired.id}/reschedule-request`, {
        branchId: f.main,
        startsAt: at(MON, '11:30'),
        direct: true,
        ...extra,
      });
      expect(rExp.status).toBe(403);
      expect(rExp.body.error.code).toBe('RESCHEDULE_DISABLED');
    }

    const { rows: [stillPendingAfterNone] } = await h.owner.query(
      `SELECT status FROM appointments WHERE id = $1`,
      [expired.id],
    );
    expect(stillPendingAfterNone.status).toBe('PENDING_APPROVAL');

    // Approver receptionist bypasses NONE and can propose or swap directly
    const apprProposal = await f.approverReception.post(`/appointments/${confirmed.id}/reschedule-request`, {
      branchId: f.main,
      startsAt: at(MON, '11:30'),
    });
    expect(apprProposal.status).toBe(200);
    expect(apprProposal.body.status).toBe('RESCHEDULE_REQUESTED');
    expect((await f.approverReception.post(`/appointments/${confirmed.id}/reject`, { reason: 'Undo' })).status).toBe(200);

    // 2. APPROVAL: plain receptionist, dual-role (other doctor), and asPatient cannot force direct:true
    expect((await f.admin.patch('/scheduling-settings', { reschedulePolicy: 'APPROVAL' })).status).toBe(200);
    for (const [client, extra] of [
      [f.reception, {}],
      [f.dualRole.client, {}],
      [f.admin, { asPatient: true }],
    ] as const) {
      const rConf = await client.post(`/appointments/${confirmed.id}/reschedule-request`, {
        branchId: f.main,
        startsAt: at(MON, '11:30'),
        direct: true,
        ...extra,
      });
      expect(rConf.status).toBe(200);
      expect(rConf.body.status).toBe('RESCHEDULE_REQUESTED');
      expect(rConf.body.rescheduleRequest.status).toBe('PENDING');
      expect((await f.admin.post(`/appointments/${confirmed.id}/reject`, { reason: 'Undo' })).status).toBe(200);

      const rPend = await client.post(`/appointments/${pending.id}/reschedule-request`, {
        branchId: f.main,
        startsAt: at(MON, '11:30'),
        direct: true,
        ...extra,
      });
      expect(rPend.status).toBe(200);
      expect(rPend.body.status).toBe('RESCHEDULE_REQUESTED');
      expect(rPend.body.rescheduleRequest.status).toBe('PENDING');
      expect(rPend.body.rescheduleRequest.previousStatus).toBe('PENDING_APPROVAL');
      expect((await f.admin.post(`/appointments/${pending.id}/reject`, { reason: 'Undo' })).status).toBe(200);
    }

    // Proposing on an expired PENDING_APPROVAL under APPROVAL expires it inline
    const expProposal = await f.reception.post(`/appointments/${expired.id}/reschedule-request`, {
      branchId: f.main,
      startsAt: at(MON, '11:30'),
    });
    expect(expProposal.status).toBe(409);
    expect(expProposal.body.error.code).toBe('APPOINTMENT_EXPIRED');
    const { rows: [expiredAfterProp] } = await h.owner.query(
      `SELECT status, approval_expires_at FROM appointments WHERE id = $1`,
      [expired.id],
    );
    expect(expiredAfterProp.status).toBe('EXPIRED');
    expect(expiredAfterProp.approval_expires_at).toBeNull();

    // 3. DIRECT: non-approvers can swap slots but PENDING_APPROVAL must stay PENDING_APPROVAL with approval metadata preserved
    expect((await f.admin.patch('/scheduling-settings', { reschedulePolicy: 'DIRECT', maxReschedulesPerAppointment: 10 })).status).toBe(200);
    const swapSlots = [at(MON, '11:30'), at(MON, '12:00'), at(MON, '12:30')];
    const actors = [
      [f.reception, {}],
      [f.dualRole.client, {}],
      [f.admin, { asPatient: true }],
    ] as const;
    for (let i = 0; i < actors.length; i += 1) {
      const [client, extra] = actors[i];
      const target = swapSlots[i];
      const rPend = await client.post(`/appointments/${pending.id}/reschedule-request`, {
        branchId: f.main,
        startsAt: target,
        ...extra,
      });
      expect(rPend.status).toBe(200);
      expect(rPend.body.status).toBe('PENDING_APPROVAL');
      expect(new Date(rPend.body.startsAt).toISOString()).toBe(target);
      expect(rPend.body.approvalExpiresAt).toBe(pendingExpiry);
      expect(rPend.body.decidedBy).toBeNull();
      expect(rPend.body.decidedAt).toBeNull();

      const { rows: logs } = await h.owner.query(
        `SELECT from_status, to_status FROM appointment_status_logs WHERE tenant_id = $1 AND appointment_id = $2 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [f.clinic.id, pending.id],
      );
      expect(logs[0]).toEqual({ from_status: 'PENDING_APPROVAL', to_status: 'PENDING_APPROVAL' });
    }

    // CONFIRMED stays CONFIRMED on direct swap by non-approvers
    const confSwap = await f.reception.post(`/appointments/${confirmed.id}/reschedule-request`, {
      branchId: f.main,
      startsAt: at(MON, '10:30'),
    });
    expect(confSwap.status).toBe(200);
    expect(confSwap.body.status).toBe('CONFIRMED');
    expect(new Date(confSwap.body.startsAt).toISOString()).toBe(at(MON, '10:30'));

    // Direct swap on an expired PENDING_APPROVAL expires it inline even under DIRECT
    const expiredDirect = await bookPending(f, f.doctor.id, f.main, at(MON, '11:00'));
    await h.owner.query(
      `UPDATE appointments SET approval_expires_at = now() - interval '1 minute' WHERE id = $1`,
      [expiredDirect.id],
    );
    const expDirectRes = await f.admin.post(`/appointments/${expiredDirect.id}/reschedule-request`, {
      branchId: f.main,
      startsAt: at(MON, '11:30'),
      asPatient: true,
    });
    expect(expDirectRes.status).toBe(409);
    expect(expDirectRes.body.error.code).toBe('APPOINTMENT_EXPIRED');
    const { rows: [expDirectRow] } = await h.owner.query(
      `SELECT status, approval_expires_at FROM appointments WHERE id = $1`,
      [expiredDirect.id],
    );
    expect(expDirectRow.status).toBe('EXPIRED');
    expect(expDirectRow.approval_expires_at).toBeNull();

    // Approver receptionist direct-swapping PENDING_APPROVAL DOES transition it to CONFIRMED
    const apprConfirm = await f.approverReception.post(`/appointments/${pending.id}/reschedule-request`, {
      branchId: f.main,
      startsAt: at(MON, '11:30'),
    });
    expect(apprConfirm.status).toBe(200);
    expect(apprConfirm.body.status).toBe('CONFIRMED');
    expect(apprConfirm.body.approvalExpiresAt).toBeNull();
    expect(apprConfirm.body.decidedBy).toBeTruthy();
    expect(apprConfirm.body.decidedAt).toBeTruthy();
  });
});

describe('POST /appointments/:id/suggest-alternative & /approve-reschedule', () => {
  it('suggests alternative from PENDING_APPROVAL (pausing approvalExpiresAt) and CONFIRMED, and restores properly on reject', async () => {
    const f = await setupFixture();
    expect((await f.admin.patch('/scheduling-settings', { approvalExpiryMinutes: 25 })).status).toBe(200);

    const pending = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    const originalExpiry = pending.approvalExpiresAt;
    const confirmed = await bookPending(f, f.doctor.id, f.main, at(MON, '10:30'));
    expect((await f.admin.post(`/appointments/${confirmed.id}/approve`)).status).toBe(200);

    // Pure receptionist and dual-role without approvesAppointments are blocked
    expect((await f.reception.post(`/appointments/${pending.id}/suggest-alternative`, {
      branchId: f.second,
      startsAt: at(TUE, '14:00'),
    })).status).toBe(403);
    expect((await f.dualRole.client.post(`/appointments/${pending.id}/suggest-alternative`, {
      branchId: f.second,
      startsAt: at(TUE, '14:00'),
    })).status).toBe(403);

    // Suggest on PENDING_APPROVAL pauses approvalExpiresAt unchanged
    const altPending = await f.doctor.client.post(`/appointments/${pending.id}/suggest-alternative`, {
      branchId: f.second,
      startsAt: at(TUE, '14:00'),
      reason: 'Can do Tuesday',
    });
    expect(altPending.status).toBe(200);
    expect(altPending.body.status).toBe('RESCHEDULE_REQUESTED');
    expect(altPending.body.approvalExpiresAt).toBe(originalExpiry);
    expect(altPending.body.rescheduleRequest.previousStatus).toBe('PENDING_APPROVAL');
    expect(altPending.body.rescheduleRequest.expiresAt).toBeTruthy();

    // Rejecting while original deadline is still in the future restores PENDING_APPROVAL
    const backToPending = await f.approverReception.post(`/appointments/${pending.id}/reject`, {
      reason: 'Patient prefers Monday',
    });
    expect(backToPending.status).toBe(200);
    expect(backToPending.body.status).toBe('PENDING_APPROVAL');
    expect(backToPending.body.approvalExpiresAt).toBe(originalExpiry);
    expect(new Date(backToPending.body.startsAt).toISOString()).toBe(at(MON, '10:00'));

    // Review Focus #1: suggest on CONFIRMED and reject restores CONFIRMED with original slot intact
    const altConfirmed = await f.doctor.client.post(`/appointments/${confirmed.id}/suggest-alternative`, {
      branchId: f.second,
      startsAt: at(TUE, '14:30'),
      reason: 'Shift later',
    });
    expect(altConfirmed.status).toBe(200);
    expect(altConfirmed.body.status).toBe('RESCHEDULE_REQUESTED');
    expect(altConfirmed.body.rescheduleRequest.previousStatus).toBe('CONFIRMED');

    const backToConfirmed = await f.admin.post(`/appointments/${confirmed.id}/reject`, {
      reason: 'Patient declined move',
    });
    expect(backToConfirmed.status).toBe(200);
    expect(backToConfirmed.body.status).toBe('CONFIRMED');
    expect(backToConfirmed.body.branch.id).toBe(f.main);
    expect(new Date(backToConfirmed.body.startsAt).toISOString()).toBe(at(MON, '10:30'));
    expect(backToConfirmed.body.rescheduleCount).toBe(0);
  });

  it('approves reschedule with auth-before-idempotency, swaps slot, preserves history, and increments rescheduleCount', async () => {
    const f = await setupFixture();
    const appt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    const otherAppt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:30'));
    expect((await f.admin.post(`/appointments/${appt.id}/approve`)).status).toBe(200);

    const suggested = await f.doctor.client.post(`/appointments/${appt.id}/suggest-alternative`, {
      branchId: f.second,
      startsAt: at(TUE, '14:00'),
      reason: 'Clinic shift',
    });
    expect(suggested.status).toBe(200);

    const key = `approve-resched-${randomUUID()}`;
    const approved = await f.approverReception.call(
      'post',
      `/appointments/${appt.id}/approve-reschedule`,
      { note: 'Accepted by patient' },
      { 'Idempotency-Key': key },
    );
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({
      id: appt.id,
      status: 'CONFIRMED',
      rescheduleCount: 1,
      approvalExpiresAt: null,
      branch: { id: f.second },
      patient: { id: f.patient.id, phone: '••••3210' },
    });
    expect(new Date(approved.body.startsAt).toISOString()).toBe(at(TUE, '14:00'));

    // Idempotent replay returns same body without storing plaintext phone
    const replay = await f.approverReception.call(
      'post',
      `/appointments/${appt.id}/approve-reschedule`,
      { note: 'Accepted by patient' },
      { 'Idempotency-Key': key },
    );
    expect(replay.status).toBe(200);
    expect(replay.body.decidedAt).toBe(approved.body.decidedAt);

    const { rows: idemRows } = await h.owner.query(
      `SELECT response_body FROM idempotency_records WHERE tenant_id = $1 AND scope = 'appointments.approve_reschedule' AND idempotency_key = $2`,
      [f.clinic.id, key],
    );
    expect(idemRows).toHaveLength(1);
    expect(JSON.stringify(idemRows[0].response_body)).not.toContain('9876543210');

    // Reusing key on another appointment fails with IDEMPOTENCY_KEY_REUSED
    const reused = await f.approverReception.call(
      'post',
      `/appointments/${otherAppt.id}/approve-reschedule`,
      { note: 'Accepted by patient' },
      { 'Idempotency-Key': key },
    );
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    // Auth-before-idempotency: unauthorized actors cannot replay or probe keys
    const otherDocReplay = await f.otherDoctor.client.call(
      'post',
      `/appointments/${appt.id}/approve-reschedule`,
      { note: 'Accepted by patient' },
      { 'Idempotency-Key': key },
    );
    expect(otherDocReplay.status).toBe(404);
    // dualRole is scoped to main branch; appt moved to second, so replay is scoped out (404)
    const dualReplay = await f.dualRole.client.call(
      'post',
      `/appointments/${appt.id}/approve-reschedule`,
      { note: 'Accepted by patient' },
      { 'Idempotency-Key': key },
    );
    expect(dualReplay.status).toBe(404);
    // otherAppt remains on main branch, so dualRole sees it and is denied by canApprove (403)
    const dualProbe = await f.dualRole.client.call(
      'post',
      `/appointments/${otherAppt.id}/approve-reschedule`,
      { note: 'Accepted by patient' },
      { 'Idempotency-Key': key },
    );
    expect(dualProbe.status).toBe(403);
    expect(dualProbe.body.error.code).toBe('APPROVAL_FORBIDDEN');

    // Hold released, history preserved, outbox & audit written
    const { rows: holds } = await h.owner.query(
      `SELECT id FROM appointment_holds WHERE tenant_id = $1 AND appointment_id = $2`,
      [f.clinic.id, appt.id],
    );
    expect(holds).toHaveLength(0);

    const history = await f.admin.get(`/appointments/${appt.id}/history`);
    expect(history.status).toBe(200);
    expect(history.body.rescheduleRequests).toHaveLength(1);
    expect(history.body.rescheduleRequests[0].status).toBe('APPROVED');
    expect(new Date(history.body.rescheduleRequests[0].previousStartsAt).toISOString()).toBe(at(MON, '10:00'));
    expect(new Date(history.body.rescheduleRequests[0].proposedStartsAt).toISOString()).toBe(at(TUE, '14:00'));
    expect(history.body.statusLogs.at(-1).metadata).toMatchObject({
      previousBranchId: f.main,
      previousStartsAt: at(MON, '10:00'),
      newBranchId: f.second,
      newStartsAt: at(TUE, '14:00'),
    });

    const { rows: jobs } = await h.owner.query(
      `SELECT event_type FROM notification_jobs WHERE tenant_id = $1 AND payload->>'appointmentId' = $2`,
      [f.clinic.id, appt.id],
    );
    expect(jobs.map((j) => j.event_type)).toContain('appointment.rescheduled');
  });

  it('handles expired reschedule requests by restoring CONFIRMED or expiring lapsed PENDING_APPROVAL inline', async () => {
    const f = await setupFixture();

    // Case 1: previousStatus CONFIRMED -> restores CONFIRMED, request CANCELLED, returns 409 RESCHEDULE_EXPIRED
    const confirmed = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    expect((await f.admin.post(`/appointments/${confirmed.id}/approve`)).status).toBe(200);
    const sug1 = await f.doctor.client.post(`/appointments/${confirmed.id}/suggest-alternative`, {
      branchId: f.second,
      startsAt: at(TUE, '14:00'),
    });
    expect(sug1.status).toBe(200);
    await h.owner.query(
      `UPDATE appointment_reschedule_requests SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [sug1.body.rescheduleRequest.id],
    );

    const exp1 = await f.admin.post(`/appointments/${confirmed.id}/approve-reschedule`);
    expect(exp1.status).toBe(409);
    expect(exp1.body.error.code).toBe('RESCHEDULE_EXPIRED');

    const { rows: [cRow] } = await h.owner.query(`SELECT status, starts_at FROM appointments WHERE id = $1`, [confirmed.id]);
    expect(cRow.status).toBe('CONFIRMED');
    expect(new Date(cRow.starts_at).toISOString()).toBe(at(MON, '10:00'));
    const { rows: [r1] } = await h.owner.query(
      `SELECT status FROM appointment_reschedule_requests WHERE id = $1`,
      [sug1.body.rescheduleRequest.id],
    );
    expect(r1.status).toBe('CANCELLED');
    const { rows: holds1 } = await h.owner.query(`SELECT id FROM appointment_holds WHERE appointment_id = $1`, [confirmed.id]);
    expect(holds1).toHaveLength(0);

    // Case 2: previousStatus PENDING_APPROVAL whose approvalExpiresAt also lapsed -> EXPIRED inline
    const pending = await bookPending(f, f.doctor.id, f.main, at(MON, '10:30'));
    const sug2 = await f.doctor.client.post(`/appointments/${pending.id}/suggest-alternative`, {
      branchId: f.second,
      startsAt: at(TUE, '14:30'),
    });
    expect(sug2.status).toBe(200);
    await h.owner.query(
      `UPDATE appointment_reschedule_requests SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [sug2.body.rescheduleRequest.id],
    );
    await h.owner.query(
      `UPDATE appointments SET approval_expires_at = now() - interval '1 minute' WHERE id = $1`,
      [pending.id],
    );

    const exp2 = await f.admin.post(`/appointments/${pending.id}/approve-reschedule`);
    expect(exp2.status).toBe(409);
    expect(exp2.body.error.code).toBe('RESCHEDULE_EXPIRED');

    const { rows: [pRow] } = await h.owner.query(
      `SELECT status, approval_expires_at FROM appointments WHERE id = $1`,
      [pending.id],
    );
    expect(pRow.status).toBe('EXPIRED');
    expect(pRow.approval_expires_at).toBeNull();
    const { rows: expJobs } = await h.owner.query(
      `SELECT event_type FROM notification_jobs WHERE tenant_id = $1 AND payload->>'appointmentId' = $2`,
      [f.clinic.id, pending.id],
    );
    expect(expJobs.map((j) => j.event_type)).toContain('appointment.expired');
  });

  it('returns 409 SLOT_CONFLICT when leave overtakes the proposed reschedule slot before approval', async () => {
    const f = await setupFixture();
    const appt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    const sug = await f.doctor.client.post(`/appointments/${appt.id}/suggest-alternative`, {
      branchId: f.second,
      startsAt: at(TUE, '14:00'),
    });
    expect(sug.status).toBe(200);

    const leave = await f.admin.post(`/doctors/${f.doctor.id}/leaves`, {
      duration: 'FULL_DAY',
      category: 'PERSONAL',
      startDate: TUE,
      endDate: TUE,
    });
    expect(leave.status).toBe(201);

    const res = await f.admin.post(`/appointments/${appt.id}/approve-reschedule`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLOT_CONFLICT');
    expect(res.body.error.message.toLowerCase()).toContain('leave');
  });

  it('blocks a branch-scoped approver receptionist from approving a reschedule into an unassigned branch', async () => {
    const f = await setupFixture();
    const brApprRes = await f.admin.post('/clinic/staff', {
      email: uniqEmail('brappr'),
      displayName: 'Main Approver',
      roles: ['RECEPTIONIST'],
      branchIds: [f.main],
    });
    expect(brApprRes.status).toBe(201);
    const brApprGrant = await f.admin.patch(`/clinic/staff/${brApprRes.body.staff.id}`, {
      approvesAppointments: true,
    });
    expect(brApprGrant.status).toBe(200);
    const branchApprover = await h.accept(brApprRes.body.invitation, f.clinic.id);

    const appt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    const sug = await f.doctor.client.post(`/appointments/${appt.id}/suggest-alternative`, {
      branchId: f.second,
      startsAt: at(TUE, '14:00'),
      reason: 'Move to second branch',
    });
    expect(sug.status).toBe(200);

    // Appointment is at main (visible to branchApprover), but proposedBranchId is second (not allowed)
    const denied = await branchApprover.post(`/appointments/${appt.id}/approve-reschedule`);
    expect(denied.status).toBe(404);

    // Appointment remains RESCHEDULE_REQUESTED with its hold and PENDING reschedule request intact
    const { rows: [apptRow] } = await h.owner.query(
      `SELECT status, branch_id FROM appointments WHERE id = $1`,
      [appt.id],
    );
    expect(apptRow).toEqual({ status: 'RESCHEDULE_REQUESTED', branch_id: f.main });
    const { rows: [reqRow] } = await h.owner.query(
      `SELECT status FROM appointment_reschedule_requests WHERE id = $1`,
      [sug.body.rescheduleRequest.id],
    );
    expect(reqRow.status).toBe('PENDING');
    const { rows: holds } = await h.owner.query(
      `SELECT id FROM appointment_holds WHERE appointment_id = $1`,
      [appt.id],
    );
    expect(holds).toHaveLength(1);

    // Unscoped approver can still approve the move to second branch
    const ok = await f.approverReception.post(`/appointments/${appt.id}/approve-reschedule`);
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('CONFIRMED');
    expect(ok.body.branch.id).toBe(f.second);
  });
});

describe('POST /appointments/:id/cancel', () => {
  it('validates reason and scope, enforces patientCancelCutoffMinutes, releases holds, records cancellation, never deletes row', async () => {
    const f = await setupFixture();
    expect((await f.admin.patch('/scheduling-settings', { patientCancelCutoffMinutes: 120 })).status).toBe(200);

    const pending = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    const confirmed = await bookPending(f, f.doctor.id, f.second, at(TUE, '14:00'));
    expect((await f.admin.post(`/appointments/${confirmed.id}/approve`)).status).toBe(200);
    const sug = await f.doctor.client.post(`/appointments/${confirmed.id}/suggest-alternative`, {
      branchId: f.main,
      startsAt: at(MON, '11:00'),
    });
    expect(sug.status).toBe(200);

    // Reason required & scope enforced
    expect((await f.admin.post(`/appointments/${pending.id}/cancel`, {})).status).toBe(400);
    expect((await f.admin.post(`/appointments/${pending.id}/cancel`, { reason: '   ' })).status).toBe(400);
    expect((await f.otherDoctor.client.post(`/appointments/${pending.id}/cancel`, { reason: 'Nope' })).status).toBe(404);
    expect((await f.branchReception.post(`/appointments/${confirmed.id}/cancel`, { reason: 'Nope' })).status).toBe(404);

    // Move pending start time inside the 120-minute patient cancellation cutoff
    await h.owner.query(
      `UPDATE appointments SET starts_at = now() + interval '60 minutes', ends_at = now() + interval '90 minutes' WHERE id = $1`,
      [pending.id],
    );
    const blocked = await f.reception.post(`/appointments/${pending.id}/cancel`, {
      reason: 'Patient changed mind',
      asPatient: true,
    });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('CANCEL_CUTOFF_PASSED');

    // Staff cancellation bypasses patient cutoff
    const pendingCancelled = await f.reception.post(`/appointments/${pending.id}/cancel`, {
      reason: 'Clinic cancelled',
    });
    expect(pendingCancelled.status).toBe(200);
    expect(pendingCancelled.body).toMatchObject({
      id: pending.id,
      status: 'CANCELLED',
      approvalExpiresAt: null,
      cancellationReason: 'Clinic cancelled',
    });

    // Cancelling RESCHEDULE_REQUESTED (as patient, far future > cutoff) releases hold and marks pending request CANCELLED
    const reschedCancelled = await f.doctor.client.post(`/appointments/${confirmed.id}/cancel`, {
      reason: 'Patient travelling',
      asPatient: true,
    });
    expect(reschedCancelled.status).toBe(200);
    expect(reschedCancelled.body.status).toBe('CANCELLED');
    expect(reschedCancelled.body.cancelledAt).toBeTruthy();

    const { rows: holds } = await h.owner.query(`SELECT id FROM appointment_holds WHERE appointment_id = $1`, [confirmed.id]);
    expect(holds).toHaveLength(0);
    const { rows: [reqRow] } = await h.owner.query(
      `SELECT status FROM appointment_reschedule_requests WHERE id = $1`,
      [sug.body.rescheduleRequest.id],
    );
    expect(reqRow.status).toBe('CANCELLED');

    const { rows: [cancelRow] } = await h.owner.query(
      `SELECT cancelled_by_role, reason FROM appointment_cancellations WHERE tenant_id = $1 AND appointment_id = $2`,
      [f.clinic.id, confirmed.id],
    );
    expect(cancelRow).toEqual({ cancelled_by_role: 'PATIENT', reason: 'Patient travelling' });

    const { rows: [stillThere] } = await h.owner.query(`SELECT id, status FROM appointments WHERE id = $1`, [confirmed.id]);
    expect(stillThere).toEqual({ id: confirmed.id, status: 'CANCELLED' });

    const { rows: jobs } = await h.owner.query(
      `SELECT event_type, payload FROM notification_jobs WHERE tenant_id = $1 AND payload->>'appointmentId' = $2`,
      [f.clinic.id, confirmed.id],
    );
    expect(jobs.map((j) => j.event_type)).toContain('appointment.cancelled');
    expect(JSON.stringify(jobs)).not.toContain('9876543210');
    expect(JSON.stringify(jobs)).not.toContain('Patient travelling');

    // Terminal state refuses subsequent cancel
    const again = await f.admin.post(`/appointments/${confirmed.id}/cancel`, { reason: 'Again' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_TRANSITION');
  });
});

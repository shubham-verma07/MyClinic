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

const at = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`).toISOString();

interface ClinicSetup {
  clinic: ClinicFixture;
  code: string;
  admin: Client;
  main: string;
  second: string;
  doctor: { id: string; membershipId: string; client: Client };
  otherDoctor: { id: string; membershipId: string; client: Client };
  dualRole: { id: string; membershipId: string; client: Client };
  reception: Client;
  approverReception: Client;
  branchReception: Client;
  patient: { id: string; fullName: string; phone: string };
  patient2: { id: string; fullName: string; phone: string };
}

async function setupClinic(): Promise<ClinicSetup> {
  const clinic = await h.clinic();
  const profile = await clinic.admin.get('/clinic/profile');
  if (profile.status !== 200) throw new Error(JSON.stringify(profile.body));
  const code = profile.body.code as string;

  const mkBranch = async (name: string) => {
    const res = await clinic.admin.post('/clinic/branches', { name });
    if (res.status !== 201) throw new Error(JSON.stringify(res.body));
    return res.body.id as string;
  };
  const [main, second] = [await mkBranch('Main'), await mkBranch('Second')];

  const mkDoctor = async (
    displayName: string,
    branchIds: string[],
    extraRoles: string[] = [],
  ) => {
    const res = await clinic.admin.post('/doctors', {
      email: uniqEmail('doc'),
      displayName,
      branchIds,
      consultationMinutes: 30,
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

  const doctor = await mkDoctor('Dr. Rao', [main, second]);
  const otherDoctor = await mkDoctor('Dr. Iyer', [second]);
  const dualRole = await mkDoctor('Dr. Dual', [main], ['RECEPTIONIST']);

  // 12 consecutive 30-minute slots on Monday (09:00..15:00) plus 4 slots on Tuesday at Second branch.
  const schedRes = await clinic.admin.put(`/doctors/${doctor.id}/schedule`, {
    effectiveFrom: TODAY,
    sessions: [
      { weekday: 1, branchId: main, start: '09:00', end: '15:00' },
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

  const mkPatient = async (fullName: string, phone: string) => {
    const res = await clinic.admin.post('/clinic/patients', { fullName, phone });
    if (res.status !== 201) throw new Error(JSON.stringify(res.body));
    return { id: res.body.id as string, fullName, phone };
  };
  const patient = await mkPatient(`Asha Verma ${code}`, '+919876543210');
  const patient2 = await mkPatient(`Vikram Sen ${code}`, '+919876543211');

  return {
    clinic,
    code,
    admin: clinic.admin,
    main,
    second,
    doctor,
    otherDoctor,
    dualRole,
    reception,
    approverReception,
    branchReception,
    patient,
    patient2,
  };
}

async function bookPending(f: ClinicSetup, doctorId: string, branchId: string, startsAt: string, patientId = f.patient.id) {
  const res = await f.reception.post('/appointments', {
    doctorId,
    branchId,
    patientId,
    startsAt,
  });
  expect(res.status).toBe(201);
  expect(res.body.status).toBe('PENDING_APPROVAL');
  return res.body as { id: string; appointmentNumber: string; status: string };
}

describe('appointment concurrency invariants', () => {
  it('allows exactly 1 of 12 simultaneous POST /appointments for the same slot and rejects 11 with 409 SLOT_TAKEN', async () => {
    const f = await setupClinic();
    const payload = {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:00'),
    };

    const results = await Promise.all(
      Array.from({ length: 12 }, () => f.reception.post('/appointments', payload)),
    );

    const winners = results.filter((r) => r.status === 201);
    const losers = results.filter((r) => r.status !== 201);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(11);
    for (const loser of losers) {
      expect(loser.status).toBe(409);
      expect(loser.body.error.code).toBe('SLOT_TAKEN');
    }

    const { rows } = await h.owner.query(
      'SELECT count(*)::int AS c FROM appointments WHERE tenant_id = $1',
      [f.clinic.id],
    );
    expect(rows[0].c).toBe(1);
  });

  it('assigns 12 unique sequential appointmentNumbers across 12 simultaneous bookings on different slots', async () => {
    const f = await setupClinic();
    const slotTimes = [
      '09:00', '09:30', '10:00', '10:30', '11:00', '11:30',
      '12:00', '12:30', '13:00', '13:30', '14:00', '14:30',
    ];

    const results = await Promise.all(
      slotTimes.map((time) =>
        f.reception.post('/appointments', {
          doctorId: f.doctor.id,
          branchId: f.main,
          patientId: f.patient.id,
          startsAt: at(MON, time),
        }),
      ),
    );

    expect(results.every((r) => r.status === 201)).toBe(true);
    const numbers = results.map((r) => r.body.appointmentNumber as string).sort();
    const expected = Array.from(
      { length: 12 },
      (_, i) => `${f.code}-20300107-${String(i + 1).padStart(6, '0')}`,
    );
    expect(new Set(numbers).size).toBe(12);
    expect(numbers).toEqual(expected);

    const { rows: [seqRow] } = await h.owner.query(
      `SELECT last_value FROM appointment_sequences WHERE tenant_id = $1 AND date_key = '20300107'`,
      [f.clinic.id],
    );
    expect(Number(seqRow.last_value)).toBe(12);
  });

  it('deduplicates concurrent duplicate Idempotency-Key requests to a single appointment row', async () => {
    const f = await setupClinic();
    const key = `idem-race-${randomUUID()}`;
    const body = {
      doctorId: f.doctor.id,
      branchId: f.main,
      patientId: f.patient.id,
      startsAt: at(MON, '10:00'),
      notes: 'Concurrent retry test',
    };

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        f.reception.call('post', '/appointments', body, { 'Idempotency-Key': key }),
      ),
    );

    expect(results.every((r) => r.status === 201)).toBe(true);
    const ids = new Set(results.map((r) => r.body.id as string));
    const numbers = new Set(results.map((r) => r.body.appointmentNumber as string));
    expect(ids.size).toBe(1);
    expect(numbers.size).toBe(1);

    const { rows: [appts] } = await h.owner.query(
      'SELECT count(*)::int AS c FROM appointments WHERE tenant_id = $1',
      [f.clinic.id],
    );
    expect(appts.c).toBe(1);

    const { rows: [idem] } = await h.owner.query(
      `SELECT count(*)::int AS c FROM idempotency_records
       WHERE tenant_id = $1 AND scope = 'appointments.create' AND idempotency_key = $2`,
      [f.clinic.id, key],
    );
    expect(idem.c).toBe(1);

    const { rows: [seqRow] } = await h.owner.query(
      `SELECT last_value FROM appointment_sequences WHERE tenant_id = $1 AND date_key = '20300107'`,
      [f.clinic.id],
    );
    expect(Number(seqRow.last_value)).toBe(1);
  });

  it('allows exactly 1 of 2 concurrent approvals and returns 409 INVALID_TRANSITION to the other', async () => {
    const f = await setupClinic();
    const appt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));

    const results = await Promise.all([
      f.admin.post(`/appointments/${appt.id}/approve`),
      f.doctor.client.post(`/appointments/${appt.id}/approve`),
    ]);

    const winners = results.filter((r) => r.status === 200);
    const losers = results.filter((r) => r.status !== 200);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].status).toBe(409);
    expect(losers[0].body.error.code).toBe('INVALID_TRANSITION');

    const { rows: logs } = await h.owner.query(
      `SELECT from_status, to_status FROM appointment_status_logs
       WHERE tenant_id = $1 AND appointment_id = $2 ORDER BY created_at, id`,
      [f.clinic.id, appt.id],
    );
    expect(logs).toEqual([
      { from_status: null, to_status: 'PENDING_APPROVAL' },
      { from_status: 'PENDING_APPROVAL', to_status: 'CONFIRMED' },
    ]);

    const { rows: jobs } = await h.owner.query(
      `SELECT count(*)::int AS c FROM notification_jobs
       WHERE tenant_id = $1 AND payload->>'appointmentId' = $2 AND event_type = 'appointment.approved'`,
      [f.clinic.id, appt.id],
    );
    expect(jobs[0].c).toBe(1);
  });

  it('serializes simultaneous cancel vs approve cleanly with consistent status logs', async () => {
    const f = await setupClinic();
    const appt = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));

    const [approveRes, cancelRes] = await Promise.all([
      f.admin.post(`/appointments/${appt.id}/approve`),
      f.reception.post(`/appointments/${appt.id}/cancel`, { reason: 'Patient called to cancel' }),
    ]);

    const { rows: [dbAppt] } = await h.owner.query(
      'SELECT status FROM appointments WHERE id = $1',
      [appt.id],
    );
    const { rows: logs } = await h.owner.query(
      `SELECT from_status, to_status FROM appointment_status_logs
       WHERE tenant_id = $1 AND appointment_id = $2 ORDER BY created_at, id`,
      [f.clinic.id, appt.id],
    );
    const { rows: [cancellations] } = await h.owner.query(
      'SELECT count(*)::int AS c FROM appointment_cancellations WHERE tenant_id = $1 AND appointment_id = $2',
      [f.clinic.id, appt.id],
    );

    if (cancelRes.status === 200 && approveRes.status === 409) {
      // Cancel locked first: PENDING_APPROVAL -> CANCELLED; approve then rejected.
      expect(approveRes.body.error.code).toBe('INVALID_TRANSITION');
      expect(dbAppt.status).toBe('CANCELLED');
      expect(logs).toEqual([
        { from_status: null, to_status: 'PENDING_APPROVAL' },
        { from_status: 'PENDING_APPROVAL', to_status: 'CANCELLED' },
      ]);
      expect(cancellations.c).toBe(1);
    } else if (approveRes.status === 200 && cancelRes.status === 200) {
      // Approve locked first: PENDING_APPROVAL -> CONFIRMED -> CANCELLED is valid.
      expect(dbAppt.status).toBe('CANCELLED');
      expect(logs).toEqual([
        { from_status: null, to_status: 'PENDING_APPROVAL' },
        { from_status: 'PENDING_APPROVAL', to_status: 'CONFIRMED' },
        { from_status: 'CONFIRMED', to_status: 'CANCELLED' },
      ]);
      expect(cancellations.c).toBe(1);
    } else {
      throw new Error(`Unexpected race outcome: approve=${approveRes.status}, cancel=${cancelRes.status}`);
    }
  });

  it('allows exactly 1 of 2 concurrent direct reschedules to the same target slot and rejects the other with 409 SLOT_TAKEN', async () => {
    const f = await setupClinic();
    expect((await f.admin.patch('/scheduling-settings', { reschedulePolicy: 'DIRECT' })).status).toBe(200);

    const a1 = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    const a2 = await bookPending(f, f.doctor.id, f.main, at(MON, '10:30'));
    expect((await f.admin.post(`/appointments/${a1.id}/approve`)).status).toBe(200);
    expect((await f.admin.post(`/appointments/${a2.id}/approve`)).status).toBe(200);

    const target = at(MON, '12:00');
    const [r1, r2] = await Promise.all([
      f.admin.post(`/appointments/${a1.id}/reschedule-request`, { branchId: f.main, startsAt: target, reason: 'Move A1' }),
      f.admin.post(`/appointments/${a2.id}/reschedule-request`, { branchId: f.main, startsAt: target, reason: 'Move A2' }),
    ]);

    const winners = [r1, r2].filter((r) => r.status === 200);
    const losers = [r1, r2].filter((r) => r.status !== 200);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].status).toBe(409);
    expect(losers[0].body.error.code).toBe('SLOT_TAKEN');

    const { rows } = await h.owner.query(
      `SELECT id, starts_at, reschedule_count FROM appointments WHERE id = ANY($1::uuid[])`,
      [[a1.id, a2.id]],
    );
    const atTarget = rows.filter((r) => new Date(r.starts_at).toISOString() === target);
    const stayed = rows.filter((r) => new Date(r.starts_at).toISOString() !== target);
    expect(atTarget).toHaveLength(1);
    expect(atTarget[0].reschedule_count).toBe(1);
    expect(stayed).toHaveLength(1);
    expect(stayed[0].reschedule_count).toBe(0);
  });

  it('allows exactly 1 of 2 concurrent APPROVAL reschedule requests to hold the same target slot', async () => {
    const f = await setupClinic();
    expect((await f.admin.patch('/scheduling-settings', { reschedulePolicy: 'APPROVAL' })).status).toBe(200);

    const a1 = await bookPending(f, f.doctor.id, f.main, at(MON, '13:00'));
    const a2 = await bookPending(f, f.doctor.id, f.main, at(MON, '13:30'));
    expect((await f.admin.post(`/appointments/${a1.id}/approve`)).status).toBe(200);
    expect((await f.admin.post(`/appointments/${a2.id}/approve`)).status).toBe(200);

    const target = at(MON, '14:00');
    const [r1, r2] = await Promise.all([
      f.doctor.client.post(`/appointments/${a1.id}/reschedule-request`, { branchId: f.main, startsAt: target, reason: 'Req A1' }),
      f.doctor.client.post(`/appointments/${a2.id}/reschedule-request`, { branchId: f.main, startsAt: target, reason: 'Req A2' }),
    ]);

    const winners = [r1, r2].filter((r) => r.status === 200);
    const losers = [r1, r2].filter((r) => r.status !== 200);
    expect(winners).toHaveLength(1);
    expect(winners[0].body.status).toBe('RESCHEDULE_REQUESTED');
    expect(losers).toHaveLength(1);
    expect(losers[0].status).toBe(409);
    expect(losers[0].body.error.code).toBe('SLOT_TAKEN');

    const { rows: [holds] } = await h.owner.query(
      `SELECT count(*)::int AS c FROM appointment_holds
       WHERE tenant_id = $1 AND kind = 'RESCHEDULE' AND starts_at = $2::timestamptz`,
      [f.clinic.id, target],
    );
    expect(holds.c).toBe(1);
  });
});

describe('cross-tenant, IDOR & dual-role summary matrix', () => {
  it('blocks Clinic B admins, doctors, and receptionists from every appointment and patient endpoint on Clinic A IDs', async () => {
    const a = await setupClinic();
    const b = await setupClinic();

    const pendingA = await bookPending(a, a.doctor.id, a.main, at(MON, '10:00'));
    const confirmedA = await bookPending(a, a.doctor.id, a.main, at(MON, '10:30'));
    expect((await a.admin.post(`/appointments/${confirmedA.id}/approve`)).status).toBe(200);
    const holdA = await a.reception.post('/appointments/holds', {
      doctorId: a.doctor.id,
      branchId: a.main,
      startsAt: at(MON, '11:00'),
    });
    expect(holdA.status).toBe(201);

    // Every Clinic B admin call with Clinic A IDs must return 404.
    const adminChecks: Array<[string, Promise<{ status: number }>]> = [
      ['GET availability', b.admin.get(`/appointments/availability?doctorId=${a.doctor.id}&from=${MON}&to=${MON}`)],
      ['POST hold (branch A)', b.admin.post('/appointments/holds', { doctorId: b.doctor.id, branchId: a.main, startsAt: at(MON, '10:00') })],
      ['POST hold (doctor A)', b.admin.post('/appointments/holds', { doctorId: a.doctor.id, branchId: b.main, startsAt: at(MON, '10:00') })],
      ['DELETE hold A', b.admin.call('delete', `/appointments/holds/${holdA.body.id}`)],
      ['POST create (branch A)', b.admin.post('/appointments', { doctorId: b.doctor.id, branchId: a.main, patientId: b.patient.id, startsAt: at(MON, '10:00') })],
      ['POST create (doctor A)', b.admin.post('/appointments', { doctorId: a.doctor.id, branchId: b.main, patientId: b.patient.id, startsAt: at(MON, '10:00') })],
      ['POST create (patient A)', b.admin.post('/appointments', { doctorId: b.doctor.id, branchId: b.main, patientId: a.patient.id, startsAt: at(MON, '10:00') })],
      ['GET appointment A', b.admin.get(`/appointments/${pendingA.id}`)],
      ['GET history A', b.admin.get(`/appointments/${pendingA.id}/history`)],
      ['POST approve A', b.admin.post(`/appointments/${pendingA.id}/approve`)],
      ['POST reject A', b.admin.post(`/appointments/${pendingA.id}/reject`, { reason: 'Cross-tenant' })],
      ['POST complete A', b.admin.post(`/appointments/${confirmedA.id}/complete`)],
      ['POST no-show A', b.admin.post(`/appointments/${confirmedA.id}/no-show`)],
      ['POST reschedule A', b.admin.post(`/appointments/${confirmedA.id}/reschedule-request`, { branchId: a.main, startsAt: at(MON, '12:00') })],
      ['POST suggest-alternative A', b.admin.post(`/appointments/${pendingA.id}/suggest-alternative`, { branchId: a.main, startsAt: at(MON, '12:00') })],
      ['POST approve-reschedule A', b.admin.post(`/appointments/${confirmedA.id}/approve-reschedule`, { note: 'Cross-tenant' })],
      ['POST cancel A', b.admin.post(`/appointments/${pendingA.id}/cancel`, { reason: 'Cross-tenant' })],
      ['GET patient A', b.admin.get(`/clinic/patients/${a.patient.id}`)],
      ['PATCH patient A', b.admin.patch(`/clinic/patients/${a.patient.id}`, { fullName: 'Tampered' })],
      ['GET patient A appointments', b.admin.get(`/clinic/patients/${a.patient.id}/appointments`)],
      ['POST merge patient A -> A2', b.admin.post(`/clinic/patients/${a.patient.id}/merge`, { targetPatientId: a.patient2.id, reason: 'Cross-tenant' })],
      ['POST merge patient B -> A', b.admin.post(`/clinic/patients/${b.patient.id}/merge`, { targetPatientId: a.patient.id, reason: 'Cross-tenant' })],
      ['GET patient A consents', b.admin.get(`/clinic/patients/${a.patient.id}/consents`)],
      ['POST patient A consent', b.admin.post(`/clinic/patients/${a.patient.id}/consents`, { purpose: 'APPOINTMENT_MESSAGES', action: 'WITHDRAWN', method: 'PHONE', givenBy: 'PATIENT' })],
      ['POST patient A erasure', b.admin.post(`/clinic/patients/${a.patient.id}/erasure-requests`)],
      ['GET patient A export', b.admin.get(`/clinic/patients/${a.patient.id}/export`)],
      ['GET patient A access-log', b.admin.get(`/clinic/patients/${a.patient.id}/access-log`)],
    ];
    for (const [label, promise] of adminChecks) {
      expect((await promise).status, `adminB: ${label}`).toBe(404);
    }

    // Clinic B doctor & receptionist get 404 on every endpoint they have permission for.
    for (const [actor, client] of [['docB', b.doctor.client], ['recB', b.reception]] as const) {
      expect((await client.get(`/appointments/availability?doctorId=${a.doctor.id}&from=${MON}&to=${MON}`)).status, `${actor} availability`).toBe(404);
      expect((await client.get(`/appointments/${pendingA.id}`)).status, `${actor} get`).toBe(404);
      expect((await client.get(`/appointments/${pendingA.id}/history`)).status, `${actor} history`).toBe(404);
      expect((await client.post(`/appointments/${confirmedA.id}/reschedule-request`, { branchId: a.main, startsAt: at(MON, '12:00') })).status, `${actor} reschedule`).toBe(404);
      expect((await client.post(`/appointments/${pendingA.id}/cancel`, { reason: 'Cross-tenant' })).status, `${actor} cancel`).toBe(404);
      expect((await client.get(`/clinic/patients/${a.patient.id}`)).status, `${actor} patient`).toBe(404);
      expect((await client.get(`/clinic/patients/${a.patient.id}/appointments`)).status, `${actor} patient appointments`).toBe(404);
      expect((await client.get(`/clinic/patients/${a.patient.id}/consents`)).status, `${actor} patient consents`).toBe(404);
      expect((await client.get('/appointments')).body.total, `${actor} list`).toBe(0);
      expect((await client.get('/appointments/pending-approval')).body.total, `${actor} pending`).toBe(0);
      expect((await client.get('/appointments/summary')).body.total, `${actor} summary`).toBe(0);
      expect((await client.get(`/clinic/patients/search?q=${encodeURIComponent(a.patient.fullName)}`)).body.items, `${actor} patient search`).toEqual([]);
    }

    // Doctor B gets 404 on approval actions; Receptionist B gets 404 on create/hold/manage actions.
    expect((await b.doctor.client.post(`/appointments/${pendingA.id}/approve`)).status).toBe(404);
    expect((await b.doctor.client.post(`/appointments/${pendingA.id}/reject`, { reason: 'Cross' })).status).toBe(404);
    expect((await b.doctor.client.post(`/appointments/${confirmedA.id}/complete`)).status).toBe(404);
    expect((await b.doctor.client.post(`/appointments/${confirmedA.id}/no-show`)).status).toBe(404);
    expect((await b.doctor.client.post(`/appointments/${pendingA.id}/suggest-alternative`, { branchId: a.main, startsAt: at(MON, '12:00') })).status).toBe(404);
    expect((await b.doctor.client.post(`/appointments/${confirmedA.id}/approve-reschedule`, { note: 'Cross' })).status).toBe(404);

    expect((await b.reception.call('delete', `/appointments/holds/${holdA.body.id}`)).status).toBe(404);
    expect((await b.reception.post('/appointments', { doctorId: b.doctor.id, branchId: b.main, patientId: a.patient.id, startsAt: at(MON, '10:00') })).status).toBe(404);
    expect((await b.reception.post(`/appointments/${confirmedA.id}/complete`)).status).toBe(404);
    expect((await b.reception.post(`/appointments/${confirmedA.id}/no-show`)).status).toBe(404);
    expect((await b.reception.patch(`/clinic/patients/${a.patient.id}`, { fullName: 'Tampered' })).status).toBe(404);
    expect((await b.reception.post(`/clinic/patients/${a.patient.id}/erasure-requests`)).status).toBe(404);

    // Clinic A state remained completely untouched.
    const { rows: [patRow] } = await h.owner.query('SELECT full_name FROM patients WHERE id = $1', [a.patient.id]);
    expect(patRow.full_name).toBe(a.patient.fullName);
    const { rows: [apptRow] } = await h.owner.query('SELECT status FROM appointments WHERE id = $1', [pendingA.id]);
    expect(apptRow.status).toBe('PENDING_APPROVAL');
    const { rows: [holdRow] } = await h.owner.query('SELECT id FROM appointment_holds WHERE id = $1', [holdA.body.id]);
    expect(holdRow).toBeTruthy();
  });

  it('prevents same-clinic IDOR across doctors and branch-scoped receptionists, and reports dual-role approvablePendingApproval', async () => {
    const f = await setupClinic();
    const raoMain = await bookPending(f, f.doctor.id, f.main, at(MON, '10:00'));
    const raoSecond = await bookPending(f, f.doctor.id, f.second, at(TUE, '14:00'));
    const dualOwn = await bookPending(f, f.dualRole.id, f.main, at(MON, '10:00'));
    const secondHold = await f.reception.post('/appointments/holds', {
      doctorId: f.otherDoctor.id,
      branchId: f.second,
      startsAt: at(MON, '10:00'),
    });
    expect(secondHold.status).toBe(201);

    // DOCTOR (otherDoctor) gets 404 on every endpoint targeting Dr. Rao's appointment or availability.
    const docIdorChecks: Array<[string, Promise<{ status: number }>]> = [
      ['availability', f.otherDoctor.client.get(`/appointments/availability?doctorId=${f.doctor.id}&from=${MON}&to=${MON}`)],
      ['get', f.otherDoctor.client.get(`/appointments/${raoMain.id}`)],
      ['history', f.otherDoctor.client.get(`/appointments/${raoMain.id}/history`)],
      ['approve', f.otherDoctor.client.post(`/appointments/${raoMain.id}/approve`)],
      ['reject', f.otherDoctor.client.post(`/appointments/${raoMain.id}/reject`, { reason: 'IDOR' })],
      ['complete', f.otherDoctor.client.post(`/appointments/${raoMain.id}/complete`)],
      ['no-show', f.otherDoctor.client.post(`/appointments/${raoMain.id}/no-show`)],
      ['reschedule-request', f.otherDoctor.client.post(`/appointments/${raoMain.id}/reschedule-request`, { branchId: f.second, startsAt: at(TUE, '14:30') })],
      ['suggest-alternative', f.otherDoctor.client.post(`/appointments/${raoMain.id}/suggest-alternative`, { branchId: f.second, startsAt: at(TUE, '14:30') })],
      ['approve-reschedule', f.otherDoctor.client.post(`/appointments/${raoMain.id}/approve-reschedule`, { note: 'IDOR' })],
      ['cancel', f.otherDoctor.client.post(`/appointments/${raoMain.id}/cancel`, { reason: 'IDOR' })],
    ];
    for (const [label, promise] of docIdorChecks) {
      expect((await promise).status, `otherDoctor: ${label}`).toBe(404);
    }

    // Dr. Rao sees only own 2 appointments on patient history; otherDoctor sees 0; dualRole sees own 1 + main branch 1.
    expect((await f.doctor.client.get(`/clinic/patients/${f.patient.id}/appointments`)).body.items.map((x: { id: string }) => x.id).sort())
      .toEqual([raoMain.id, raoSecond.id].sort());
    expect((await f.otherDoctor.client.get(`/clinic/patients/${f.patient.id}/appointments`)).body.items).toEqual([]);
    expect((await f.dualRole.client.get(`/clinic/patients/${f.patient.id}/appointments`)).body.items.map((x: { id: string }) => x.id).sort())
      .toEqual([dualOwn.id, raoMain.id].sort());

    // Branch-scoped receptionist (Main) gets 404 on Second branch appointment, doctor availability, and hold.
    expect((await f.branchReception.get(`/appointments/${raoSecond.id}`)).status).toBe(404);
    expect((await f.branchReception.get(`/appointments/${raoSecond.id}/history`)).status).toBe(404);
    expect((await f.branchReception.post(`/appointments/${raoSecond.id}/cancel`, { reason: 'Out of branch' })).status).toBe(404);
    expect((await f.branchReception.post(`/appointments/${raoSecond.id}/complete`)).status).toBe(404);
    expect((await f.branchReception.post(`/appointments/${raoSecond.id}/no-show`)).status).toBe(404);
    expect((await f.branchReception.post(`/appointments/${raoSecond.id}/reschedule-request`, { branchId: f.second, startsAt: at(TUE, '14:30') })).status).toBe(404);
    expect((await f.branchReception.get(`/appointments/availability?doctorId=${f.otherDoctor.id}&from=${MON}&to=${MON}`)).status).toBe(404);
    expect((await f.branchReception.call('delete', `/appointments/holds/${secondHold.body.id}`)).status).toBe(404);

    // Dual-role DOCTOR+RECEPTIONIST without approvesAppointments sees 2 pending in Main branch,
    // but only 1 (their own) is counted in approvablePendingApproval.
    const dualSummary = await f.dualRole.client.get('/appointments/summary');
    expect(dualSummary.status).toBe(200);
    expect(dualSummary.body.pendingApproval).toBe(2);
    expect(dualSummary.body.approvablePendingApproval).toBe(1);
    expect((await f.dualRole.client.post(`/appointments/${raoMain.id}/approve`)).status).toBe(403);
    expect((await f.approverReception.get('/appointments/summary')).body.approvablePendingApproval).toBe(3);
  });
});

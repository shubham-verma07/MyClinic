import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbService } from '../src/database/db.service.js';
import { currentConsents, isConsented } from '../src/modules/privacy/consent.js';
import { expiredPatients } from '../src/modules/privacy/retention.js';
import { Harness, uniqEmail, type Client, type ClinicFixture } from './harness.js';

let h: Harness;
let a: ClinicFixture;
let b: ClinicFixture;
let branch1: string;
let branch2: string;
let doctor1: { id: string; client: Client };
let doctor2: { id: string; client: Client };
let reception: Client;
let branchReception: Client;
let noticeId: string;
const NOTICE = 'We use your name and phone number to run your appointments. Ask us at any time to correct or erase them.';

beforeAll(async () => {
  h = await Harness.start();
  [a, b] = [await h.clinic(), await h.clinic()];
  [branch1, branch2] = await Promise.all(
    ['Main', 'West'].map(async (name) => (await a.admin.post('/clinic/branches', { name })).body.id as string),
  );
  const inviteDoctor = async (displayName: string, branchId: string) => {
    const res = await a.admin.post('/doctors', { email: uniqEmail('doc'), displayName, branchIds: [branchId] });
    if (res.status !== 201) throw new Error(JSON.stringify(res.body));
    return { id: res.body.doctor.id as string, client: await h.accept(res.body.invitation, a.id) };
  };
  [doctor1, doctor2] = [await inviteDoctor('Dr. One', branch1), await inviteDoctor('Dr. Two', branch2)];
  reception = (await h.staff(a, ['RECEPTIONIST'])).client;
  const deskRes = await a.admin.post('/clinic/staff', {
    email: uniqEmail('desk'), displayName: 'Main Desk', roles: ['RECEPTIONIST'], branchIds: [branch1],
  });
  branchReception = await h.accept(deskRes.body.invitation, a.id);
  noticeId = (await a.admin.post('/clinic/privacy/notices', { language: 'en', body: NOTICE })).body.id;
});
afterAll(() => h.stop());

const createPatient = (body: object, client = reception) => client.post('/clinic/patients', body);
const agePatient = (id: string, days: number) =>
  h.owner.query('UPDATE patients SET created_at = now() - make_interval(days => $2) WHERE id = $1', [id, days]);
const insertAppointment = async (opts: {
  tenantId?: string;
  branchId: string;
  doctorProfileId: string;
  patientId: string;
  status?: string;
  startsOffsetHours: number;
  endsOffsetHours: number;
}) => {
  const id = randomUUID();
  const number = `P3-${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
  await h.owner.query(
    `INSERT INTO appointments (id, tenant_id, branch_id, doctor_profile_id, patient_id, appointment_number, status, starts_at, ends_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::"AppointmentStatus", now() + make_interval(hours => $8), now() + make_interval(hours => $9))`,
    [
      id, opts.tenantId ?? a.id, opts.branchId, opts.doctorProfileId, opts.patientId, number,
      opts.status ?? 'CONFIRMED', opts.startsOffsetHours, opts.endsOffsetHours,
    ],
  );
  return { id, number };
};
const consented = (tenantId: string, patientId: string, purpose: 'APPOINTMENT_MESSAGES' | 'MARKETING') =>
  h.app.get(DbService).tenant({ tenantId, userId: '' }, (tx) => isConsented(tx, tenantId, patientId, purpose));
const consentsNow = (tenantId: string, patientId: string) =>
  h.app.get(DbService).tenant({ tenantId, userId: '' }, (tx) => currentConsents(tx, tenantId, patientId));

describe('extended patient profile fields & isActive', () => {
  it('stores, normalizes, updates, clears, and filters profile fields', async () => {
    const res = await createPatient({
      fullName: 'Meera Joshi',
      phone: '98200 10001',
      email: 'MEERA.JOSHI@Example.COM',
      dateOfBirth: '1991-07-14',
      gender: 'FEMALE',
      addressLine: '12 MG Road',
      city: 'Pune',
      state: 'Maharashtra',
      postalCode: '411001',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      fullName: 'Meera Joshi',
      phone: '+919820010001',
      email: 'meera.joshi@example.com',
      dateOfBirth: '1991-07-14',
      gender: 'FEMALE',
      addressLine: '12 MG Road',
      city: 'Pune',
      state: 'Maharashtra',
      postalCode: '411001',
      isActive: true,
      mergedIntoId: null,
    });
    const id = res.body.id as string;

    const { rows: [dbRow] } = await h.owner.query('SELECT email, date_of_birth, gender FROM patients WHERE id = $1', [id]);
    expect(dbRow.email).toBe('meera.joshi@example.com');
    expect(dbRow.gender).toBe('FEMALE');

    expect((await createPatient({ fullName: 'Bad Date', dateOfBirth: '1991-02-30' })).status).toBe(400);
    expect((await createPatient({ fullName: 'Bad Email', email: 'not-an-email' })).status).toBe(400);
    expect((await createPatient({ fullName: 'Bad Gender', gender: 'UNKNOWN' })).status).toBe(400);

    const updated = await reception.patch(`/clinic/patients/${id}`, {
      email: '',
      dateOfBirth: null,
      addressLine: '',
      city: 'Mumbai',
      isActive: false,
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
      email: null,
      dateOfBirth: null,
      addressLine: null,
      city: 'Mumbai',
      isActive: false,
    });

    const inactiveList = (await reception.get('/clinic/patients?search=Meera%20Joshi&isActive=false')).body;
    expect(inactiveList.items.map((p: { id: string }) => p.id)).toEqual([id]);
    const activeList = (await reception.get('/clinic/patients?search=Meera%20Joshi&isActive=true')).body;
    expect(activeList.total).toBe(0);
  });
});

describe('duplicate phone prevention', () => {
  it('returns 409 DUPLICATE_PHONE with masked matches unless overridden', async () => {
    const first = (await createPatient({ fullName: 'Anil Sharma', phone: '98111 22233' })).body;
    const dup = await createPatient({ fullName: 'Anil Duplicate', phone: '+91-98111-22233' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_PHONE');
    expect(dup.body.error.details.matches).toEqual([{ id: first.id, fullName: 'Anil Sharma', phone: '••••2233' }]);
    expect(JSON.stringify(dup.body)).not.toContain('9811122233');

    // Still warns even when the existing record is inactive (not merged, not erased).
    await reception.patch(`/clinic/patients/${first.id}`, { isActive: false });
    expect((await createPatient({ fullName: 'Anil Inactive Dup', phone: '+919811122233' })).body.error.code).toBe('DUPLICATE_PHONE');

    // Explicit override succeeds.
    const allowed = await createPatient({ fullName: 'Anil Family', phone: '+919811122233', allowDuplicatePhone: true });
    expect(allowed.status).toBe(201);

    // Same phone in another clinic does not conflict.
    const otherClinic = await createPatient({ fullName: 'Other Clinic Anil', phone: '+919811122233' }, b.admin);
    expect(otherClinic.status).toBe(201);
  });
});

describe('quick search', () => {
  it('matches name substring or normalized phone, masks phones, excludes erased/merged, and logs LIST', async () => {
    const kept = (await createPatient({ fullName: 'Zoya Searchable', phone: '98333 44455' })).body;
    const merged = (await createPatient({ fullName: 'Zoya Merged', phone: '98333 44456' })).body;
    const erased = (await createPatient({ fullName: 'Zoya Erased', phone: '98333 44457' })).body;
    expect((await a.admin.post(`/clinic/patients/${merged.id}/merge`, { targetPatientId: kept.id, reason: 'Duplicate profile' })).status).toBe(200);
    const reqId = (await reception.post(`/clinic/patients/${erased.id}/erasure-requests`)).body.id;
    expect((await a.admin.post(`/clinic/privacy/erasure-requests/${reqId}/complete`, { reason: 'Created by mistake' })).status).toBe(200);

    const byName = await doctor1.client.get('/clinic/patients/search?q=zoya');
    expect(byName.status).toBe(200);
    expect(byName.body.items.map((p: { id: string; phone: string }) => [p.id, p.phone])).toEqual([[kept.id, '••••4455']]);
    expect(JSON.stringify(byName.body)).not.toContain('9833344455');

    const byPhone = await doctor1.client.get('/clinic/patients/search?q=98333%2044455');
    expect(byPhone.status).toBe(200);
    expect(byPhone.body.items.map((p: { id: string; phone: string }) => [p.id, p.phone])).toEqual([[kept.id, '••••4455']]);

    expect((await doctor1.client.get('/clinic/patients/search?q=z')).body).toEqual({ items: [] });
    expect((await doctor1.client.get('/clinic/patients/search')).body).toEqual({ items: [] });

    const { rows } = await h.owner.query(
      `SELECT action FROM patient_access_logs WHERE patient_id = $1 AND action = 'LIST'`,
      [kept.id],
    );
    expect(rows.length).toBeGreaterThanOrEqual(2);
  });
});

describe('patient merge', () => {
  it('reassigns appointments, marks source inactive/merged, writes MERGE access logs and audit log', async () => {
    const source = (await createPatient({ fullName: 'Dup Source', phone: '98444 10001' })).body;
    const target = (await createPatient({ fullName: 'Dup Target', phone: '98444 10002' })).body;
    const appt = await insertAppointment({ branchId: branch1, doctorProfileId: doctor1.id, patientId: source.id, startsOffsetHours: 24, endsOffsetHours: 25 });

    expect((await doctor1.client.post(`/clinic/patients/${source.id}/merge`, { targetPatientId: target.id, reason: 'No right' })).status).toBe(403);
    expect((await reception.post(`/clinic/patients/${source.id}/merge`, { targetPatientId: target.id, reason: 'No right' })).status).toBe(403);

    const res = await a.admin.post(`/clinic/patients/${source.id}/merge`, { targetPatientId: target.id, reason: 'Confirmed same patient' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ sourcePatientId: source.id, targetPatientId: target.id, movedAppointments: 1 });
    expect(res.body.target.mergedFromIds).toEqual([source.id]);

    const { rows: [moved] } = await h.owner.query('SELECT patient_id FROM appointments WHERE id = $1', [appt.id]);
    expect(moved.patient_id).toBe(target.id);
    const { rows: [srcRow] } = await h.owner.query('SELECT is_active, merged_into_id FROM patients WHERE id = $1', [source.id]);
    expect(srcRow).toEqual({ is_active: false, merged_into_id: target.id });

    expect((await a.admin.get(`/clinic/patients/${target.id}`)).body.mergedFromIds).toEqual([source.id]);
    expect((await a.admin.get('/clinic/patients?search=Dup%20Source')).body.total).toBe(0);
    expect((await reception.patch(`/clinic/patients/${source.id}`, { isActive: true })).body.error.code).toBe('PATIENT_MERGED');

    const { rows: accessLogs } = await h.owner.query(
      `SELECT patient_id FROM patient_access_logs WHERE action = 'MERGE' AND patient_id = ANY($1)`,
      [[source.id, target.id]],
    );
    expect(accessLogs.map((r: { patient_id: string }) => r.patient_id).sort()).toEqual([source.id, target.id].sort());

    const { rows: [auditRow] } = await h.owner.query(
      `SELECT action, metadata FROM audit_logs WHERE tenant_id = $1 AND action = 'patient.merged' AND entity_id = $2`,
      [a.id, target.id],
    );
    expect(auditRow.metadata).toEqual({
      sourcePatientId: source.id,
      targetPatientId: target.id,
      reason: 'Confirmed same patient',
      movedAppointments: 1,
    });
  });

  it('rejects self-merge, erased, chained merges, open erasure requests, and cross-tenant IDs', async () => {
    const p1 = (await createPatient({ fullName: 'Merge One', phone: '98555 10001' })).body;
    const p2 = (await createPatient({ fullName: 'Merge Two', phone: '98555 10002' })).body;
    const p3 = (await createPatient({ fullName: 'Merge Three', phone: '98555 10003' })).body;
    const foreign = (await createPatient({ fullName: 'Foreign', phone: '98555 10004' }, b.admin)).body;

    expect((await a.admin.post(`/clinic/patients/${p1.id}/merge`, { targetPatientId: p1.id, reason: 'Self' })).body.error.code).toBe('SAME_PATIENT');
    expect((await a.admin.post(`/clinic/patients/${p1.id}/merge`, { targetPatientId: foreign.id, reason: 'Cross tenant' })).status).toBe(404);
    expect((await b.admin.post(`/clinic/patients/${p1.id}/merge`, { targetPatientId: foreign.id, reason: 'Cross tenant' })).status).toBe(404);

    // Open erasure blocks merge.
    const er = (await reception.post(`/clinic/patients/${p2.id}/erasure-requests`)).body.id;
    expect((await a.admin.post(`/clinic/patients/${p1.id}/merge`, { targetPatientId: p2.id, reason: 'Blocked' })).body.error.code).toBe('ERASURE_PENDING');
    await a.admin.post(`/clinic/privacy/erasure-requests/${er}/reject`, { reason: 'Will merge instead' });

    // Merge p1 -> p2; then neither p1 nor p2 can be merged into p3 (no chains).
    expect((await a.admin.post(`/clinic/patients/${p1.id}/merge`, { targetPatientId: p2.id, reason: 'Valid merge' })).status).toBe(200);
    expect((await a.admin.post(`/clinic/patients/${p1.id}/merge`, { targetPatientId: p3.id, reason: 'Already merged source' })).body.error.code).toBe('PATIENT_MERGED');
    expect((await a.admin.post(`/clinic/patients/${p3.id}/merge`, { targetPatientId: p1.id, reason: 'Merged target' })).body.error.code).toBe('PATIENT_MERGED');
    expect((await a.admin.post(`/clinic/patients/${p2.id}/merge`, { targetPatientId: p3.id, reason: 'Chain target as source' })).body.error.code).toBe('PATIENT_MERGED');

    // Erased patient cannot merge.
    const erased = (await createPatient({ fullName: 'Erased Merge', phone: '98555 10005' })).body;
    const er2 = (await reception.post(`/clinic/patients/${erased.id}/erasure-requests`)).body.id;
    await a.admin.post(`/clinic/privacy/erasure-requests/${er2}/complete`, { reason: 'Duplicate mistyped entry' });
    expect((await a.admin.post(`/clinic/patients/${erased.id}/merge`, { targetPatientId: p3.id, reason: 'Erased source' })).body.error.code).toBe('PATIENT_ERASED');
  });

  it('handles concurrent opposing merges without deadlocking', async () => {
    const x = (await createPatient({ fullName: 'Race X', phone: '98666 10001' })).body;
    const y = (await createPatient({ fullName: 'Race Y', phone: '98666 10002' })).body;
    const results = await Promise.all([
      a.admin.post(`/clinic/patients/${x.id}/merge`, { targetPatientId: y.id, reason: 'Merge X into Y' }),
      a.admin.post(`/clinic/patients/${y.id}/merge`, { targetPatientId: x.id, reason: 'Merge Y into X' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});

describe('consent preservation and retention across merges', () => {
  it('honors newer WITHDRAWN from merged source and breaks equal-timestamp ties in favor of WITHDRAWN', async () => {
    const target = (await createPatient({ fullName: 'Consent Target', phone: '98777 10001' })).body;
    const source = (await createPatient({ fullName: 'Consent Source', phone: '98777 10002' })).body;

    // Newer WITHDRAWN on merged source beats earlier GRANTED on target.
    await reception.post(`/clinic/patients/${target.id}/consents`, {
      purpose: 'APPOINTMENT_MESSAGES', action: 'GRANTED', method: 'IN_PERSON', givenBy: 'PATIENT', noticeId,
    });
    await reception.post(`/clinic/patients/${source.id}/consents`, {
      purpose: 'APPOINTMENT_MESSAGES', action: 'WITHDRAWN', method: 'PHONE', givenBy: 'PATIENT',
    });

    // Equal timestamp tie on MARKETING: give GRANTED a higher UUID so only the WITHDRAWN tie-breaker saves it.
    const sameTs = new Date('2026-06-01T10:00:00.000Z');
    const suffix = randomUUID().slice(8);
    await h.owner.query(
      `INSERT INTO consent_records (id, tenant_id, patient_id, purpose, action, notice_id, method, given_by, created_at)
       VALUES ($1, $2, $3, 'MARKETING', 'GRANTED', $4, 'WEB', 'PATIENT', $5),
              ($6, $2, $7, 'MARKETING', 'WITHDRAWN', NULL, 'PHONE', 'PATIENT', $5)`,
      [`ffffffff${suffix}`, a.id, target.id, noticeId, sameTs, `00000000${suffix}`, source.id],
    );

    expect((await a.admin.post(`/clinic/patients/${source.id}/merge`, { targetPatientId: target.id, reason: 'Merge consent check' })).status).toBe(200);
    expect(await consented(a.id, target.id, 'APPOINTMENT_MESSAGES')).toBe(false);
    expect(await consented(a.id, target.id, 'MARKETING')).toBe(false);
    const current = await consentsNow(a.id, target.id);
    expect(current.map((c) => [c.purpose, c.action])).toEqual([
      ['APPOINTMENT_MESSAGES', 'WITHDRAWN'],
      ['MARKETING', 'WITHDRAWN'],
    ]);
    const history = (await a.admin.get(`/clinic/patients/${target.id}/consents`)).body;
    expect(history).toHaveLength(4);
    const exported = (await a.admin.get(`/clinic/patients/${target.id}/export`)).body;
    expect(exported.consents).toHaveLength(4);
  });

  it('skips merged source patients in retention expiration query', async () => {
    const c = await h.clinic();
    const target = (await createPatient({ fullName: 'Old Target', phone: '98888 10001' }, c.admin)).body;
    const source = (await createPatient({ fullName: 'Old Source', phone: '98888 10002' }, c.admin)).body;
    expect((await c.admin.post(`/clinic/patients/${source.id}/merge`, { targetPatientId: target.id, reason: 'Merge before retention' })).status).toBe(200);
    await agePatient(target.id, 800);
    await agePatient(source.id, 800);

    const expired = await h.app.get(DbService).tenant(
      { tenantId: c.id, userId: '' },
      (tx) => expiredPatients(tx, c.id, 730, 100),
    );
    expect(expired).toEqual([{ id: target.id }]);
  });
});

describe('patient appointments endpoint scoping and buckets', () => {
  it('scopes doctors to own appointments, branch receptionists to assigned branches, and filters by bucket', async () => {
    const p = (await createPatient({ fullName: 'Appt Patient', phone: '98999 10001' })).body;
    const up1 = await insertAppointment({ branchId: branch1, doctorProfileId: doctor1.id, patientId: p.id, status: 'CONFIRMED', startsOffsetHours: 240, endsOffsetHours: 241 });
    const past1 = await insertAppointment({ branchId: branch1, doctorProfileId: doctor1.id, patientId: p.id, status: 'COMPLETED', startsOffsetHours: -240, endsOffsetHours: -239 });
    const cancel1 = await insertAppointment({ branchId: branch1, doctorProfileId: doctor1.id, patientId: p.id, status: 'CANCELLED', startsOffsetHours: 264, endsOffsetHours: 265 });
    const up2 = await insertAppointment({ branchId: branch2, doctorProfileId: doctor2.id, patientId: p.id, status: 'PENDING_APPROVAL', startsOffsetHours: 288, endsOffsetHours: 289 });
    const past2 = await insertAppointment({ branchId: branch2, doctorProfileId: doctor2.id, patientId: p.id, status: 'CONFIRMED', startsOffsetHours: -288, endsOffsetHours: -287 });

    // Doctor sees strictly their own appointments.
    const docAll = await doctor1.client.get(`/clinic/patients/${p.id}/appointments`);
    expect(docAll.status).toBe(200);
    expect(docAll.body.total).toBe(3);
    expect(docAll.body.items.map((x: { id: string }) => x.id).sort()).toEqual([up1.id, past1.id, cancel1.id].sort());
    expect(docAll.body.items[0]).toMatchObject({
      doctor: { id: doctor1.id, displayName: 'Dr. One' },
      branch: { id: branch1, name: 'Main' },
    });

    // Branch-assigned receptionist sees only their assigned branch.
    const deskRes = await branchReception.get(`/clinic/patients/${p.id}/appointments`);
    expect(deskRes.body.items.map((x: { id: string }) => x.id).sort()).toEqual([up1.id, past1.id, cancel1.id].sort());

    // Unassigned receptionist and admin see all.
    expect((await reception.get(`/clinic/patients/${p.id}/appointments`)).body.total).toBe(5);
    expect((await a.admin.get(`/clinic/patients/${p.id}/appointments?bucket=upcoming`)).body.items.map((x: { id: string }) => x.id)).toEqual([up1.id, up2.id]);
    expect((await a.admin.get(`/clinic/patients/${p.id}/appointments?bucket=history`)).body.items.map((x: { id: string }) => x.id)).toEqual([past1.id, past2.id]);
    expect((await a.admin.get(`/clinic/patients/${p.id}/appointments?bucket=cancelled`)).body.items.map((x: { id: string }) => x.id)).toEqual([cancel1.id]);

    // Pagination & cross-tenant isolation.
    const page = (await a.admin.get(`/clinic/patients/${p.id}/appointments?page=1&pageSize=2`)).body;
    expect(page.total).toBe(5);
    expect(page.items).toHaveLength(2);
    expect((await b.admin.get(`/clinic/patients/${p.id}/appointments`)).status).toBe(404);
  });
});

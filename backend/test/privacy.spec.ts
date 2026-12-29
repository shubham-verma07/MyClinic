import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbService } from '../src/database/db.service.js';
import { AuditService } from '../src/modules/audit/audit.service.js';
import { isConsented } from '../src/modules/privacy/consent.js';
import { runRetention } from '../src/modules/privacy/retention-job.js';
import { Harness, type Client, type ClinicFixture } from './harness.js';

let h: Harness;
let a: ClinicFixture;
let b: ClinicFixture;
let doctor: Client;
let reception: Client;
let noticeId: string;
const NOTICE = 'We use your name and phone number to run your appointments. Ask us at any time to correct or erase them.';

beforeAll(async () => {
  h = await Harness.start();
  [a, b] = [await h.clinic(), await h.clinic()];
  doctor = (await h.staff(a, ['DOCTOR'])).client;
  reception = (await h.staff(a, ['RECEPTIONIST'])).client;
  noticeId = (await a.admin.post('/clinic/privacy/notices', { language: 'en', body: NOTICE })).body.id;
});
afterAll(() => h.stop());

const newPatient = async (extra: object = {}) =>
  (await reception.post('/clinic/patients', { fullName: 'Ravi Kumar', phone: '98765 43210', allowDuplicatePhone: true, ...extra })).body as { id: string };
const consent = (id: string, extra: object = {}) => reception.post(`/clinic/patients/${id}/consents`, {
  purpose: 'APPOINTMENT_MESSAGES', action: 'GRANTED', method: 'IN_PERSON', givenBy: 'PATIENT', noticeId, ...extra,
});
const age = (id: string, days: number) => h.owner.query(`UPDATE patients SET created_at = now() - make_interval(days => $2) WHERE id = $1`, [id, days]);

describe('patient records', () => {
  it('store the phone number encrypted, find it exactly, and mask it in lists', async () => {
    const { id } = await newPatient({ phone: '9000011111' });
    const { rows: [row] } = await h.owner.query('SELECT phone_encrypted, phone_index FROM patients WHERE id = $1', [id]);
    expect(row.phone_encrypted.toString('latin1')).not.toContain('9000011111');
    expect(row.phone_index).not.toContain('9000011111');
    const { body } = await doctor.get('/clinic/patients?phone=%2B919000011111');
    expect(body.items.map((p: { id: string; phone: string }) => [p.id, p.phone])).toEqual([[id, '••••1111']]);
    expect((await doctor.get(`/clinic/patients/${id}`)).body.phone).toBe('+919000011111');
  });

  it('give the same number a different index in another clinic', async () => {
    const { id } = await newPatient({ phone: '9000022222' });
    const other = (await b.admin.post('/clinic/patients', { fullName: 'Same Number', phone: '9000022222' })).body.id;
    const { rows } = await h.owner.query('SELECT DISTINCT phone_index FROM patients WHERE id = ANY($1)', [[id, other]]);
    expect(rows).toHaveLength(2);
  });

  it('follow the roles', async () => {
    const { id } = await newPatient();
    expect((await doctor.post('/clinic/patients', { fullName: 'Not Allowed' })).status).toBe(403);
    expect((await doctor.patch(`/clinic/patients/${id}`, { fullName: 'Not Allowed' })).status).toBe(403);
    for (const client of [doctor, reception]) {
      expect((await client.get(`/clinic/patients/${id}/access-log`)).status).toBe(403);
      expect((await client.get(`/clinic/patients/${id}/export`)).status).toBe(403);
      expect((await client.put('/clinic/privacy/retention', { patientDays: 1000, autoErase: true })).status).toBe(403);
    }
    // A Super Admin has no role inside the clinic.
    h.superAdmin.clinicId = a.id;
    expect((await h.superAdmin.get(`/clinic/patients/${id}`)).status).toBe(403);
    h.superAdmin.clinicId = undefined;
  });
});

describe('another clinic', () => {
  it('cannot reach a patient through any route', async () => {
    const { id } = await newPatient();
    const request = (await reception.post(`/clinic/patients/${id}/erasure-requests`)).body.id;
    const attempts = await Promise.all([
      b.admin.get(`/clinic/patients/${id}`), b.admin.patch(`/clinic/patients/${id}`, { fullName: 'Taken Over' }),
      b.admin.get(`/clinic/patients/${id}/consents`), b.admin.get(`/clinic/patients/${id}/export`),
      b.admin.get(`/clinic/patients/${id}/access-log`), b.admin.post(`/clinic/patients/${id}/erasure-requests`),
      b.admin.post(`/clinic/patients/${id}/consents`, { purpose: 'MARKETING', action: 'WITHDRAWN', method: 'WEB', givenBy: 'PATIENT' }),
      b.admin.post(`/clinic/privacy/erasure-requests/${request}/complete`, { reason: 'long enough reason' }),
      b.admin.post(`/clinic/privacy/erasure-requests/${request}/reject`, { reason: 'long enough reason' }),
    ]);
    expect(attempts.map((r) => r.status)).toEqual(Array(9).fill(404));
    b.admin.clinicId = a.id;
    expect((await b.admin.get(`/clinic/patients/${id}`)).status).toBe(403);
    b.admin.clinicId = b.id;
    expect((await b.admin.get('/clinic/patients?search=Ravi')).body.total).toBe(0);
    expect((await b.admin.get('/clinic/privacy/erasure-requests')).body.total).toBe(0);
  });

  it('cannot lend its notice', async () => {
    const foreign = (await b.admin.post('/clinic/privacy/notices', { language: 'en', body: NOTICE })).body.id;
    expect((await consent((await newPatient()).id, { noticeId: foreign })).body.error.code).toBe('NOTICE_REQUIRED');
  });
});

describe('consent', () => {
  const consented = (id: string, purpose: 'APPOINTMENT_MESSAGES' | 'MARKETING') =>
    h.app.get(DbService).tenant({ tenantId: a.id, userId: '' }, (tx) => isConsented(tx, a.id, id, purpose));

  it('covers one purpose, can be withdrawn, and keeps its history', async () => {
    const { id } = await newPatient();
    expect(await consented(id, 'APPOINTMENT_MESSAGES')).toBe(false);
    expect((await consent(id)).status).toBe(201);
    expect(await consented(id, 'APPOINTMENT_MESSAGES')).toBe(true);
    expect(await consented(id, 'MARKETING')).toBe(false);
    const { body } = await consent(id, { action: 'WITHDRAWN', noticeId: undefined, method: 'PHONE' });
    expect(body).toMatchObject([{ purpose: 'APPOINTMENT_MESSAGES', action: 'WITHDRAWN' }]);
    expect(await consented(id, 'APPOINTMENT_MESSAGES')).toBe(false);
    const history = (await doctor.get(`/clinic/patients/${id}/consents`)).body;
    expect(history.map((c: { action: string }) => c.action)).toEqual(['WITHDRAWN', 'GRANTED']);
    expect(history[1].notice).toMatchObject({ language: 'en', version: 1 });
  });

  it('needs the notice that was shown, and a guardian for a minor', async () => {
    expect((await consent((await newPatient()).id, { noticeId: undefined })).body.error.code).toBe('NOTICE_REQUIRED');
    const { id } = await newPatient({ isMinor: true });
    expect((await consent(id)).body.error.code).toBe('GUARDIAN_REQUIRED');
    expect((await consent(id, { givenBy: 'GUARDIAN' })).body.error.code).toBe('GUARDIAN_REQUIRED');
    expect((await consent(id, { givenBy: 'GUARDIAN', guardianName: 'Sita Kumar' })).status).toBe(201);
  });
});

describe('privacy notices', () => {
  it('get a new version per change and are public in their newest one', async () => {
    const c = await h.clinic();
    const { body: { slug } } = await c.admin.get('/clinic/profile');
    expect((await h.client().get(`/public/clinics/${slug}/privacy-notice`)).status).toBe(404);
    await c.admin.post('/clinic/privacy/notices', { language: 'en', body: NOTICE });
    await c.admin.post('/clinic/privacy/notices', { language: 'en', body: `${NOTICE} Second version.` });
    const { body } = await h.client().get(`/public/clinics/${slug}/privacy-notice?language=en`);
    expect(body).toMatchObject({ version: 2, clinicName: c.name });
    expect(body.body).toContain('Second version');
    expect((await h.client().get(`/public/clinics/${slug}/privacy-notice?language=hi`)).status).toBe(404);
  });
});

describe('access log', () => {
  it('names who listed, opened, changed and exported a patient', async () => {
    const { id } = await newPatient({ fullName: 'Logged Person' });
    await doctor.get('/clinic/patients?search=Logged');
    await doctor.get(`/clinic/patients/${id}`);
    await reception.patch(`/clinic/patients/${id}`, { fullName: 'Logged Person Two' });
    const exported = await a.admin.get(`/clinic/patients/${id}/export`);
    expect(exported.body).toMatchObject({ patient: { fullName: 'Logged Person Two', phone: '+919876543210' }, consents: [], appointments: [] });
    const { body } = await a.admin.get(`/clinic/patients/${id}/access-log`);
    expect(body.items.map((e: { action: string }) => e.action)).toEqual(['EXPORT', 'UPDATE', 'VIEW', 'LIST', 'CREATE']);
    expect(body.items.every((e: { by: string }) => e.by)).toBe(true);
    const { rows } = await h.owner.query('SELECT * FROM patient_access_logs WHERE patient_id = $1', [id]);
    expect(JSON.stringify(rows)).not.toMatch(/Logged|98765/);
  });
});

describe('erasure', () => {
  const request = async (id: string) => (await reception.post(`/clinic/patients/${id}/erasure-requests`)).body.id as string;

  it('waits for the retention period unless a reason is given, then removes the identity', async () => {
    const { id } = await newPatient({ isMinor: true });
    await consent(id, { givenBy: 'GUARDIAN', guardianName: 'Sita Kumar' });
    const requestId = await request(id);
    expect((await reception.post(`/clinic/patients/${id}/erasure-requests`)).body.error.code).toBe('ERASURE_PENDING');
    const complete = (body: object = {}) => a.admin.post(`/clinic/privacy/erasure-requests/${requestId}/complete`, body);
    expect((await reception.post(`/clinic/privacy/erasure-requests/${requestId}/complete`)).status).toBe(403);
    expect((await complete()).body.error.code).toBe('RETENTION_ACTIVE');
    expect((await complete({ reason: 'Registered by mistake' })).status).toBe(200);
    expect((await complete({ reason: 'Registered by mistake' })).body.error.code).toBe('ALREADY_DECIDED');

    const { rows: [row] } = await h.owner.query('SELECT full_name, phone_encrypted, phone_index, erased_at FROM patients WHERE id = $1', [id]);
    expect(row).toMatchObject({ full_name: 'Erased patient', phone_encrypted: null, phone_index: null, erased_at: expect.any(Date) });
    const consents = (await a.admin.get(`/clinic/patients/${id}/consents`)).body;
    expect(consents).toMatchObject([{ guardianName: null, action: 'GRANTED' }]);
    expect((await reception.patch(`/clinic/patients/${id}`, { fullName: 'Back Again' })).body.error.code).toBe('PATIENT_ERASED');
  });

  it('needs no reason after the period and can be rejected with one', async () => {
    const [old, kept] = [await newPatient(), await newPatient()];
    await age(old.id, 1100);
    expect((await a.admin.post(`/clinic/privacy/erasure-requests/${await request(old.id)}/complete`)).status).toBe(200);
    const keptRequest = await request(kept.id);
    expect((await a.admin.post(`/clinic/privacy/erasure-requests/${keptRequest}/reject`, {})).status).toBe(400);
    expect((await a.admin.post(`/clinic/privacy/erasure-requests/${keptRequest}/reject`, { reason: 'Records are needed by law' })).status).toBe(200);
    expect((await a.admin.get(`/clinic/patients/${kept.id}`)).body.fullName).toBe('Ravi Kumar');
  });

  it('is refused while an appointment lies ahead', async () => {
    const { id } = await newPatient();
    const { rows: [d] } = await h.owner.query('SELECT id FROM doctor_profiles WHERE tenant_id = $1 LIMIT 1', [a.id]);
    const { body: branch } = await a.admin.post('/clinic/branches', { name: `Branch ${randomUUID().slice(0, 8)}` });
    await h.owner.query(
      `INSERT INTO appointments (id, tenant_id, branch_id, doctor_profile_id, patient_id, appointment_number, starts_at, ends_at)
       VALUES ($1, $2, $3, $4, $5, $6, now() + interval '1 day', now() + interval '25 hours')`,
      [randomUUID(), a.id, branch.id, d.id, id, `PRV-${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`]);
    const res = await a.admin.post(`/clinic/privacy/erasure-requests/${await request(id)}/complete`, { reason: 'Registered by mistake' });
    expect(res.body.error.code).toBe('UPCOMING_APPOINTMENTS');
  });
});

describe('retention job', () => {
  it('erases expired patients only where the clinic turned it on', async () => {
    const [on, off] = [await h.clinic(), await h.clinic()];
    const add = async (c: ClinicFixture, days: number) => {
      const { id } = (await c.admin.post('/clinic/patients', { fullName: 'Old Patient', phone: '9876543210', allowDuplicatePhone: true })).body;
      await age(id, days);
      return id as string;
    };
    const [expired, recent, elsewhere] = [await add(on, 800), await add(on, 700), await add(off, 5000)];
    expect((await on.admin.get('/clinic/privacy/retention')).body).toEqual({ patientDays: 1095, autoErase: false });
    expect((await on.admin.put('/clinic/privacy/retention', { patientDays: 10, autoErase: true })).status).toBe(400);
    expect((await on.admin.put('/clinic/privacy/retention', { patientDays: 730, autoErase: true })).status).toBe(200);

    const job = () => runRetention(h.app.get(DbService), h.app.get(AuditService));
    expect((await job()).erased).toBe(1);
    expect((await job()).erased).toBe(0);
    const { rows } = await h.owner.query('SELECT id FROM patients WHERE id = ANY($1) AND erased_at IS NOT NULL', [[expired, recent, elsewhere]]);
    expect(rows).toEqual([{ id: expired }]);
    expect((await on.admin.get(`/clinic/patients/${expired}/access-log`)).body.items[0]).toMatchObject({ action: 'ERASE', by: 'Retention job' });
  });

  it('removes sign-in data 90 days after it ended', async () => {
    const c = await h.clinic();
    await h.client().login(c.adminEmail);
    await h.owner.query(`UPDATE sessions s SET revoked_at = now() - interval '91 days' FROM users u WHERE u.id = s.user_id AND u.email = $1`, [c.adminEmail]);
    expect((await runRetention(h.app.get(DbService), h.app.get(AuditService))).sessions).toBeGreaterThanOrEqual(2);
    const { rows } = await h.owner.query('SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = $1', [c.adminEmail]);
    expect(rows).toEqual([]);
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, uniqEmail, type Client, type ClinicFixture } from './harness.js';

let h: Harness;
let clinic: ClinicFixture;
let main: string;
let baner: string;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);

beforeAll(async () => {
  h = await Harness.start();
  clinic = await h.clinic();
  [main, baner] = await Promise.all(['Main', 'Baner'].map(async (name) => (await clinic.admin.post('/clinic/branches', { name })).body.id));
});
afterAll(() => h.stop());

const add = (body: object = {}, admin = clinic.admin) =>
  admin.post('/doctors', { email: uniqEmail('doc'), displayName: 'Dr. New', branchIds: [main], ...body });
/** Adds a doctor who has accepted the invitation. */
async function doctor(body: object = {}): Promise<{ id: string; client: Client }> {
  const res = await add(body);
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return { id: res.body.doctor.id, client: await h.accept(res.body.invitation, clinic.id) };
}
const photo = (client: Client, id: string, bytes: Buffer, type = 'image/png') =>
  client.call('put', `/doctors/${id}/photo`, undefined, { 'Content-Type': type }).send(bytes);

describe('managing doctors', () => {
  it('invites a doctor with a full profile', async () => {
    const res = await add({
      phone: '98765 43210', specialization: 'ENT', qualification: 'MBBS, MS', registrationNumber: 'MMC-1', description: 'Ears first.',
      consultationMinutes: 20, bufferMinutes: 5, slotIntervalMinutes: 30,
    });
    expect(res.status).toBe(201);
    expect(res.body.invitation.url).toContain('#token=');
    expect(res.body.doctor).toMatchObject({
      displayName: 'Dr. New', phone: '+919876543210', specialization: 'ENT', qualification: 'MBBS, MS', registrationNumber: 'MMC-1', description: 'Ears first.',
      consultationMinutes: 20, bufferMinutes: 5, slotIntervalMinutes: 30, isActive: true, access: 'INVITED', availability: 'OFF',
      branches: [{ id: main, name: 'Main' }], photoUpdatedAt: null,
    });
    expect((await clinic.admin.get(`/doctors/${res.body.doctor.id}`)).body).toEqual(res.body.doctor);
  });

  it('turns a staff member into a doctor and keeps their other roles', async () => {
    const member = await h.staff(clinic, ['RECEPTIONIST']);
    const res = await clinic.admin.post('/doctors', { membershipId: member.id, branchIds: [baner], specialization: 'Physiotherapy' });
    expect(res.body).toMatchObject({ doctor: { email: member.email, access: 'ACTIVE', specialization: 'Physiotherapy' }, invitation: null });
    expect((await clinic.admin.get(`/clinic/staff/${member.id}`)).body.roles).toEqual(['RECEPTIONIST', 'DOCTOR']);
    expect((await member.client.get('/doctors/me')).body.id).toBe(res.body.doctor.id);
    expect((await clinic.admin.post('/doctors', { membershipId: member.id, branchIds: [baner] })).body.error.code).toBe('ALREADY_DOCTOR');
  });

  it('links the account a person already has at another clinic', async () => {
    const other = await h.clinic();
    const email = uniqEmail('shared');
    await h.staff(other, ['DOCTOR'], email);
    expect((await add({ email })).status).toBe(201);
    const { rows } = await h.owner.query('SELECT count(*)::int AS n FROM users WHERE email = $1', [email]);
    expect(rows[0].n).toBe(1);
  });

  it('explains incomplete or contradictory input', async () => {
    const codes = async (body: object) => (await clinic.admin.post('/doctors', body)).body.error.code;
    expect(await codes({ branchIds: [main] })).toBe('PERSON_REQUIRED');
    expect(await codes({ branchIds: [], email: uniqEmail('x'), displayName: 'Dr. X' })).toBe('VALIDATION_FAILED');
    expect(await codes({ email: uniqEmail('x'), displayName: 'Dr. X' })).toBe('VALIDATION_FAILED');
    expect(await codes({ branchIds: ['00000000-0000-4000-8000-000000000000'], email: uniqEmail('x'), displayName: 'Dr. X' })).toBe('UNKNOWN_BRANCH');
    expect((await add({ consultationMinutes: 20, bufferMinutes: 10, slotIntervalMinutes: 25 })).body.error.code).toBe('INVALID_INTERVAL');
  });

  it('edits a doctor, and moves them between branches', async () => {
    const { id } = await doctor({ specialization: 'ENT' });
    const res = await clinic.admin.patch(`/doctors/${id}`, { displayName: 'Dr. Renamed', branchIds: [baner], specialization: null, bufferMinutes: 10 });
    expect(res.body).toMatchObject({ displayName: 'Dr. Renamed', branches: [{ name: 'Baner' }], specialization: null, bufferMinutes: 10, consultationMinutes: 15 });
    expect((await clinic.admin.patch(`/doctors/${id}`, { slotIntervalMinutes: 20 })).body.error.code).toBe('INVALID_INTERVAL');
  });

  it('activates and deactivates without touching access', async () => {
    const { id, client } = await doctor();
    expect((await clinic.admin.post(`/doctors/${id}/deactivate`)).body).toMatchObject({ isActive: false, access: 'ACTIVE', availability: 'INACTIVE' });
    expect((await client.get('/doctors/me')).body.isActive).toBe(false);
    expect((await clinic.admin.post(`/doctors/${id}/activate`)).body.isActive).toBe(true);
  });

  it('searches, filters and pages', async () => {
    const own = await h.clinic();
    const [north, south] = await Promise.all(['North', 'South'].map(async (name) => (await own.admin.post('/clinic/branches', { name })).body.id));
    await add({ displayName: 'Dr. Anand', specialization: 'ENT', branchIds: [north], registrationNumber: 'A-77' }, own.admin);
    await add({ displayName: 'Dr. Bose', specialization: 'Cardiology', branchIds: [south] }, own.admin);
    const third = (await add({ displayName: 'Dr. Chopra', specialization: 'ENT', branchIds: [south] }, own.admin)).body.doctor;
    await own.admin.post(`/doctors/${third.id}/deactivate`);
    const names = async (q: string) => (await own.admin.get(`/doctors${q}`)).body.items.map((d: { displayName: string }) => d.displayName.slice(4));
    expect(await names('?search=bos')).toEqual(['Bose']);
    expect(await names('?search=a-77')).toEqual(['Anand']);
    expect(await names('?specialization=ent')).toEqual(['Anand', 'Chopra']);
    expect(await names(`?branchId=${south}&status=ACTIVE`)).toEqual(['Bose']);
    expect(await names('?status=INACTIVE')).toEqual(['Chopra']);
    const page = (await own.admin.get('/doctors?page=2&pageSize=2')).body;
    expect(page).toMatchObject({ total: 3, items: [{ displayName: 'Dr. Chopra' }], specializations: ['Cardiology', 'ENT'] });
  });
});

describe('registration numbers', () => {
  it('are unique in a clinic, whatever their case, also through the staff list and in parallel', async () => {
    const number = `REG-${Date.now()}`;
    const results = await Promise.all([1, 2, 3].map(() => add({ registrationNumber: number })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect((await add({ registrationNumber: number.toLowerCase() })).body.error.code).toBe('REGISTRATION_TAKEN');
    const viaStaff = await clinic.admin.post('/clinic/staff', { email: uniqEmail('x'), displayName: 'Dr. X', roles: ['DOCTOR'], doctorProfile: { registrationNumber: number } });
    expect(viaStaff.body.error.code).toBe('REGISTRATION_TAKEN');
    const { id } = results.find((r) => r.status === 201)!.body.doctor;
    expect((await clinic.admin.patch(`/doctors/${id}`, { registrationNumber: number, description: 'Same number' })).status).toBe(200);
  });
  it('may repeat when the clinic allows it, and never matter across clinics', async () => {
    const other = await h.clinic();
    const branch = (await other.admin.post('/clinic/branches', { name: 'Main' })).body.id;
    await add({ registrationNumber: 'SAME-1' });
    expect((await add({ registrationNumber: 'SAME-1', branchIds: [branch] }, other.admin)).status).toBe(201);
    await other.admin.patch('/scheduling-settings', { allowDuplicateRegistration: true });
    expect((await add({ registrationNumber: 'SAME-1', branchIds: [branch] }, other.admin)).status).toBe(201);
  });
});

describe('profile picture', () => {
  it('is stored, shown to staff, replaced and removed', async () => {
    const { id, client } = await doctor();
    expect((await photo(clinic.admin, id, PNG)).status).toBe(204);
    const res = await client.get(`/doctors/${id}/photo`);
    expect([res.status, res.headers['content-type'], res.headers['x-content-type-options']]).toEqual([200, 'image/png', 'nosniff']);
    expect(Buffer.from(res.body).equals(PNG)).toBe(true);
    expect((await clinic.admin.get(`/doctors/${id}`)).body.photoUpdatedAt).toEqual(expect.any(String));
    expect((await clinic.admin.call('delete', `/doctors/${id}/photo`)).status).toBe(204);
    expect((await clinic.admin.get(`/doctors/${id}/photo`)).status).toBe(404);
  });
  it('must really be a picture of reasonable size', async () => {
    const { id, client } = await doctor();
    expect((await photo(clinic.admin, id, Buffer.from('<svg onload=alert(1)>'))).body.error.code).toBe('NOT_AN_IMAGE');
    expect((await photo(clinic.admin, id, PNG, 'image/svg+xml')).body.error.code).toBe('NOT_AN_IMAGE');
    expect((await photo(clinic.admin, id, Buffer.concat([PNG, Buffer.alloc(301 * 1024)]))).status).toBe(413);
    expect((await photo(client, id, PNG)).status).toBe(403);
  });
});

describe('who sees which doctor', () => {
  it('shows doctors only themselves', async () => {
    const [one, two] = [await doctor(), await doctor()];
    expect((await one.client.get('/doctors')).body).toMatchObject({ total: 1, items: [{ id: one.id }] });
    expect((await one.client.get(`/doctors/${two.id}`)).status).toBe(404);
    for (const path of ['schedule', 'availability', 'breaks', 'leaves', 'photo', 'schedule-history']) {
      expect((await one.client.get(`/doctors/${two.id}/${path}`)).status, path).toBe(404);
    }
    expect((await one.client.get(`/calendar/week?doctorId=${two.id}`)).status).toBe(404);
    expect((await one.client.get(`/leaves?doctorId=${two.id}`)).status).toBe(404);
    expect((await one.client.patch(`/doctors/${one.id}`, { displayName: 'Prof.' })).status).toBe(403);
  });

  it('limits receptionists to their branches, if they have any', async () => {
    const [here, there] = [await doctor({ branchIds: [main] }), await doctor({ branchIds: [baner] })];
    const res = await clinic.admin.post('/clinic/staff', { email: uniqEmail('desk'), displayName: 'Desk', roles: ['RECEPTIONIST'], branchIds: [main] });
    const desk = await h.accept(res.body.invitation, clinic.id);
    expect((await desk.get(`/doctors/${here.id}`)).status).toBe(200);
    expect((await desk.get(`/doctors/${there.id}`)).status).toBe(404);
    expect((await desk.get(`/doctors/${there.id}/schedule`)).status).toBe(404);
    expect((await desk.get(`/doctors?branchId=${baner}`)).status).toBe(404);
    expect((await desk.get(`/calendar/day?branchId=${baner}`)).status).toBe(404);
    const free = (await h.staff(clinic, ['RECEPTIONIST'])).client;
    expect((await free.get(`/doctors/${there.id}`)).status).toBe(200);
  });

  it('hides everything from other clinics, for reading and writing', async () => {
    const { id } = await doctor();
    const other = await h.clinic();
    const day = '2030-01-07';
    const attempts = [
      other.admin.get(`/doctors/${id}`), other.admin.patch(`/doctors/${id}`, { displayName: 'Hacked' }), other.admin.post(`/doctors/${id}/deactivate`),
      photo(other.admin, id, PNG), other.admin.get(`/doctors/${id}/photo`), other.admin.get(`/doctors/${id}/schedule`), other.admin.put(`/doctors/${id}/schedule`, { sessions: [] }),
      other.admin.post(`/doctors/${id}/schedule-overrides`, { date: day, sessions: [] }), other.admin.get(`/doctors/${id}/availability`),
      other.admin.post(`/doctors/${id}/breaks`, { weekday: 1, start: '10:00', end: '10:15', kind: 'TEA' }),
      other.admin.post(`/doctors/${id}/leaves`, { duration: 'FULL_DAY', category: 'OTHER', startDate: day }), other.admin.get(`/calendar/day?doctorId=${id}`),
    ];
    for (const res of await Promise.all(attempts)) expect(res.status, res.request.url).toBe(404);
    expect((await add({ branchIds: [main] }, other.admin)).body.error.code).toBe('UNKNOWN_BRANCH');
    expect((await clinic.admin.get(`/doctors/${id}`)).body).toMatchObject({ displayName: 'Dr. New', isActive: true });
    expect((await other.admin.get('/doctors')).body.total).toBe(0);
    expect((await h.superAdmin.get('/doctors', { 'X-Clinic-Id': clinic.id })).status).toBe(403);
  });
});

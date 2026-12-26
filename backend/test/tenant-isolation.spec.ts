import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, uniqEmail, type ClinicFixture } from './harness.js';

/** Isolation as an attacker would test it: valid credentials for clinic A, targets in clinic B. */
let h: Harness;
let a: ClinicFixture;
let b: ClinicFixture;
let bBranch: string;
let bStaff: { id: string; email: string };

beforeAll(async () => {
  h = await Harness.start();
  [a, b] = await Promise.all([h.clinic(), h.clinic()]);
  bBranch = (await b.admin.post('/clinic/branches', { name: 'Secret Branch' })).body.id;
  bStaff = await h.staff(b, ['DOCTOR']);
});
afterAll(() => h.stop());

describe('choosing a clinic', () => {
  it('rejects a clinic ID the user does not belong to, on every clinic route', async () => {
    for (const path of ['/clinic/profile', '/clinic/branches', '/clinic/staff', '/clinic/dashboard', '/clinic/audit-logs', `/clinic/staff/${bStaff.id}`]) {
      const res = await a.admin.get(path, { 'X-Clinic-Id': b.id });
      expect(res.status, path).toBe(403);
      expect(res.body.error.code).toBe('CLINIC_ACCESS_DENIED');
    }
  });

  it('gives the same answer for a clinic that does not exist', async () => {
    const res = await a.admin.get('/clinic/profile', { 'X-Clinic-Id': '00000000-0000-4000-8000-000000000000' });
    expect([res.status, res.body.error.code]).toEqual([403, 'CLINIC_ACCESS_DENIED']);
  });

  it('requires a well-formed clinic ID', async () => {
    const res = await h.client().adopt({ body: { accessToken: a.admin.accessToken }, headers: {} } as never).get('/clinic/profile');
    expect([res.status, res.body.error.code]).toEqual([400, 'CLINIC_REQUIRED']);
  });

  it('gives a Super Admin no access inside a clinic', async () => {
    expect((await h.superAdmin.get('/clinic/staff', { 'X-Clinic-Id': b.id })).status).toBe(403);
  });
});

describe('using IDs from another clinic', () => {
  it('cannot read or change its staff', async () => {
    expect((await a.admin.get(`/clinic/staff/${bStaff.id}`)).status).toBe(404);
    expect((await a.admin.patch(`/clinic/staff/${bStaff.id}`, { displayName: 'Hacked' })).status).toBe(404);
    for (const action of ['disable', 'enable', 'invitation']) {
      expect((await a.admin.post(`/clinic/staff/${bStaff.id}/${action}`)).status, action).toBe(404);
    }
    expect((await b.admin.get(`/clinic/staff/${bStaff.id}`)).body).toMatchObject({ displayName: 'Staff Member', status: 'ACTIVE' });
  });

  it('cannot change its branches', async () => {
    expect((await a.admin.patch(`/clinic/branches/${bBranch}`, { name: 'Hacked' })).status).toBe(404);
  });

  it('cannot assign staff to its branches', async () => {
    const res = await a.admin.post('/clinic/staff', { email: uniqEmail('x'), displayName: 'Xx', roles: ['DOCTOR'], branchIds: [bBranch] });
    expect([res.status, res.body.error.code]).toEqual([400, 'UNKNOWN_BRANCH']);
  });

  it('cannot smuggle a tenant ID in the body', async () => {
    for (const field of ['tenantId', 'tenant_id', 'clinicId']) {
      const res = await a.admin.post('/clinic/branches', { name: 'Smuggled', [field]: b.id });
      expect([res.status, res.body.error.code], field).toEqual([400, 'VALIDATION_FAILED']);
    }
    expect((await a.admin.patch('/clinic/profile', { status: 'ACTIVE' })).status).toBe(400);
  });
});

describe('lists', () => {
  it('contain only the current clinic', async () => {
    const staff = (await a.admin.get('/clinic/staff')).body;
    expect(staff.items.map((s: { email: string }) => s.email)).toEqual([a.adminEmail]);
    expect((await a.admin.get(`/clinic/staff?search=${bStaff.email}`)).body.total).toBe(0);
    expect((await a.admin.get('/clinic/branches')).body).toEqual([]);
    const audit = await a.admin.get('/clinic/audit-logs?pageSize=100');
    expect(audit.body.items.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit.body)).not.toContain(b.id);
  });
});

describe('one person in two clinics', () => {
  it('has separate roles and sees each clinic separately', async () => {
    const email = uniqEmail('shared');
    await h.staff(a, ['RECEPTIONIST'], email);
    const { client } = await h.staff(b, ['CLINIC_ADMIN'], email);

    const me = (await client.get('/auth/me')).body;
    expect(Object.fromEntries(me.clinics.map((c: { id: string; roles: string[] }) => [c.id, c.roles])))
      .toEqual({ [a.id]: ['RECEPTIONIST'], [b.id]: ['CLINIC_ADMIN'] });

    expect((await client.patch('/clinic/profile', { city: 'Pune' })).status).toBe(200);
    client.clinicId = a.id;
    expect((await client.patch('/clinic/profile', { city: 'Pune' })).status).toBe(403);
    expect((await client.get('/clinic/profile')).body.id).toBe(a.id);
  });

  it('loses access to one clinic without losing the other', async () => {
    const email = uniqEmail('shared');
    const inA = await h.staff(a, ['DOCTOR'], email);
    const { client } = await h.staff(b, ['DOCTOR'], email);
    client.clinicId = a.id;
    expect((await client.get('/clinic/profile')).status).toBe(200);
    expect((await a.admin.post(`/clinic/staff/${inA.id}/disable`)).status).toBe(200);
    expect((await client.get('/clinic/profile')).status).toBe(403);
    client.clinicId = b.id;
    expect((await client.get('/clinic/profile')).status).toBe(200);
  });
});

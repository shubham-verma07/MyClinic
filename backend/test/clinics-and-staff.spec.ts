import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, uniq, uniqEmail } from './harness.js';

let h: Harness;
beforeAll(async () => { h = await Harness.start(); });
afterAll(() => h.stop());

describe('Super Admin', () => {
  it('registers a clinic with the Asia/Kolkata default and an invited admin', async () => {
    const slug = uniq('reg');
    const res = await h.superAdmin.post('/platform/clinics', {
      name: 'Registered Clinic', slug, phone: '98765 43210', admin: { displayName: 'First Admin', email: uniqEmail('first') },
    });
    expect(res.status).toBe(201);
    expect(res.body.clinic).toMatchObject({
      slug, timezone: 'Asia/Kolkata', status: 'ACTIVE', phone: '+919876543210', admins: [{ displayName: 'First Admin', status: 'INVITED' }],
    });
    expect(res.body.invitation.url).toMatch(/^http:\/\/localhost:8080\/invite#token=/);

    const duplicate = await h.superAdmin.post('/platform/clinics', { name: 'Other', slug, admin: { displayName: 'Aa', email: uniqEmail('x') } });
    expect([duplicate.status, duplicate.body.error.code]).toEqual([409, 'SLUG_TAKEN']);
  });

  it('validates input and reports every problem', async () => {
    const res = await h.superAdmin.post('/platform/clinics', { name: 'x', slug: 'Bad Slug', timezone: 'Mars/Base', admin: { displayName: 'Aa', email: 'nope' } });
    expect([res.status, res.body.error.code]).toEqual([400, 'VALIDATION_FAILED']);
    expect(res.body.error.details.length).toBeGreaterThanOrEqual(4);
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('edits, searches and filters clinics', async () => {
    const clinic = await h.clinic();
    expect((await h.superAdmin.patch(`/platform/clinics/${clinic.id}`, { city: 'Nashik', website: null })).body.city).toBe('Nashik');
    const found = await h.superAdmin.get(`/platform/clinics?search=${encodeURIComponent(clinic.name)}&status=ACTIVE`);
    expect(found.body).toMatchObject({ total: 1, items: [{ id: clinic.id, staffCount: 1 }] });
    expect((await h.superAdmin.get('/platform/clinics?pageSize=1000')).status).toBe(400);
  });

  it('suspends a clinic at once and can reactivate it', async () => {
    const clinic = await h.clinic();
    expect((await clinic.admin.get('/clinic/profile')).status).toBe(200);
    expect((await h.superAdmin.post(`/platform/clinics/${clinic.id}/suspend`)).body.status).toBe('SUSPENDED');
    const blocked = await clinic.admin.get('/clinic/profile');
    expect([blocked.status, blocked.body.error.code]).toEqual([403, 'CLINIC_SUSPENDED']);
    await h.superAdmin.post(`/platform/clinics/${clinic.id}/reactivate`);
    expect((await clinic.admin.get('/clinic/profile')).status).toBe(200);
  });

  it('sees clinic counts on the dashboard', async () => {
    const { body } = await h.superAdmin.get('/platform/dashboard');
    expect(body.activeClinics).toBeGreaterThan(0);
    expect(body.clinicsWithoutAdmin).toBeInstanceOf(Array);
  });
});

describe('Clinic Admin', () => {
  it('edits the clinic profile', async () => {
    const { admin } = await h.clinic();
    const res = await admin.patch('/clinic/profile', { name: 'Renamed', addressLine: '1 Main Road', email: 'Hello@Clinic.example' });
    expect(res.body).toMatchObject({ name: 'Renamed', addressLine: '1 Main Road', email: 'hello@clinic.example' });
    expect((await admin.patch('/clinic/profile', { name: null })).status).toBe(400);
    expect((await admin.patch('/clinic/profile', { website: 'javascript:alert(1)' })).status).toBe(400);
    expect((await admin.get('/auth/me')).body.clinics[0].name).toBe('Renamed');
  });

  it('creates, renames and closes branches', async () => {
    const { admin } = await h.clinic();
    const branch = (await admin.post('/clinic/branches', { name: 'Main' })).body;
    expect((await admin.post('/clinic/branches', { name: 'Main' })).body.error.code).toBe('BRANCH_NAME_TAKEN');
    const res = await admin.patch(`/clinic/branches/${branch.id}`, { name: 'Central', isActive: false });
    expect(res.body).toMatchObject({ name: 'Central', isActive: false });
    expect((await admin.get('/clinic/dashboard')).body.activeBranches).toBe(0);
  });

  it('invites a doctor with branches and a profile, then edits them', async () => {
    const { admin } = await h.clinic();
    const [one, two] = await Promise.all(['One', 'Two'].map(async (name) => (await admin.post('/clinic/branches', { name })).body.id));
    const email = uniqEmail('doc');
    const invited = await admin.post('/clinic/staff', {
      email, displayName: 'Dr. New', roles: ['DOCTOR'], branchIds: [one],
      doctorProfile: { specialization: 'ENT', consultationMinutes: 20 },
    });
    expect(invited.status).toBe(201);
    expect(invited.body.staff).toMatchObject({ email, status: 'INVITED', branches: [{ id: one }], doctorProfile: { specialization: 'ENT', consultationMinutes: 20 } });

    const id = invited.body.staff.id;
    const edited = await admin.patch(`/clinic/staff/${id}`, { branchIds: [two], doctorProfile: { specialization: 'Cardiology' } });
    expect(edited.body).toMatchObject({ branches: [{ id: two }], doctorProfile: { specialization: 'Cardiology', consultationMinutes: 20 } });
    expect((await admin.post('/clinic/staff', { email, displayName: 'Again', roles: ['DOCTOR'] })).body.error.code).toBe('ALREADY_STAFF');
    expect((await admin.get('/clinic/staff?role=DOCTOR&status=INVITED')).body.total).toBe(1);
  });

  it('cannot remove the last admin, even with parallel requests', async () => {
    const clinic = await h.clinic();
    const second = await h.staff(clinic, ['CLINIC_ADMIN']);
    const first = (await clinic.admin.get(`/clinic/staff?search=${clinic.adminEmail}`)).body.items[0];
    const results = await Promise.all([
      clinic.admin.post(`/clinic/staff/${second.id}/disable`),
      second.client.post(`/clinic/staff/${first.id}/disable`),
    ]);
    const succeeded = results.filter((r) => r.status === 200);
    expect(succeeded).toHaveLength(1);
    const { rows } = await h.owner.query(`SELECT count(*)::int AS n FROM memberships WHERE tenant_id = $1 AND status = 'ACTIVE' AND 'CLINIC_ADMIN' = ANY(roles)`, [clinic.id]);
    expect(rows[0].n).toBe(1);
  });

  it('gets LAST_ADMIN when demoting or disabling themselves alone', async () => {
    const { admin } = await h.clinic();
    const me = (await admin.get('/clinic/staff')).body.items[0];
    expect((await admin.patch(`/clinic/staff/${me.id}`, { roles: ['DOCTOR'] })).body.error.code).toBe('LAST_ADMIN');
    expect((await admin.post(`/clinic/staff/${me.id}/disable`)).body.error.code).toBe('LAST_ADMIN');
  });
});

describe('audit log', () => {
  it('records who did what, and masks platform operators for clinics', async () => {
    const clinic = await h.clinic();
    await clinic.admin.post('/clinic/branches', { name: 'Audited' });
    await h.superAdmin.patch(`/platform/clinics/${clinic.id}`, { city: 'Goa' });

    const own = (await clinic.admin.get('/clinic/audit-logs')).body.items;
    expect(own.map((e: { action: string }) => e.action)).toEqual(['clinic.updated', 'branch.created', 'staff.joined', 'staff.invited', 'clinic.created']);
    expect(own[0]).toMatchObject({ actorType: 'PLATFORM', actorName: 'Platform team', metadata: { fields: ['city'] } });
    expect(own[1]).toMatchObject({ actorType: 'USER', actorName: 'Clinic Admin', metadata: { name: 'Audited' } });
    expect(own[0]).not.toHaveProperty('ip');

    const platform = (await h.superAdmin.get(`/platform/audit-logs?clinicId=${clinic.id}&action=clinic`)).body;
    expect(platform.total).toBe(2);
    expect(platform.items[0]).toMatchObject({ actorName: 'Root Operator', ip: h.superAdmin.ip });
  });

  it('writes nothing when the action fails', async () => {
    const { admin } = await h.clinic();
    const before = (await admin.get('/clinic/audit-logs')).body.total;
    await admin.post('/clinic/staff', { email: uniqEmail('x'), displayName: 'Xx', roles: ['DOCTOR'], branchIds: ['00000000-0000-4000-8000-000000000000'] });
    expect((await admin.get('/clinic/audit-logs')).body.total).toBe(before);
  });
});

it('reports readiness', async () => {
  expect((await h.client().get('/health/ready')).body).toEqual({ status: 'ok', database: 'up', redis: 'up' });
});

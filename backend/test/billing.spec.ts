import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, uniqEmail, type ClinicFixture } from './harness.js';

let h: Harness;
let clinic: ClinicFixture;

beforeAll(async () => {
  h = await Harness.start();
  clinic = await h.clinic();
});
afterAll(() => h.stop());

describe('Billing plans and entitlement limits', () => {
  it('lets Super Admin create a plan, assign it, and enforces branch & staff limits', async () => {
    const code = `starter-${Date.now().toString(36)}`;
    const created = await h.superAdmin.post('/platform/billing/plans', {
      code,
      name: 'Starter',
      description: 'Single branch clinic',
      monthlyPrice: 99900,
      maxBranches: 1,
      maxStaff: 2,
      maxDoctors: 1,
    });
    expect(created.status).toBe(201);

    const assigned = await h.superAdmin.put(`/platform/billing/clinics/${clinic.id}/subscription`, {
      planId: created.body.id,
      status: 'ACTIVE',
    });
    expect(assigned.status).toBe(200);
    expect(assigned.body.plan.code).toBe(code);

    // Clinic admin can read their own subscription & usage.
    const overview = await clinic.admin.get('/clinic/billing/subscription');
    expect(overview.status).toBe(200);
    expect(overview.body.subscription.plan.maxBranches).toBe(1);
    expect(overview.body.usage.branches).toBe(0);

    // First branch succeeds, second hits PLAN_LIMIT_REACHED.
    expect((await clinic.admin.post('/clinic/branches', { name: 'Main Branch' })).status).toBe(201);
    const secondBranch = await clinic.admin.post('/clinic/branches', { name: 'Second Branch' });
    expect(secondBranch.status).toBe(409);
    expect(secondBranch.body.error.code).toBe('PLAN_LIMIT_REACHED');

    // Clinic starts with 1 admin membership; inviting 1 receptionist hits maxStaff=2, next fails.
    expect((await clinic.admin.post('/clinic/staff', {
      email: uniqEmail('rcpt1'),
      displayName: 'Receptionist One',
      roles: ['RECEPTIONIST'],
    })).status).toBe(201);
    const thirdStaff = await clinic.admin.post('/clinic/staff', {
      email: uniqEmail('rcpt2'),
      displayName: 'Receptionist Two',
      roles: ['RECEPTIONIST'],
    });
    expect(thirdStaff.status).toBe(409);
    expect(thirdStaff.body.error.code).toBe('PLAN_LIMIT_REACHED');

    // Raising the limit immediately unlocks creation.
    expect((await h.superAdmin.patch(`/platform/billing/plans/${created.body.id}`, {
      maxBranches: 3,
      maxStaff: 5,
    })).status).toBe(200);
    expect((await clinic.admin.post('/clinic/branches', { name: 'Second Branch' })).status).toBe(201);
  });

  it('prevents clinic users from accessing platform billing routes', async () => {
    expect((await clinic.admin.get('/platform/billing/plans')).status).toBe(403);
    expect((await clinic.admin.post('/platform/billing/plans', {
      code: 'hack', name: 'Hack', monthlyPrice: 0,
    })).status).toBe(403);
  });
});

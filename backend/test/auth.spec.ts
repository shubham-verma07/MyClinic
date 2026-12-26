import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, PASSWORD, tokenOf, uniqEmail, type ClinicFixture } from './harness.js';

let h: Harness;
let clinic: ClinicFixture;

beforeAll(async () => {
  h = await Harness.start();
  clinic = await h.clinic();
});
afterAll(() => h.stop());

describe('login', () => {
  it('returns an access token and keeps the refresh token in a protected cookie', async () => {
    const res = await h.client().post('/auth/login', { email: clinic.adminEmail.toUpperCase(), password: PASSWORD });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['accessToken', 'expiresIn']);
    const cookie = res.headers['set-cookie'][0];
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
  });

  it('does not reveal whether an account exists', async () => {
    const wrong = await h.client().post('/auth/login', { email: clinic.adminEmail, password: 'wrong-password' });
    const unknown = await h.client().post('/auth/login', { email: uniqEmail('nobody'), password: 'wrong-password' });
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
    expect(wrong.body.error.code).toBe(unknown.body.error.code);
  });

  it('limits repeated attempts', async () => {
    const client = h.client();
    const email = uniqEmail('target');
    for (let i = 0; i < 10; i++) expect((await client.post('/auth/login', { email, password: 'x' })).status).toBe(401);
    const blocked = await client.post('/auth/login', { email, password: 'x' });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('access token', () => {
  it('is rejected when missing, malformed, tampered with or unsigned', async () => {
    const [header, payload, signature] = clinic.admin.accessToken!.split('.');
    const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), sub: 'x' })).toString('base64url');
    for (const token of [undefined, 'garbage', `${header}.${forged}.${signature}`, `${none}.${payload}.`]) {
      const client = h.client();
      client.accessToken = token;
      expect((await client.get('/auth/me')).status).toBe(401);
    }
  });
});

describe('refresh', () => {
  it('rotates the token', async () => {
    const client = await h.client().login(clinic.adminEmail);
    const before = client.cookie;
    const res = await client.post('/auth/refresh');
    expect(res.status).toBe(200);
    client.adopt(res);
    expect(client.cookie).not.toBe(before);
    expect((await client.get('/auth/me')).status).toBe(200);
  });

  it('tolerates two tabs refreshing at the same moment', async () => {
    const client = await h.client().login(clinic.adminEmail);
    const results = await Promise.all([client.post('/auth/refresh'), client.post('/auth/refresh')]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
  });

  it('ends the session when an old token is replayed', async () => {
    const client = await h.client().login(clinic.adminEmail);
    const stolen = client.cookie!;
    client.adopt(await client.post('/auth/refresh'));
    // Move the rotation outside the grace period instead of sleeping.
    await h.owner.query(
      `UPDATE refresh_tokens SET used_at = used_at - interval '1 minute' WHERE used_at IS NOT NULL
       AND session_id = (SELECT id FROM sessions WHERE id = $1)`, [sessionOf(client.accessToken!)]);

    const thief = h.client();
    thief.cookie = stolen;
    expect((await thief.post('/auth/refresh')).status).toBe(401);
    expect((await client.post('/auth/refresh')).status).toBe(401);
    expect((await client.get('/auth/me')).status).toBe(401);
  });

  it('fails without a cookie', async () => {
    expect((await h.client().post('/auth/refresh')).status).toBe(401);
  });
});

it('logout ends the session at once, access token included', async () => {
  const client = await h.client().login(clinic.adminEmail);
  expect((await client.get('/auth/me')).status).toBe(200);
  expect((await client.post('/auth/logout')).status).toBe(204);
  expect((await client.get('/auth/me')).status).toBe(401);
  expect((await client.post('/auth/refresh')).status).toBe(401);
});

describe('passwords', () => {
  it('change signs out other devices but not this one', async () => {
    const { email, client } = await h.staff(clinic, ['RECEPTIONIST']);
    const other = await h.client().login(email);
    const next = 'another long password';
    expect((await client.post('/auth/password/change', { currentPassword: 'nope', newPassword: next })).status).toBe(400);
    expect((await client.post('/auth/password/change', { currentPassword: PASSWORD, newPassword: 'short' })).status).toBe(400);
    expect((await client.post('/auth/password/change', { currentPassword: PASSWORD, newPassword: next })).status).toBe(204);
    expect((await client.get('/auth/me')).status).toBe(200);
    expect((await other.get('/auth/me')).status).toBe(401);
    await h.client().login(email, next);
  });

  it('reset link works once and ends all sessions', async () => {
    const target = await h.clinic();
    const { admins } = (await h.superAdmin.get(`/platform/clinics/${target.id}`)).body;
    const link = await h.superAdmin.post(`/platform/clinics/${target.id}/admins/${admins[0].id}/password-reset`);
    expect(link.status).toBe(201);
    const body = { token: tokenOf(link.body), password: 'a brand new password' };
    expect((await h.client().post('/auth/password/reset', body)).status).toBe(204);
    expect((await h.client().post('/auth/password/reset', body)).status).toBe(400);
    expect((await target.admin.get('/auth/me')).status).toBe(401);
    await h.client().login(target.adminEmail, 'a brand new password');
  });
});

describe('password reset links', () => {
  const issue = async () => {
    const target = await h.clinic();
    const { admins } = (await h.superAdmin.get(`/platform/clinics/${target.id}`)).body;
    const path = `/platform/clinics/${target.id}/admins/${admins[0].id}/password-reset`;
    return { target, path, token: tokenOf((await h.superAdmin.post(path)).body) };
  };
  const use = (token: string) => h.client().post('/auth/password/reset', { token, password: 'a password from a link' });

  it('die when the password is changed another way', async () => {
    const { target, token } = await issue();
    const body = { currentPassword: PASSWORD, newPassword: 'changed by the owner' };
    expect((await target.admin.post('/auth/password/change', body)).status).toBe(204);
    expect((await use(token)).status).toBe(400);
    await h.client().login(target.adminEmail, 'changed by the owner');
  });

  it('are replaced by a newer link and expire', async () => {
    const { path, token } = await issue();
    const newer = tokenOf((await h.superAdmin.post(path)).body);
    expect((await use(token)).status).toBe(400);
    await h.owner.query(`UPDATE action_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = encode(sha256($1::bytea), 'hex')`, [newer]);
    expect((await use(newer)).status).toBe(400);
  });

  it('work for one of two parallel requests', async () => {
    const { token } = await issue();
    const statuses = (await Promise.all([use(token), use(token)])).map((r) => r.status).sort();
    expect(statuses).toEqual([204, 400]);
  });

  it('do not work for a deactivated account', async () => {
    const { target, token } = await issue();
    await h.owner.query('UPDATE users SET is_active = false WHERE email = $1', [target.adminEmail]);
    expect((await use(token)).status).toBe(400);
    expect((await h.client().post('/auth/login', { email: target.adminEmail, password: PASSWORD })).status).toBe(401);
  });

  it('cannot be issued for a Super Admin who also runs a clinic', async () => {
    const invited = await clinic.admin.post('/clinic/staff', { email: h.superAdminEmail, displayName: 'Root', roles: ['CLINIC_ADMIN'] });
    await h.accept(invited.body.invitation, clinic.id);
    const res = await h.superAdmin.post(`/platform/clinics/${clinic.id}/admins/${invited.body.staff.id}/password-reset`);
    expect(res.status).toBe(403);
  });

  it('are not interchangeable with invitations', async () => {
    const { token } = await issue();
    expect((await h.client().post('/auth/invitations/accept', { token, password: PASSWORD })).status).toBe(400);
    const invitation = await clinic.admin.post('/clinic/staff', { email: uniqEmail('mix'), displayName: 'Mix', roles: ['DOCTOR'] });
    expect((await use(tokenOf(invitation.body.invitation))).status).toBe(400);
  });
});

it('records failed sign-ins without making the response wait for it', async () => {
  const { email } = await h.staff(clinic, ['DOCTOR']);
  expect((await h.client().post('/auth/login', { email, password: 'wrong' })).status).toBe(401);
  await expect.poll(async () => (await h.owner.query(
    `SELECT count(*)::int AS n FROM audit_logs a JOIN users u ON u.id = a.actor_id WHERE u.email = $1 AND action = 'auth.login_failed'`, [email],
  )).rows[0].n).toBe(1);
});

describe('invitations', () => {
  const invite = async (email = uniqEmail('new')) => {
    const res = await clinic.admin.post('/clinic/staff', { email, displayName: 'New Person', roles: ['RECEPTIONIST'] });
    return { email, id: res.body.staff.id as string, token: tokenOf(res.body.invitation) };
  };

  it('previews, accepts once, and cannot be reused', async () => {
    const { token, email } = await invite();
    const preview = await h.client().post('/auth/invitations/preview', { token });
    expect(preview.body).toMatchObject({ clinicName: clinic.name, email, needsNewPassword: true });
    expect((await h.client().post('/auth/invitations/accept', { token, password: 'short' })).body.error.code).toBe('WEAK_PASSWORD');
    const both = await Promise.all([1, 2].map(() => h.client().post('/auth/invitations/accept', { token, password: PASSWORD })));
    expect(both.map((r) => r.status).filter((s) => s === 200)).toHaveLength(1);
    expect((await h.client().post('/auth/invitations/accept', { token, password: PASSWORD })).status).toBe(400);
  });

  it('demands the existing password when the account already exists', async () => {
    const other = await h.clinic();
    const { token } = await invite(other.adminEmail);
    const wrong = await h.client().post('/auth/invitations/accept', { token, password: 'attacker chosen password' });
    expect([wrong.status, wrong.body.error.code]).toEqual([400, 'INVALID_CREDENTIALS']);
    await h.client().login(other.adminEmail); // password unchanged
    expect((await h.client().post('/auth/invitations/accept', { token, password: PASSWORD })).status).toBe(200);
  });

  it('gives no access until accepted', async () => {
    const other = await h.clinic();
    await invite(other.adminEmail);
    const res = await other.admin.get('/clinic/profile', { 'X-Clinic-Id': clinic.id });
    expect(res.status).toBe(403);
  });

  it('expires, and does not open a suspended clinic', async () => {
    const { token } = await invite();
    await h.owner.query(`UPDATE action_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = encode(sha256($1::bytea), 'hex')`, [token]);
    expect((await h.client().post('/auth/invitations/accept', { token, password: PASSWORD })).status).toBe(400);

    const other = await h.clinic();
    const pending = await other.admin.post('/clinic/staff', { email: uniqEmail('sus'), displayName: 'Late', roles: ['DOCTOR'] });
    await h.superAdmin.post(`/platform/clinics/${other.id}/suspend`);
    expect((await h.client().post('/auth/invitations/accept', { token: tokenOf(pending.body.invitation), password: PASSWORD })).status).toBe(400);
  });

  it('replaces the old link on renewal, and cancels it on removal', async () => {
    const { token, id } = await invite();
    const renewed = tokenOf((await clinic.admin.post(`/clinic/staff/${id}/invitation`)).body);
    expect((await h.client().post('/auth/invitations/preview', { token })).status).toBe(400);
    expect((await h.client().post('/auth/invitations/preview', { token: renewed })).status).toBe(200);
    await clinic.admin.post(`/clinic/staff/${id}/disable`);
    expect((await h.client().post('/auth/invitations/preview', { token: renewed })).status).toBe(400);
  });
});

const sessionOf = (jwt: string): string => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).sid;

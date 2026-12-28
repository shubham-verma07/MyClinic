import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PasswordService } from '../src/modules/identity/password.service.js';
import { appCode, Harness, PASSWORD, tokenOf, uniqEmail, type Client } from './harness.js';

let h: Harness;
beforeAll(async () => { h = await Harness.start(); });
afterAll(() => h.stop());

const passwordStep = async (email: string) => (await h.client().post('/auth/login', { email, password: PASSWORD })).body.mfaToken as string;
const codeStep = (mfaToken: string, code: string, client: Client = h.client()) => client.post('/auth/mfa/login', { mfaToken, code });

async function newSuperAdmin() {
  const [id, email] = [randomUUID(), uniqEmail('root')];
  await h.owner.query('INSERT INTO users (id, email, full_name, is_super_admin) VALUES ($1, $2, $3, true)', [id, email, 'Second Root']);
  await h.owner.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [id, await new PasswordService().hash(PASSWORD)]);
  return { email, client: await h.client().login(email) };
}

describe('Super Admin', () => {
  it('cannot use platform routes until two-step sign-in is on', async () => {
    const { client } = await newSuperAdmin();
    for (const path of ['/platform/clinics', '/platform/audit-logs']) {
      const res = await client.get(path);
      expect([res.status, res.body.error.code]).toEqual([403, 'MFA_REQUIRED']);
    }
    expect((await client.get('/auth/me')).body.mfa).toEqual({ enabled: false, setupRequired: true });
    await client.enableMfa();
    expect((await client.get('/platform/clinics')).status).toBe(200);
    expect((await client.get('/auth/me')).body.mfa).toEqual({ enabled: true, setupRequired: false });
  });

  it('loses platform access at once after turning it off', async () => {
    const { client } = await newSuperAdmin();
    const { secret } = await client.enableMfa();
    expect((await client.post('/auth/mfa/disable', { password: PASSWORD, code: appCode(secret) })).status).toBe(204);
    expect((await client.get('/platform/clinics')).body.error.code).toBe('MFA_REQUIRED');
  });
});

describe('two-step sign-in', () => {
  it('names the product in the authenticator app', async () => {
    const { admin, adminEmail } = await h.clinic();
    const { body } = await admin.post('/auth/mfa/setup', { password: PASSWORD });
    expect(body.uri).toBe(`otpauth://totp/DocDin:${encodeURIComponent(adminEmail)}?secret=${body.secret}&issuer=DocDin`);
  });

  it('gives no session after the password alone', async () => {
    const clinic = await h.clinic();
    await clinic.admin.enableMfa();
    const res = await h.client().post('/auth/login', { email: clinic.adminEmail, password: PASSWORD });
    expect(Object.keys(res.body)).toEqual(['mfaToken']);
    expect(res.headers['set-cookie']).toBeUndefined();
    const client = h.client();
    client.accessToken = res.body.mfaToken;
    expect((await client.get('/auth/me')).status).toBe(401);
  });

  it('accepts each code once, also when it is sent twice at the same time', async () => {
    const clinic = await h.clinic();
    const { secret } = await clinic.admin.enableMfa();
    const token = await passwordStep(clinic.adminEmail);
    const code = appCode(secret);
    const results = await Promise.all([codeStep(token, code), codeStep(token, code)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    expect((await codeStep(token, code)).status).toBe(400);
  });

  it('accepts a recovery code once', async () => {
    const clinic = await h.clinic();
    const { recoveryCodes } = await clinic.admin.enableMfa();
    expect(new Set(recoveryCodes).size).toBe(10);
    const token = await passwordStep(clinic.adminEmail);
    expect((await codeStep(token, recoveryCodes[0].toLowerCase())).status).toBe(200);
    expect((await codeStep(token, recoveryCodes[0])).status).toBe(400);
  });

  it('stops guessing after ten tries', async () => {
    const clinic = await h.clinic();
    const { recoveryCodes } = await clinic.admin.enableMfa();
    const token = await passwordStep(clinic.adminEmail);
    await codeStep(token, recoveryCodes[0]); // a success starts the count again
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await codeStep(token, 'AAAA-AAAA')).status);
    expect(statuses.filter((s) => s === 400)).toHaveLength(10);
    expect(statuses.at(-1)).toBe(429);
  });

  it('refuses a made-up challenge and an access token in its place', async () => {
    const clinic = await h.clinic();
    const { secret } = await clinic.admin.enableMfa();
    for (const token of ['x.y.z', clinic.admin.accessToken!]) expect((await codeStep(token, appCode(secret))).status).toBe(401);
  });

  it('ends sessions that were opened with the password alone', async () => {
    const clinic = await h.clinic();
    const other = await h.client().login(clinic.adminEmail);
    await clinic.admin.enableMfa();
    expect((await other.get('/auth/me')).status).toBe(401);
    expect((await other.post('/auth/refresh')).status).toBe(401);
    expect((await clinic.admin.get('/auth/me')).status).toBe(200);
  });

  it('cannot be skipped by accepting an invitation', async () => {
    const [first, second] = [await h.clinic(), await h.clinic()];
    const { secret } = await first.admin.enableMfa();
    const { body } = await second.admin.post('/clinic/staff', { email: first.adminEmail, displayName: 'Guest', roles: ['DOCTOR'] });
    const res = await h.client().post('/auth/invitations/accept', { token: tokenOf(body.invitation), password: PASSWORD });
    expect(Object.keys(res.body)).toEqual(['mfaToken']);
    const signedIn = h.client();
    signedIn.adopt(await codeStep(res.body.mfaToken, appCode(secret), signedIn));
    expect((await signedIn.get('/auth/me')).body.clinics).toHaveLength(2);
  });

  it('needs the password to start and both factors to turn off', async () => {
    const { admin } = await h.clinic();
    expect((await admin.post('/auth/mfa/setup', { password: 'wrong' })).status).toBe(400);
    const { secret } = await admin.enableMfa();
    expect((await admin.post('/auth/mfa/setup', { password: PASSWORD })).status).toBe(409);
    expect((await admin.post('/auth/mfa/disable', { password: 'wrong', code: appCode(secret) })).status).toBe(400);
    expect((await admin.post('/auth/mfa/disable', { password: PASSWORD, code: '000000' })).status).toBe(400);
  });

  it('stores the secret and recovery codes unreadable', async () => {
    const clinic = await h.clinic();
    const { secret, recoveryCodes } = await clinic.admin.enableMfa();
    const { rows } = await h.owner.query(
      `SELECT encode(m.secret_wrapped, 'escape') AS s, r.code_hash FROM users u JOIN user_mfa m ON m.user_id = u.id
       JOIN mfa_recovery_codes r ON r.user_id = u.id WHERE u.email = $1`, [clinic.adminEmail]);
    expect(rows).toHaveLength(10);
    expect(JSON.stringify(rows)).not.toContain(secret);
    expect(JSON.stringify(rows)).not.toContain(recoveryCodes[0]);
  });
});

describe('sessions', () => {
  it('are listed for their owner and can be ended one by one or together', async () => {
    const clinic = await h.clinic();
    const [phone, laptop] = [await h.client().login(clinic.adminEmail), await h.client().login(clinic.adminEmail)];
    const { body: list } = await clinic.admin.get('/auth/sessions');
    expect(list).toHaveLength(3);
    expect(list.filter((s: { isCurrent: boolean }) => s.isCurrent)).toHaveLength(1);
    expect(JSON.stringify(list)).not.toMatch(/token/i);

    const phoneId = (await phone.get('/auth/sessions')).body.find((s: { isCurrent: boolean }) => s.isCurrent).id;
    expect((await clinic.admin.call('delete', `/auth/sessions/${phoneId}`)).status).toBe(204);
    expect((await phone.get('/auth/me')).status).toBe(401);
    expect((await laptop.get('/auth/me')).status).toBe(200);
    expect((await clinic.admin.post('/auth/sessions/revoke-others')).status).toBe(204);
    expect((await laptop.post('/auth/refresh')).status).toBe(401);
    expect((await clinic.admin.get('/auth/me')).status).toBe(200);
  });

  it('of another person cannot be ended', async () => {
    const [a, b] = [await h.clinic(), await h.clinic()];
    const id = (await a.admin.get('/auth/sessions')).body[0].id;
    expect((await b.admin.call('delete', `/auth/sessions/${id}`)).status).toBe(404);
    expect((await a.admin.get('/auth/me')).status).toBe(200);
  });
});

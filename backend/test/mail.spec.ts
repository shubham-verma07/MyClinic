import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => {
  // Read once at import, therefore set before the application is loaded.
  Object.assign(process.env, {
    MAIL_PROVIDER: 'smtp', MAIL_FROM: 'no-reply@clinic.example', SMTP_HOST: '127.0.0.1', SMTP_PORT: '51025', SMTP_SECURITY: 'none',
    LOG_LEVEL: 'trace',
  });
  const lines: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: never[]) => {
    lines.push(chunk.toString());
    return write(chunk, ...rest);
  }) as typeof process.stdout.write;
  return lines;
});

const { Harness, PASSWORD, appCode, uniq, uniqEmail } = await import('./harness.js');
const { Logger } = await import('nestjs-pino');
const { MAIL_TRANSPORT } = await import('../src/modules/mail/mail.transport.js');

const API = 'http://127.0.0.1:58025/api/v1';
let h: Awaited<ReturnType<typeof Harness.start>>;

async function inbox(to: string, count = 1): Promise<{ Subject: string; Text: string; From: { Name: string; Address: string } }[]> {
  for (let i = 0; i < 50; i++) {
    const { messages } = await (await fetch(`${API}/search?query=${encodeURIComponent(`to:"${to}"`)}`)).json();
    if (messages.length >= count) {
      return Promise.all(messages.map(async (m: { ID: string }) => (await fetch(`${API}/message/${m.ID}`)).json()));
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no ${count} messages for ${to}`);
}
const tokenIn = (text: string) => /#token=([\w-]{43})/.exec(text)![1];
const stop = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A clinic whose admin joined through the e-mailed link. */
async function clinic() {
  const [slug, email] = [uniq('mail'), uniqEmail('admin')];
  const { body } = await h.superAdmin.post('/platform/clinics', { name: `Clinic ${slug}`, slug, admin: { displayName: 'Mail Admin', email } });
  const [message] = await inbox(email);
  const admin = h.client(body.clinic.id);
  admin.adopt(await admin.post('/auth/invitations/accept', { token: tokenIn(message.Text), password: PASSWORD }));
  return { id: body.clinic.id as string, email, admin, message, response: body };
}

beforeAll(async () => {
  h = await Harness.start();
  h.app.useLogger(h.app.get(Logger));
});
afterAll(() => h.stop());
beforeEach(() => { log.length = 0; });

describe('invitations', () => {
  it('go to the invited person only, never into the response', async () => {
    const c = await clinic();
    expect(c.response.invitation).toEqual({ expiresAt: expect.any(String), emailedTo: c.email });
    expect(c.message.Subject).toMatch(/^Invitation to join Clinic .* on DocDin$/);
    expect(c.message.From).toEqual({ Name: 'DocDin', Address: 'no-reply@clinic.example' });
    expect(c.message.Text).toContain('Doctor ka poora din, ek jagah.');
    expect((await c.admin.get('/auth/me')).body.user.emailVerified).toBe(true); // the link proved the address

    const doctor = uniqEmail('doctor');
    const { body } = await c.admin.post('/clinic/staff', { email: doctor, displayName: 'Doc', roles: ['DOCTOR'] });
    expect(body.invitation.url).toBeUndefined();
    const renewed = await c.admin.post(`/clinic/staff/${body.staff.id}/invitation`);
    expect(renewed.body).toEqual({ expiresAt: expect.any(String), emailedTo: doctor });
    await inbox(doctor, 2);
  });
});

it('caps the invitations one clinic can send per hour', async () => {
  const c = await clinic();
  const { body } = await c.admin.post('/clinic/staff', { email: uniqEmail('again'), displayName: 'Again', roles: ['DOCTOR'] });
  const statuses = [];
  for (let i = 0; i < 60; i++) statuses.push((await c.admin.post(`/clinic/staff/${body.staff.id}/invitation`)).status);
  expect(statuses.slice(0, 59).every((s) => s === 201)).toBe(true);
  expect(statuses[59]).toBe(429);
});

describe('forgotten password', () => {
  it('can be reset by the owner of the address', async () => {
    const c = await clinic();
    expect((await h.client().post('/auth/password/forgot', { email: c.email })).status).toBe(202);
    const reset = (await inbox(c.email, 2)).find((m) => m.Subject === 'Reset your DocDin password')!;
    expect((await h.client().post('/auth/password/reset', { token: tokenIn(reset.Text), password: 'an entirely new one' })).status).toBe(204);
    await h.client().login(c.email, 'an entirely new one');
    expect((await inbox(c.email, 3)).some((m) => m.Subject.startsWith('Security notice') && m.Text.includes('password was changed'))).toBe(true);
  });

  it('answers the same for unknown accounts and Super Admins, and sends them nothing', async () => {
    const known = (await clinic()).email;
    const unknown = uniqEmail('nobody');
    const answers = [];
    for (const email of [known, unknown, h.superAdminEmail]) {
      const res = await h.client().post('/auth/password/forgot', { email });
      answers.push([res.status, res.text]);
    }
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    await inbox(known, 2);
    await stop(300);
    await expect(Promise.race([inbox(unknown), stop(500).then(() => 'nothing')])).resolves.toBe('nothing');
    const { rows } = await h.owner.query(`SELECT 1 FROM action_tokens t JOIN users u ON u.id = t.user_id WHERE u.email = $1`, [h.superAdminEmail]);
    expect(rows).toEqual([]);
  });

  it('limits requests per address', async () => {
    const email = uniqEmail('flood');
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await h.client().post('/auth/password/forgot', { email })).status);
    expect(statuses).toEqual([202, 202, 202, 429]);
  });
});

it('verifies an address with a link that works once', async () => {
  const c = await clinic();
  await h.owner.query('UPDATE users SET email_verified_at = NULL WHERE email = $1', [c.email]);
  const user = await h.client().login(c.email);
  expect((await user.get('/auth/me')).body.user.emailVerified).toBe(false);
  expect((await user.post('/auth/email/verification')).status).toBe(202);
  const token = tokenIn((await inbox(c.email, 2)).find((m) => m.Subject.startsWith('Confirm'))!.Text);
  expect((await h.client().post('/auth/password/reset', { token, password: 'not a reset link' })).status).toBe(400);
  expect((await h.client().post('/auth/email/verify', { token })).status).toBe(204);
  expect((await h.client().post('/auth/email/verify', { token })).status).toBe(400);
  expect((await user.get('/auth/me')).body.user.emailVerified).toBe(true);
});

it('reports security events', async () => {
  const c = await clinic();
  const { secret } = await c.admin.enableMfa();
  await c.admin.post('/auth/mfa/disable', { password: PASSWORD, code: appCode(secret) });
  const texts = (await inbox(c.email, 3)).map((m) => m.Text).join();
  expect(texts).toContain('turned on');
  expect(texts).toContain('turned off');
});

describe('when the mail server fails', () => {
  it('keeps the invitation, says so, and logs neither link nor address', async () => {
    const c = await clinic();
    const transport = h.app.get(MAIL_TRANSPORT);
    const secretText: string[] = [];
    const send = vi.spyOn(transport, 'send').mockImplementation(async (m) => {
      secretText.push((m as { text: string }).text);
      throw Object.assign(new Error(`550 rejected ${(m as { to: string }).to} ${(m as { text: string }).text}`), { code: 'EENVELOPE', responseCode: 550 });
    });
    const email = uniqEmail('bounce');
    const res = await c.admin.post('/clinic/staff', { email, displayName: 'Bounce', roles: ['DOCTOR'] });
    send.mockRestore();
    expect(res.status).toBe(201);
    expect(res.body.invitation).toEqual({ expiresAt: expect.any(String), emailedTo: null });
    const written = log.join('');
    expect(written).toContain('EENVELOPE');
    expect(written).not.toContain(email);
    expect(written).not.toContain(tokenIn(secretText[0]));
  });
});

it('never writes link tokens or passwords to the log, even at trace level', async () => {
  const c = await clinic();
  await h.client().post('/auth/password/forgot', { email: c.email });
  const texts = (await inbox(c.email, 2)).map((m) => m.Text);
  const written = log.join('');
  expect(written).toContain('/api/v1/auth/invitations/accept');
  for (const secret of [...texts.map(tokenIn), PASSWORD, c.email, c.admin.accessToken!]) expect(written).not.toContain(secret);
});

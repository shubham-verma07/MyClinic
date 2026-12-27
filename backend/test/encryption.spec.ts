import { randomUUID } from 'node:crypto';
import { CreateKeyCommand, KMSClient } from '@aws-sdk/client-kms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CryptoService } from '../src/crypto/crypto.service.js';
import { IntegrationSecretsService } from '../src/crypto/integration-secrets.service.js';
import { AwsKeyManager, KEY_MANAGER, LocalKeyManager, type KeyManager } from '../src/crypto/key-manager.js';
import { TenantCipher } from '../src/crypto/tenant-cipher.js';
import { DbService } from '../src/database/db.service.js';
import { rewrapMfaSecrets } from '../src/modules/auth/mfa.service.js';
import { appCode, Harness, type ClinicFixture } from './harness.js';

let h: Harness;
let a: ClinicFixture;
let db: DbService;
let crypto: CryptoService;
const scopeOf = (c: ClinicFixture) => ({ tenantId: c.id, userId: '' });

beforeAll(async () => {
  h = await Harness.start();
  a = await h.clinic();
  db = h.app.get(DbService);
  crypto = h.app.get(CryptoService);
});
afterAll(() => h.stop());

describe('integration secrets', () => {
  it('are unreadable in the database and readable for their own clinic only', async () => {
    const b = await h.clinic();
    const secrets = h.app.get(IntegrationSecretsService);
    await secrets.put(scopeOf(a), 'whatsapp', 'app_secret', 'first value');
    await secrets.put(scopeOf(a), 'whatsapp', 'app_secret', 'EAAG-meta-secret');
    const { rows } = await h.owner.query('SELECT id, value_encrypted FROM integration_secrets WHERE tenant_id = $1', [a.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].value_encrypted.toString('latin1')).not.toContain('EAAG');
    expect(await secrets.get(scopeOf(a), 'whatsapp', 'app_secret')).toBe('EAAG-meta-secret');
    expect(await secrets.get(scopeOf(b), 'whatsapp', 'app_secret')).toBeNull();
    const cipherB = await crypto.forTenant(scopeOf(b));
    expect(() => cipherB.decrypt('integration_secrets.value_encrypted', rows[0].id, rows[0].value_encrypted)).toThrow();
    await secrets.remove(scopeOf(a), 'whatsapp', 'app_secret');
    expect(await secrets.get(scopeOf(a), 'whatsapp', 'app_secret')).toBeNull();
  });
});

describe('data keys', () => {
  it('are created once when many requests need them at the same time', async () => {
    const c = await h.clinic();
    const services = Array.from({ length: 6 }, () => new CryptoService(db, h.app.get<KeyManager>(KEY_MANAGER)));
    const ciphers = await Promise.all(services.map((s) => s.forTenant(scopeOf(c))));
    const value = ciphers[0].encrypt('patients.phone_encrypted', 'r', 'same key');
    for (const cipher of ciphers) expect(cipher.decrypt('patients.phone_encrypted', 'r', value)).toBe('same key');
    const { rows } = await h.owner.query('SELECT purpose FROM tenant_data_keys WHERE tenant_id = $1', [c.id]);
    expect(rows).toHaveLength(2);
  });

  it('can be rotated: every column is rewritten, including WhatsApp and Google tokens', async () => {
    const c = await h.clinic();
    const doctor = await h.staff(c, ['DOCTOR']);
    const { body: patient } = await c.admin.post('/clinic/patients', { fullName: 'Rotation Patient', phone: '9876543210' });
    const before = await crypto.forTenant(scopeOf(c));
    const [wa, google] = [randomUUID(), randomUUID()];
    await db.tenant(scopeOf(c), async (tx) => {
      const profile = await tx.doctorProfile.findFirstOrThrow({ where: { membershipId: doctor.id } });
      await tx.whatsappAccount.create({ data: {
        id: wa, tenantId: c.id, wabaId: 'w', phoneNumberId: wa, displayPhone: '1',
        accessTokenEncrypted: before.encrypt('whatsapp_accounts.access_token_encrypted', wa, 'wa-token'),
      } });
      await tx.googleCalendarAccount.create({ data: {
        id: google, tenantId: c.id, doctorProfileId: profile.id, googleEmail: 'g', calendarId: 'c',
        refreshTokenEncrypted: before.encrypt('google_calendar_accounts.refresh_token_encrypted', google, 'google-token'),
      } });
    });

    expect(await crypto.rotateDataKey(scopeOf(c))).toBe(2);
    expect((await c.admin.get(`/clinic/patients/${patient.id}`)).body.phone).toBe('+919876543210'); // old version still readable
    expect(await crypto.reencrypt(scopeOf(c))).toBe(3);
    expect(await crypto.reencrypt(scopeOf(c))).toBe(0);

    const { rows: [row] } = await h.owner.query(
      `SELECT p.phone_encrypted, w.access_token_encrypted, g.refresh_token_encrypted
       FROM patients p JOIN whatsapp_accounts w USING (tenant_id) JOIN google_calendar_accounts g USING (tenant_id) WHERE tenant_id = $1`, [c.id]);
    expect(Object.values(row).map((v) => TenantCipher.versionOf(v as Buffer))).toEqual([2, 2, 2]);
    const after = await crypto.forTenant(scopeOf(c));
    expect(after.decrypt('whatsapp_accounts.access_token_encrypted', wa, row.access_token_encrypted)).toBe('wa-token');
    expect(after.decrypt('google_calendar_accounts.refresh_token_encrypted', google, row.refresh_token_encrypted)).toBe('google-token');
    expect((await c.admin.get('/clinic/patients?phone=9876543210')).body.total).toBe(1);
  });
});

describe('AWS KMS protocol (emulator)', () => {
  const endpoint = process.env.TEST_KMS_URL ?? 'http://127.0.0.1:58080';
  const region = 'ap-south-1';
  let keyId: string;

  beforeAll(async () => {
    process.env.AWS_ACCESS_KEY_ID ??= 'test';
    process.env.AWS_SECRET_ACCESS_KEY ??= 'test';
    const admin = new KMSClient({ region, endpoint });
    keyId = (await admin.send(new CreateKeyCommand({}))).KeyMetadata!.KeyId!;
  });

  it('wraps and unwraps, and binds the context', async () => {
    const kms = new AwsKeyManager(keyId, region, endpoint);
    const key = await kms.wrap(Buffer.from('0123456789abcdef0123456789abcdef'), { tenant: 'a' });
    expect(key.kekId).toContain(keyId);
    expect((await kms.unwrap(key, { tenant: 'a' })).toString()).toBe('0123456789abcdef0123456789abcdef');
    await expect(kms.unwrap(key, { tenant: 'b' })).rejects.toThrow();
  });

  it('takes over from another master key without touching the data', async () => {
    const c = await h.clinic();
    const user = await h.client().login(c.adminEmail);
    const { secret } = await user.enableMfa();
    const { body: patient } = await user.call('post', '/clinic/patients', { fullName: 'Kept Patient', phone: '9876500000' }, { 'X-Clinic-Id': c.id });

    // Reads the old local key, wraps with KMS: what `keys:rotate master` does after a change of KMS_PROVIDER.
    const kms = new AwsKeyManager(keyId, region, endpoint);
    const local = new LocalKeyManager(process.env.ENCRYPTION_LOCAL_KEYS!);
    const moving: KeyManager = {
      wrap: (p, ctx) => kms.wrap(p, ctx),
      unwrap: (k, ctx) => (k.kekId.startsWith('local:') ? local : kms).unwrap(k, ctx),
    };
    expect(await new CryptoService(db, moving).rewrap(scopeOf(c))).toBe(2);
    const { rows } = await h.owner.query('SELECT DISTINCT kek_id FROM tenant_data_keys WHERE tenant_id = $1', [c.id]);
    expect(rows[0].kek_id).toContain(keyId);

    const cipher = await new CryptoService(db, kms).forTenant(scopeOf(c));
    const { rows: [row] } = await h.owner.query('SELECT phone_encrypted FROM patients WHERE id = $1', [patient.id]);
    expect(cipher.decrypt('patients.phone_encrypted', patient.id, row.phone_encrypted)).toBe('+919876500000');
    expect(secret).toHaveLength(32);
  });
});

it('keeps two-step sign-in working after its secrets were wrapped again', async () => {
  const c = await h.clinic();
  const { secret } = await c.admin.enableMfa();
  expect(await rewrapMfaSecrets(db, h.app.get<KeyManager>(KEY_MANAGER))).toBeGreaterThan(0);
  const { body } = await h.client().post('/auth/login', { email: c.adminEmail, password: 'correct horse battery' });
  expect((await h.client().post('/auth/mfa/login', { mfaToken: body.mfaToken, code: appCode(secret) })).status).toBe(200);
});

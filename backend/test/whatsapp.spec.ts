import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashVerifyToken } from '../src/modules/whatsapp/whatsapp.security.js';
import { Harness, type ClinicFixture } from './harness.js';

let h: Harness;
let clinic: ClinicFixture;
let other: ClinicFixture;

beforeAll(async () => {
  h = await Harness.start();
  clinic = await h.clinic();
  other = await h.clinic();
});
afterAll(() => h.stop());

describe('WhatsApp Business Cloud API integration', () => {
  const appSecret = 'meta-test-app-secret-1234';
  const verifyToken = `custom-verify-token-${randomUUID().slice(0, 8)}`;
  const phoneNumberId = `wa-num-${randomUUID().slice(0, 8)}`;

  it('configures encrypted credentials, never returns secrets, and isolates clinics', async () => {
    const res = await clinic.admin.put('/integrations/whatsapp/config', {
      wabaId: 'waba-123456',
      phoneNumberId,
      displayPhone: '9876543210',
      accessToken: 'EAAG-secret-token-value-1234567890',
      appSecret,
      verifyToken,
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('CONNECTED');
    expect(JSON.stringify(res.body)).not.toContain('EAAG-secret');
    expect(JSON.stringify(res.body)).not.toContain(appSecret);

    const status = await clinic.admin.get('/integrations/whatsapp/status');
    expect(status.status).toBe(200);
    expect(status.body.configured).toBe(true);
    expect(status.body.account.hasAccessToken).toBe(true);
    expect(status.body.account.hasAppSecret).toBe(true);
    expect(JSON.stringify(status.body)).not.toContain('EAAG-secret');
    expect(JSON.stringify(status.body)).not.toContain(appSecret);

    // Encrypted bytes must not contain plaintext secrets.
    const { rows: [raw] } = await h.owner.query(
      'SELECT access_token_encrypted, app_secret_encrypted, verify_token_hash FROM whatsapp_accounts WHERE tenant_id = $1',
      [clinic.id],
    );
    expect(Buffer.from(raw.access_token_encrypted).toString('latin1')).not.toContain('EAAG-secret');
    expect(Buffer.from(raw.app_secret_encrypted).toString('latin1')).not.toContain(appSecret);
    expect(raw.verify_token_hash).toBe(hashVerifyToken(verifyToken));

    // Another clinic cannot see or reuse the same phoneNumberId.
    const otherStatus = await other.admin.get('/integrations/whatsapp/status');
    expect(otherStatus.body.account).toBeNull();
    const conflict = await other.admin.put('/integrations/whatsapp/config', {
      wabaId: 'waba-other',
      phoneNumberId,
      displayPhone: '9876500000',
    });
    expect(conflict.status).toBe(409);
  });

  it('verifies Meta webhook challenge using hashed verify token', async () => {
    const bad = await h.client().get('/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc');
    expect(bad.status).toBe(401);

    const ok = await h.client().get(`/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=hello-meta`);
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('hello-meta');
  });

  it('rejects unsigned webhooks and records STOP withdrawal on valid signature', async () => {
    const { body: patient } = await clinic.admin.post('/clinic/patients', {
      fullName: 'Opt Out Patient',
      phone: '9876511111',
    });
    const notice = await clinic.admin.post('/clinic/privacy/notices', {
      language: 'en',
      body: 'We collect your contact details to manage clinic appointments and send reminders as requested by you.',
    });
    expect(notice.status).toBe(201);
    const grant = await clinic.admin.post(`/clinic/patients/${patient.id}/consents`, {
      purpose: 'APPOINTMENT_MESSAGES',
      action: 'GRANTED',
      method: 'IN_PERSON',
      givenBy: 'PATIENT',
      noticeId: notice.body.id,
    });
    expect(grant.status).toBe(201);

    const payload = {
      object: 'whatsapp_business_account',
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: phoneNumberId },
            messages: [{
              id: `wamid.${randomUUID()}`,
              from: '919876511111',
              type: 'text',
              text: { body: 'STOP' },
            }],
          },
        }],
      }],
    };
    const rawBody = JSON.stringify(payload);

    // Invalid signature rejected before any DB writes.
    const invalid = await h.client().call('post', '/webhooks/whatsapp', payload, {
      'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64),
    });
    expect(invalid.status).toBe(401);

    const validSig = 'sha256=' + createHmac('sha256', appSecret).update(rawBody).digest('hex');
    const accepted = await h.client().call('post', '/webhooks/whatsapp', payload, {
      'X-Hub-Signature-256': validSig,
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body.processedMessages).toBe(1);

    // Consent for APPOINTMENT_MESSAGES is now WITHDRAWN.
    const after = await clinic.admin.get(`/clinic/patients/${patient.id}`);
    const msgConsent = after.body.consents.find((c: { purpose: string }) => c.purpose === 'APPOINTMENT_MESSAGES');
    expect(msgConsent.action).toBe('WITHDRAWN');

    // Message log records masked phone last 4 only.
    const logs = await clinic.admin.get('/integrations/whatsapp/messages');
    expect(logs.status).toBe(200);
    expect(logs.body.items[0].phoneLast4).toBe('1111');
    expect(JSON.stringify(logs.body)).not.toContain('9876511111');
  });
});

import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.js';
import { buildGoogleCallbackUrl, buildGoogleWebhookUrl, buildOpenWaWebhookUrl, buildWhatsappWebhookUrl, DEFAULT_OPENWA_WEBHOOK_PATH, DEFAULT_WHATSAPP_WEBHOOK_PATH } from './urls.js';

const valid = {
  APP_DATABASE_URL: 'postgresql://u:p@db/x', REDIS_URL: 'redis://redis:6379',
  JWT_ACCESS_SECRET: 'x'.repeat(40), APP_PUBLIC_URL: 'http://localhost:8080',
  KMS_PROVIDER: 'local', ENCRYPTION_LOCAL_KEYS: `k1:${'0'.repeat(64)}`,
};

describe('validateEnv', () => {
  it('applies safe defaults', () => {
    expect(validateEnv(valid)).toMatchObject({ COOKIE_SECURE: 'true', SWAGGER_ENABLED: 'false', ACCESS_TOKEN_TTL_SECONDS: 900 });
  });
  it('converts numbers', () => expect(validateEnv({ ...valid, PORT: '4000' }).PORT).toBe(4000));
  it('names the bad variable without printing its value', () => {
    const attempt = () => validateEnv({ ...valid, JWT_ACCESS_SECRET: 'tooshort' });
    expect(attempt).toThrow(/JWT_ACCESS_SECRET/);
    expect(attempt).not.toThrow(/tooshort/);
  });
  it('refuses a local master key in production unless it is accepted explicitly', () => {
    expect(() => validateEnv({ ...valid, NODE_ENV: 'production' })).toThrow(/KMS_PROVIDER/);
    expect(validateEnv({ ...valid, NODE_ENV: 'production', ALLOW_LOCAL_KMS: 'true' }).KMS_PROVIDER).toBe('local');
  });
  it('needs a key service and its settings', () => {
    expect(() => validateEnv({ ...valid, KMS_PROVIDER: undefined })).toThrow(/KMS_PROVIDER/);
    expect(() => validateEnv({ ...valid, KMS_PROVIDER: 'aws' })).toThrow(/KMS_KEY_ID/);
    expect(() => validateEnv({ ...valid, ENCRYPTION_LOCAL_KEYS: 'k1:short' })).toThrow(/ENCRYPTION_LOCAL_KEYS/);
  });
  it('accepts the empty strings Compose passes for unset options', () => {
    expect(validateEnv({ ...valid, KMS_ENDPOINT: '', KMS_KEY_ID: '', SMTP_HOST: '', SMTP_PROXY: '', MAIL_FROM: '' }).MAIL_PROVIDER).toBe('none');
  });
  it('needs a server and a sender for e-mail', () => {
    expect(() => validateEnv({ ...valid, MAIL_PROVIDER: 'smtp', SMTP_HOST: '' })).toThrow(/SMTP_HOST/);
  });
  it('refuses to start without a database', () => {
    expect(() => validateEnv({ ...valid, APP_DATABASE_URL: undefined })).toThrow(/APP_DATABASE_URL/);
  });
  it('allows loopback http GOOGLE_REDIRECT_URI in production but rejects non-loopback http', () => {
    const base = {
      ...valid,
      NODE_ENV: 'production',
      ALLOW_LOCAL_KMS: 'true',
      GOOGLE_INTEGRATION_ENABLED: 'true',
      GOOGLE_CLIENT_ID: 'cid',
      GOOGLE_CLIENT_SECRET: 'csec',
    };
    expect(validateEnv({ ...base, GOOGLE_REDIRECT_URI: 'http://localhost:8080/api/v1/integrations/google/callback' }).GOOGLE_REDIRECT_URI)
      .toBe('http://localhost:8080/api/v1/integrations/google/callback');
    expect(validateEnv({ ...base, GOOGLE_REDIRECT_URI: 'http://127.0.0.1:8080/api/v1/integrations/google/callback' }).GOOGLE_REDIRECT_URI)
      .toBe('http://127.0.0.1:8080/api/v1/integrations/google/callback');
    expect(() => validateEnv({ ...base, GOOGLE_REDIRECT_URI: 'http://clinic.example.com/api/v1/integrations/google/callback' }))
      .toThrow(/GOOGLE_REDIRECT_URI/);
  });
  it('validates WHATSAPP_PROVIDER=meta settings without leaking secret values', () => {
    const wa = {
      ...valid,
      WHATSAPP_PROVIDER: 'meta',
      WHATSAPP_ACCESS_TOKEN: 'secret-token-value',
      WHATSAPP_PHONE_NUMBER_ID: '1513380868527319',
      WHATSAPP_BUSINESS_ACCOUNT_ID: '1510612777693415',
      WHATSAPP_API_VERSION: 'v25.0',
      WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'verify-secret',
      WHATSAPP_APP_SECRET: 'app-secret',
    };
    expect(validateEnv(wa)).toMatchObject({ WHATSAPP_PROVIDER: 'meta', WHATSAPP_API_VERSION: 'v25.0' });
    const bad = () => validateEnv({ ...wa, WHATSAPP_ACCESS_TOKEN: '' });
    expect(bad).toThrow(/WHATSAPP_ACCESS_TOKEN/);
    expect(() => validateEnv({ ...wa, WHATSAPP_API_VERSION: 'bad' })).toThrow(/WHATSAPP_API_VERSION/);
    expect(() => validateEnv({ ...wa, WHATSAPP_APP_SECRET: '' })).toThrow(/WHATSAPP_APP_SECRET/);
  });

  it('validates WHATSAPP_PROVIDER=openwa without requiring Meta credentials', () => {
    const openwa = {
      ...valid,
      WHATSAPP_PROVIDER: 'openwa',
      OPENWA_BASE_URL: 'http://openwa-gateway:2785',
      OPENWA_API_KEY: 'openwa-secret-key-1234567890',
      OPENWA_WEBHOOK_BASE_URL: 'http://backend:3000',
      OPENWA_WEBHOOK_SECRET: 'webhook-hmac-secret-1234567890',
    };
    const parsed = validateEnv(openwa);
    expect(parsed.WHATSAPP_PROVIDER).toBe('openwa');
    expect(parsed.OPENWA_WEBHOOK_PATH).toBe(DEFAULT_OPENWA_WEBHOOK_PATH);
    expect(parsed.WHATSAPP_ACCESS_TOKEN).toBeUndefined();
    expect(buildOpenWaWebhookUrl({
      appPublicUrl: 'http://localhost:8080',
      openwaWebhookBaseUrl: 'http://backend:3000/',
      openwaWebhookPath: '/api/v1/webhooks/openwa',
    })).toBe('http://backend:3000/api/v1/webhooks/openwa');
    expect(() => validateEnv({ ...openwa, OPENWA_API_KEY: 'short' })).toThrow(/OPENWA_API_KEY/);
    expect(() => validateEnv({ ...openwa, OPENWA_WEBHOOK_SECRET: '' })).toThrow(/OPENWA_WEBHOOK_SECRET/);
    expect(() => validateEnv({ ...openwa, OPENWA_API_KEY: 'super-secret-value-not-leaked' })).not.toThrow();
    try {
      validateEnv({ ...openwa, OPENWA_WEBHOOK_SECRET: 'short-leak' });
    } catch (err) {
      expect((err as Error).message).not.toContain('short-leak');
    }
  });

  it('derives domain-independent URLs cleanly across localhost, ngrok, and production', () => {
    const environments = [
      {
        name: 'localhost',
        nodeEnv: 'development',
        base: 'http://localhost:8080',
        expectedWa: 'http://localhost:8080/api/v1/webhooks/whatsapp',
        expectedGoogleCb: 'http://localhost:8080/api/v1/integrations/google/callback',
      },
      {
        name: 'ngrok',
        nodeEnv: 'production',
        base: 'https://example-tunnel.ngrok-free.dev/',
        expectedWa: 'https://example-tunnel.ngrok-free.dev/api/v1/webhooks/whatsapp',
        expectedGoogleCb: 'https://example-tunnel.ngrok-free.dev/api/v1/integrations/google/callback',
      },
      {
        name: 'production',
        nodeEnv: 'production',
        base: 'https://docdin.example.com///',
        expectedWa: 'https://docdin.example.com/api/v1/webhooks/whatsapp',
        expectedGoogleCb: 'https://docdin.example.com/api/v1/integrations/google/callback',
      },
    ];

    for (const e of environments) {
      const parsed = validateEnv({
        ...valid,
        NODE_ENV: e.nodeEnv,
        ALLOW_LOCAL_KMS: 'true',
        APP_PUBLIC_URL: e.base,
        WHATSAPP_WEBHOOK_BASE_URL: e.base,
        WHATSAPP_WEBHOOK_PATH: DEFAULT_WHATSAPP_WEBHOOK_PATH,
        GOOGLE_WEBHOOK_BASE_URL: e.nodeEnv === 'production' ? e.base : undefined,
      });
      expect(buildWhatsappWebhookUrl({
        appPublicUrl: parsed.APP_PUBLIC_URL,
        whatsappWebhookBaseUrl: parsed.WHATSAPP_WEBHOOK_BASE_URL,
        whatsappWebhookPath: parsed.WHATSAPP_WEBHOOK_PATH,
      }), e.name).toBe(e.expectedWa);
      expect(buildGoogleCallbackUrl({ appPublicUrl: parsed.APP_PUBLIC_URL }), e.name).toBe(e.expectedGoogleCb);
      if (parsed.GOOGLE_WEBHOOK_BASE_URL) {
        expect(buildGoogleWebhookUrl(parsed.GOOGLE_WEBHOOK_BASE_URL)).toBe(
          `${e.base.replace(/\/+$/, '')}/api/v1/webhooks/google-calendar`,
        );
      }
    }

    expect(() => validateEnv({
      ...valid,
      NODE_ENV: 'production',
      ALLOW_LOCAL_KMS: 'true',
      WHATSAPP_WEBHOOK_BASE_URL: 'http://docdin.example.com',
    })).toThrow(/WHATSAPP_WEBHOOK_BASE_URL/);
    expect(() => validateEnv({
      ...valid,
      WHATSAPP_WEBHOOK_PATH: 'api/v1/webhooks/whatsapp',
    })).toThrow(/WHATSAPP_WEBHOOK_PATH/);
  });
});

import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.js';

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
});

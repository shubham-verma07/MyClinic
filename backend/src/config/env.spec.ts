import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.js';

const valid = {
  APP_DATABASE_URL: 'postgresql://u:p@db/x', REDIS_URL: 'redis://redis:6379',
  JWT_ACCESS_SECRET: 'x'.repeat(40), APP_PUBLIC_URL: 'http://localhost:8080',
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
  it('refuses to start without a database', () => {
    expect(() => validateEnv({ ...valid, APP_DATABASE_URL: undefined })).toThrow(/APP_DATABASE_URL/);
  });
});

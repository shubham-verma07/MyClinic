const pgHost = process.env.TEST_PG_HOST ?? '127.0.0.1:55432';

export const testEnv = {
  NODE_ENV: 'test',
  MIGRATION_DATABASE_URL: `postgresql://clinic_owner:test-owner@${pgHost}/clinic_test`,
  APP_DATABASE_URL: `postgresql://clinic_app:test-app@${pgHost}/clinic_test`,
  APP_DB_PASSWORD: 'test-app',
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379',
  JWT_ACCESS_SECRET: 'integration-test-secret-integration-test-secret',
  APP_PUBLIC_URL: 'http://localhost:8080',
  COOKIE_SECURE: 'false',
  LOG_LEVEL: 'silent',
  KMS_PROVIDER: 'local',
  ENCRYPTION_LOCAL_KEYS: `test:${'ab'.repeat(32)}`,
};

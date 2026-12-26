import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { testEnv } from './env.js';

/** Applies the real migrations, then enables the restricted runtime role. */
export default async function setup(): Promise<void> {
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { env: { ...process.env, ...testEnv }, stdio: 'pipe' });
  const client = new pg.Client({ connectionString: testEnv.MIGRATION_DATABASE_URL });
  await client.connect();
  await client.query(`ALTER ROLE clinic_app WITH LOGIN PASSWORD 'test-app'`);
  await client.end();
}

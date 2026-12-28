import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { BRAND } from '../common/brand.js';
import { PasswordService } from '../modules/identity/password.service.js';

/**
 * Creates the first Super Admin. Uses the migration role: the API's own role is not
 * allowed to create one. An existing account is left alone, password included.
 */
const { MIGRATION_DATABASE_URL: url, SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD: password } = process.env;
const email = SUPER_ADMIN_EMAIL?.trim().toLowerCase();
if (!url || !email || !password) {
  throw new Error('MIGRATION_DATABASE_URL, SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD are required');
}
if (password.length < 12) throw new Error('SUPER_ADMIN_PASSWORD must be at least 12 characters');

const passwordHash = await new PasswordService().hash(password);
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query('BEGIN');
  await client.query(`SELECT set_config('app.scope', 'auth', true)`);
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO users (id, email, full_name, is_super_admin) VALUES ($1, $2, $3, true)
     ON CONFLICT (email) DO NOTHING RETURNING id`,
    [randomUUID(), email, process.env.SUPER_ADMIN_NAME?.trim() || BRAND.admin],
  );
  if (rows.length === 0) {
    console.log(`An account for ${email} already exists. Nothing changed.`);
  } else {
    await client.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [rows[0].id, passwordHash]);
    console.log(`Super Admin ${email} created.`);
  }
  await client.query('COMMIT');
} catch (err) {
  await client.query('ROLLBACK');
  throw err;
} finally {
  await client.end();
}

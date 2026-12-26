import pg from 'pg';

/** Gives the runtime role its login. Runs after migrations; safe to repeat (password rotation). */
const url = process.env.MIGRATION_DATABASE_URL;
const password = process.env.APP_DB_PASSWORD;
if (!url || !password) throw new Error('MIGRATION_DATABASE_URL and APP_DB_PASSWORD are required');

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  // ALTER ROLE takes no bind parameters, so the value is quoted by the driver.
  await client.query(`ALTER ROLE clinic_app WITH LOGIN PASSWORD ${client.escapeLiteral(password)}`);
  const { rows } = await client.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
    `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'clinic_app'`,
  );
  if (rows[0].rolsuper || rows[0].rolbypassrls) {
    throw new Error('clinic_app can bypass row-level security. Refusing to continue.');
  }
  console.log('Runtime role clinic_app is ready.');
} finally {
  await client.end();
}

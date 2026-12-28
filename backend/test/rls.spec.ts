import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalKeyManager } from '../src/crypto/key-manager.js';

/**
 * Talks to PostgreSQL directly as the API's role, with no application code involved.
 * If every WHERE clause in the backend were missing, these guarantees would still hold.
 */
let owner: pg.Client;
let app: pg.Pool;

const A = randomUUID();
const B = randomUUID();
const ids = { [A]: fixtureIds(), [B]: fixtureIds() };

function fixtureIds() {
  return {
    user: randomUUID(), membership: randomUUID(), branch: randomUUID(), doctor: randomUUID(),
    patient: randomUUID(), appointment: randomUUID(), plan: randomUUID(), notice: randomUUID(), consent: randomUUID(),
    schedule: randomUUID(), session: randomUUID(),
  };
}

type Scope = { scope?: string; tenant?: string; user?: string };

/** Runs one statement in a scoped transaction and always rolls back. */
async function as(scope: Scope, sql: string, params: unknown[] = []): Promise<pg.QueryResult> {
  const client = await app.connect();
  try {
    await client.query('BEGIN');
    if (scope.scope) {
      await client.query(
        `SELECT set_config('app.scope', $1, true), set_config('app.tenant_id', $2, true), set_config('app.user_id', $3, true)`,
        [scope.scope, scope.tenant ?? '', scope.user ?? ''],
      );
    }
    return await client.query(sql, params);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}
const inA: Scope = { scope: 'tenant', tenant: A, user: ids[A].user };

async function tenantTables(): Promise<string[]> {
  const { rows } = await owner.query(
    `SELECT table_name FROM information_schema.columns
     WHERE table_schema = 'public' AND column_name = 'tenant_id' ORDER BY 1`,
  );
  return rows.map((r) => r.table_name as string);
}

beforeAll(async () => {
  owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL, max: 2 });

  // One row per clinic in every table that has a tenant_id.
  for (const t of [A, B]) {
    const f = ids[t];
    const q = (sql: string, p: unknown[]) => owner.query(sql, p);
    await q('INSERT INTO clinics (id, name, slug, code) VALUES ($1, $2, $3, $4)',
      [t, `RLS ${t}`, `rls-${t}`, `R${t.replaceAll('-', '').slice(0, 9).toUpperCase()}`]);
    await q('INSERT INTO users (id, email, full_name) VALUES ($1, $2, $3)', [f.user, `${f.user}@rls.example`, 'RLS User']);
    await q('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [f.user, 'not-a-real-hash']);
    await q(`INSERT INTO memberships (id, tenant_id, user_id, display_name, roles, status) VALUES ($1, $2, $3, 'M', '{DOCTOR}', 'ACTIVE')`, [f.membership, t, f.user]);
    await q('INSERT INTO branches (id, tenant_id, name) VALUES ($1, $2, $3)', [f.branch, t, 'Main']);
    await q('INSERT INTO membership_branches VALUES ($1, $2, $3)', [t, f.membership, f.branch]);
    await q('INSERT INTO doctor_profiles (id, tenant_id, membership_id) VALUES ($1, $2, $3)', [f.doctor, t, f.membership]);
    await q(`INSERT INTO action_tokens (id, purpose, user_id, tenant_id, membership_id, token_hash, expires_at) VALUES ($1, 'INVITATION', $2, $3, $4, $5, now())`,
      [randomUUID(), f.user, t, f.membership, randomUUID().replaceAll('-', '').repeat(2)]);
    await q(`INSERT INTO audit_logs (id, tenant_id, actor_type, action, entity_type) VALUES ($1, $2, 'SYSTEM', 'test', 'clinic')`, [randomUUID(), t]);
    await q(`INSERT INTO patients (id, tenant_id, full_name) VALUES ($1, $2, 'P')`, [f.patient, t]);
    await q(`INSERT INTO appointments (id, tenant_id, branch_id, doctor_profile_id, patient_id, appointment_number, starts_at, ends_at) VALUES ($1, $2, $3, $4, $5, $6, now(), now() + interval '15 minutes')`,
      [f.appointment, t, f.branch, f.doctor, f.patient, `RLS-${t.slice(0, 8).toUpperCase()}-000001`]);
    await q(`INSERT INTO appointment_sequences (tenant_id, date_key, last_value) VALUES ($1, '20261229', 1)`, [t]);
    await q(`INSERT INTO appointment_status_logs (id, tenant_id, appointment_id, to_status, actor_type) VALUES ($1, $2, $3, 'PENDING_APPROVAL', 'SYSTEM')`,
      [randomUUID(), t, f.appointment]);
    await q(`INSERT INTO appointment_reschedule_requests (id, tenant_id, appointment_id, previous_status, initiated_by_role, previous_branch_id, previous_starts_at, previous_ends_at, proposed_branch_id, proposed_starts_at, proposed_ends_at)
             VALUES ($1, $2, $3, 'CONFIRMED', 'RECEPTIONIST', $4, now(), now() + interval '15 minutes', $4, now() + interval '1 hour', now() + interval '75 minutes')`,
      [randomUUID(), t, f.appointment, f.branch]);
    await q(`INSERT INTO appointment_cancellations (id, tenant_id, appointment_id, cancelled_by_role, reason) VALUES ($1, $2, $3, 'RECEPTIONIST', 'test')`,
      [randomUUID(), t, f.appointment]);
    await q(`INSERT INTO idempotency_records (id, tenant_id, scope, idempotency_key, request_hash, status_code, response_body, expires_at)
             VALUES ($1, $2, 'appointments.create', $3, $4, 201, '{}', now() + interval '1 day')`,
      [randomUUID(), t, randomUUID(), 'a'.repeat(64)]);
    await q(`INSERT INTO whatsapp_accounts (id, tenant_id, waba_id, phone_number_id, display_phone) VALUES ($1, $2, 'w', $3, '1')`, [randomUUID(), t, t]);
    await q(`INSERT INTO google_calendar_accounts (id, tenant_id, doctor_profile_id, google_email, calendar_id) VALUES ($1, $2, $3, 'g', 'c')`, [randomUUID(), t, f.doctor]);
    await q(`INSERT INTO notification_jobs (id, tenant_id, channel, template, payload, dedupe_key) VALUES ($1, $2, 'WHATSAPP', 't', '{}', 'k')`, [randomUUID(), t]);
    await q(`INSERT INTO subscription_plans (id, code, name, monthly_price) VALUES ($1, $2, 'P', 1)`, [f.plan, `plan-${t}`.slice(0, 40)]);
    await q('INSERT INTO subscriptions (id, tenant_id, plan_id) VALUES ($1, $2, $3)', [randomUUID(), t, f.plan]);
    await q(`INSERT INTO tenant_data_keys (id, tenant_id, purpose, version, wrapped_key, kek_id) VALUES ($1, $2, 'ENCRYPTION', 1, 'x', 'k')`, [randomUUID(), t]);
    await q(`INSERT INTO integration_secrets (id, tenant_id, provider, name, value_encrypted) VALUES ($1, $2, 'p', 'n', 'x')`, [randomUUID(), t]);
    await q(`INSERT INTO privacy_notices (id, tenant_id, language, version, body) VALUES ($1, $2, 'en', 1, 'b')`, [f.notice, t]);
    await q(`INSERT INTO consent_records (id, tenant_id, patient_id, purpose, action, notice_id, method, given_by) VALUES ($1, $2, $3, 'TREATMENT', 'GRANTED', $4, 'IN_PERSON', 'PATIENT')`, [f.consent, t, f.patient, f.notice]);
    await q(`INSERT INTO erasure_requests (id, tenant_id, patient_id, requested_by) VALUES ($1, $2, $3, $4)`, [randomUUID(), t, f.patient, f.membership]);
    await q(`INSERT INTO doctor_photos (doctor_profile_id, tenant_id, content_type, bytes) VALUES ($1, $2, 'image/png', 'x')`, [f.doctor, t]);
    await q(`INSERT INTO doctor_schedules (id, tenant_id, doctor_profile_id, status, effective_from, requested_by) VALUES ($1, $2, $3, 'APPROVED', '2027-01-01', $4)`, [f.schedule, t, f.doctor, f.membership]);
    await q('INSERT INTO doctor_schedule_sessions (id, tenant_id, schedule_id, branch_id, weekday, start_minute, end_minute) VALUES ($1, $2, $3, $4, 1, 540, 780)', [f.session, t, f.schedule, f.branch]);
    await q(`INSERT INTO doctor_breaks (id, tenant_id, session_id, kind, start_minute, end_minute) VALUES ($1, $2, $3, 'TEA', 600, 615)`, [randomUUID(), t, f.session]);
    await q(`INSERT INTO doctor_leaves (id, tenant_id, doctor_profile_id, duration, category, status, start_date, end_date, start_minute, end_minute, requested_by) VALUES ($1, $2, $3, 'FULL_DAY', 'OTHER', 'APPROVED', '2027-02-01', '2027-02-02', 0, 1440, $4)`,
      [randomUUID(), t, f.doctor, f.membership]);
    await q(`INSERT INTO clinic_holidays (id, tenant_id, date, name) VALUES ($1, $2, '2027-01-26', 'H')`, [randomUUID(), t]);
    await q(`INSERT INTO schedule_changes (id, tenant_id, doctor_profile_id, action, entity_id, snapshot, actor_id, actor_name) VALUES ($1, $2, $3, 'x', $4, '{}', $5, 'M')`,
      [randomUUID(), t, f.doctor, f.schedule, f.membership]);
    await q(`INSERT INTO appointment_holds (id, tenant_id, doctor_profile_id, branch_id, starts_at, ends_at, expires_at) VALUES ($1, $2, $3, $4, now(), now() + interval '15 minutes', now())`, [randomUUID(), t, f.doctor, f.branch]);
    await q('INSERT INTO scheduling_settings (tenant_id) VALUES ($1)', [t]);
    await q('INSERT INTO retention_policies (tenant_id, patient_days) VALUES ($1, 1000)', [t]);
    await q(`INSERT INTO patient_access_logs (id, tenant_id, patient_id, action) VALUES ($1, $2, $3, 'VIEW')`, [randomUUID(), t, f.patient]);
    // A real wrapped value: other specs in this database walk all MFA rows.
    const mfa = await new LocalKeyManager(process.env.ENCRYPTION_LOCAL_KEYS!).wrap(Buffer.alloc(20), { app: 'clinic', purpose: 'mfa', user: f.user });
    await q('INSERT INTO user_mfa (user_id, secret_wrapped, kek_id) VALUES ($1, $2, $3)', [f.user, Buffer.from(mfa.wrapped), mfa.kekId]);
    await q('INSERT INTO mfa_recovery_codes (id, user_id, code_hash) VALUES ($1, $2, $3)', [randomUUID(), f.user, 'h']);
  }
});

afterAll(async () => {
  await app.end();
  await owner.end();
});

describe('configuration', () => {
  it('runs the API as a role that cannot bypass RLS and owns no tables', async () => {
    const { rows } = await owner.query(
      `SELECT rolsuper, rolbypassrls, rolcreaterole,
              (SELECT count(*)::int FROM pg_tables WHERE tableowner = 'clinic_app') AS owned
       FROM pg_roles WHERE rolname = 'clinic_app'`,
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false, owned: 0 });
  });

  it('has RLS enabled, forced and backed by a policy on every table', async () => {
    const { rows } = await owner.query(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'
         AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity
              OR NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid))`,
    );
    expect(rows).toEqual([]);
  });
});

describe('every table with a tenant_id', () => {
  it('shows clinic A its own rows and none of clinic B', async () => {
    const tables = await tenantTables();
    expect(tables.length).toBeGreaterThanOrEqual(33);
    expect(tables).toEqual(expect.arrayContaining([
      'appointment_sequences',
      'appointment_status_logs',
      'appointment_reschedule_requests',
      'appointment_cancellations',
      'idempotency_records',
    ]));
    for (const table of tables) {
      const { rows } = await as(inA, `SELECT DISTINCT tenant_id FROM ${table}`);
      expect(rows, table).toEqual([{ tenant_id: A }]);
    }
  });

  it('shows nothing when no scope is declared', async () => {
    for (const table of [...(await tenantTables()), 'clinics', 'users', 'user_credentials', 'sessions', 'refresh_tokens']) {
      const { rows } = await as({}, `SELECT count(*)::int AS n FROM ${table}`);
      expect(rows[0].n, table).toBe(0);
    }
  });

  it('refuses to insert into clinic B', async () => {
    for (const table of await tenantTables()) {
      // Copies one of B's rows field by field, so the only thing wrong with it is the clinic.
      const { rows: [{ row }] } = await owner.query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE tenant_id = $1 LIMIT 1`, [B]);
      const outcome = as(inA, `INSERT INTO ${table} SELECT * FROM jsonb_populate_record(NULL::${table}, $1)`, [JSON.stringify(row)]);
      // subscriptions is written by the platform only and has no tenant insert policy; all others check the clinic.
      await expect(outcome, table).rejects.toThrow(/row-level security/);
    }
  });

  it('refuses to delete from clinic B', async () => {
    const { rows } = await owner.query(
      `SELECT table_name FROM information_schema.role_table_grants
       WHERE grantee = 'clinic_app' AND privilege_type = 'DELETE' AND table_schema = 'public'`);
    const deletable = new Set(rows.map((r) => r.table_name));
    for (const table of await tenantTables()) {
      const outcome = as(inA, `DELETE FROM ${table} WHERE tenant_id = $1`, [B]);
      if (deletable.has(table)) expect((await outcome).rowCount, table).toBe(0);
      else await expect(outcome, table).rejects.toThrow(/permission denied/);
    }
  });

  it('shows nothing for a clinic that does not exist or a scope that is not defined', async () => {
    for (const table of await tenantTables()) {
      for (const scope of [{ scope: 'tenant', tenant: randomUUID() }, { scope: 'TENANT', tenant: A }, { scope: 'admin', tenant: A }]) {
        expect((await as(scope, `SELECT 1 FROM ${table}`)).rowCount, `${table} ${scope.scope}`).toBe(0);
      }
    }
  });

  it('fails instead of guessing when the tenant ID is malformed', async () => {
    for (const tenant of ['*', `${A}' OR '1'='1`, 'null']) {
      await expect(as({ scope: 'tenant', tenant }, 'SELECT 1 FROM patients')).rejects.toThrow(/invalid input syntax for type uuid/);
    }
  });

  it('shows nothing in tenant scope without a tenant', async () => {
    for (const table of await tenantTables()) {
      const { rows } = await as({ scope: 'tenant' }, `SELECT count(*)::int AS n FROM ${table}`);
      expect(rows[0].n, table).toBe(0);
    }
  });
});

describe('cross-clinic writes', () => {
  it('cannot insert a row for another clinic', async () => {
    await expect(as(inA, 'INSERT INTO branches (id, tenant_id, name) VALUES ($1, $2, $3)', [randomUUID(), B, 'Intruder']))
      .rejects.toThrow(/row-level security/);
  });

  it('cannot update another clinic or move a row into it', async () => {
    expect((await as(inA, `UPDATE branches SET name = 'x' WHERE id = $1`, [ids[B].branch])).rowCount).toBe(0);
    expect((await as(inA, `UPDATE clinics SET name = 'x' WHERE id = $1`, [B])).rowCount).toBe(0);
    await expect(as(inA, 'UPDATE branches SET tenant_id = $1 WHERE id = $2', [B, ids[A].branch])).rejects.toThrow(/row-level security/);
  });

  it('cannot delete another clinic\'s rows', async () => {
    expect((await as(inA, 'DELETE FROM membership_branches WHERE tenant_id = $1', [B])).rowCount).toBe(0);
  });

  it('cannot reference another clinic\'s branch, even with its own tenant_id', async () => {
    await expect(as(inA, 'INSERT INTO membership_branches VALUES ($1, $2, $3)', [A, ids[A].membership, ids[B].branch]))
      .rejects.toThrow(/foreign key/);
  });
});

describe.each(['patients', 'doctor_profiles', 'appointments', 'clinics'])('%s of another clinic', (table) => {
  const key = table === 'clinics' ? 'id' : 'tenant_id';

  it('cannot be read, counted or found through a join', async () => {
    expect((await as(inA, `SELECT * FROM ${table} WHERE ${key} = $1`, [B])).rows).toEqual([]);
    expect((await as(inA, `SELECT count(*)::int AS n FROM ${table}`)).rows[0].n).toBe(1);
    const joined = await as(inA, `SELECT b.id FROM branches b RIGHT JOIN ${table} t ON true WHERE t.${key} <> $1`, [A]);
    expect(joined.rows).toEqual([]);
  });

  it('cannot be changed, locked or deleted', async () => {
    expect((await as(inA, `UPDATE ${table} SET updated_at = now() WHERE ${key} = $1`, [B])).rowCount).toBe(0);
    expect((await as(inA, `SELECT 1 FROM ${table} WHERE ${key} = $1 FOR UPDATE`, [B])).rowCount).toBe(0);
    await expect(as(inA, `DELETE FROM ${table} WHERE ${key} = $1`, [B])).rejects.toThrow(/permission denied/);
  });
});

describe('an appointment in clinic A', () => {
  const book = (branch: string, doctor: string, patient: string, tenant = A) => as(inA,
    `INSERT INTO appointments (id, tenant_id, branch_id, doctor_profile_id, patient_id, appointment_number, starts_at, ends_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + interval '1 hour', now() + interval '75 minutes')`,
    [randomUUID(), tenant, branch, doctor, patient, `T-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`]);
  const [a, b] = [ids[A], ids[B]];

  it('can use its own branch, doctor and patient', async () => {
    expect((await book(a.branch, a.doctor, a.patient)).rowCount).toBe(1);
  });
  it('cannot use a branch, doctor or patient of clinic B', async () => {
    await expect(book(b.branch, a.doctor, a.patient)).rejects.toThrow(/foreign key/);
    await expect(book(a.branch, b.doctor, a.patient)).rejects.toThrow(/foreign key/);
    await expect(book(a.branch, a.doctor, b.patient)).rejects.toThrow(/foreign key/);
  });
  it('cannot take a time that is already occupied, but can follow directly', async () => {
    const at = (start: string, status = 'CONFIRMED') => as(inA,
      `INSERT INTO appointments (id, tenant_id, branch_id, doctor_profile_id, patient_id, appointment_number, status, starts_at, ends_at)
       SELECT $1, tenant_id, branch_id, doctor_profile_id, patient_id, $4, $2::"AppointmentStatus", starts_at + $3::interval, ends_at + $3::interval FROM appointments LIMIT 1`,
      [randomUUID(), status, start, `T-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`]);
    await expect(at('10 minutes', 'PENDING_APPROVAL')).rejects.toThrow(/appointments_no_overlap/);
    await expect(at('10 minutes', 'CONFIRMED')).rejects.toThrow(/appointments_no_overlap/);
    await expect(at('10 minutes', 'RESCHEDULE_REQUESTED')).rejects.toThrow(/appointments_no_overlap/);
    expect((await at('15 minutes')).rowCount).toBe(1);
    expect((await at('10 minutes', 'CANCELLED')).rowCount).toBe(1);
  });
  it('denies deleting appointments and changing appointment_number', async () => {
    await expect(as(inA, 'DELETE FROM appointments WHERE id = $1', [a.appointment])).rejects.toThrow(/permission denied/);
    await expect(as(inA, `UPDATE appointments SET appointment_number = 'TAMPERED-1' WHERE id = $1`, [a.appointment]))
      .rejects.toThrow(/appointment_number cannot be changed/);
  });
  it('keeps appointment_status_logs and appointment_cancellations append-only', async () => {
    await expect(as(inA, `UPDATE appointment_status_logs SET reason = 'x'`)).rejects.toThrow(/permission denied/);
    await expect(as(inA, 'DELETE FROM appointment_status_logs')).rejects.toThrow(/permission denied/);
    await expect(as(inA, `UPDATE appointment_cancellations SET reason = 'x'`)).rejects.toThrow(/permission denied/);
    await expect(as(inA, 'DELETE FROM appointment_cancellations')).rejects.toThrow(/permission denied/);
  });
  it('cannot be written into clinic B', async () => {
    await expect(book(b.branch, b.doctor, b.patient, B)).rejects.toThrow(/row-level security/);
  });
});

it('cannot update clinic B in any table the API may update', async () => {
  const { rows } = await owner.query(
    `SELECT table_name FROM information_schema.role_table_grants
     WHERE grantee = 'clinic_app' AND privilege_type = 'UPDATE' AND table_schema = 'public'`);
  const updatable = new Set(rows.map((r) => r.table_name));
  const tables = (await tenantTables()).filter((t) => updatable.has(t));
  expect(tables.length).toBeGreaterThanOrEqual(10);
  for (const table of tables) {
    expect((await as(inA, `UPDATE ${table} SET tenant_id = tenant_id WHERE tenant_id = $1`, [B])).rowCount, table).toBe(0);
  }
});

describe('sensitive data', () => {
  it('hides users of other clinics', async () => {
    const { rows } = await as(inA, 'SELECT id FROM users');
    expect(rows).toEqual([{ id: ids[A].user }]);
  });

  it.each(['tenant', 'platform', 'user'])('hides password hashes and sessions in %s scope', async (scope) => {
    const s = { scope, tenant: A, user: ids[A].user };
    for (const table of ['user_credentials', 'sessions', 'refresh_tokens', 'user_mfa', 'mfa_recovery_codes']) {
      expect((await as(s, `SELECT 1 FROM ${table}`)).rowCount, table).toBe(0);
    }
  });

  it('keeps patients, appointments and integrations out of the platform scope', async () => {
    for (const table of ['patients', 'appointments', 'whatsapp_accounts', 'google_calendar_accounts', 'doctor_profiles', 'tenant_data_keys', 'integration_secrets',
      'consent_records', 'erasure_requests', 'patient_access_logs', 'doctor_photos', 'doctor_schedules', 'doctor_schedule_sessions', 'doctor_breaks',
      'doctor_leaves', 'clinic_holidays', 'schedule_changes', 'appointment_holds', 'scheduling_settings',
      'appointment_sequences', 'appointment_status_logs', 'appointment_reschedule_requests', 'appointment_cancellations', 'idempotency_records']) {
      expect((await as({ scope: 'platform' }, `SELECT 1 FROM ${table}`)).rowCount, table).toBe(0);
    }
  });

  it.each(['tenant', 'platform', 'user', 'auth'])('refuses to make anyone a Super Admin in %s scope', async (scope) => {
    const s = { scope, tenant: A, user: ids[A].user };
    await expect(as(s, 'UPDATE users SET is_super_admin = true WHERE id = $1', [ids[A].user])).rejects.toThrow(/permission denied/);
    await expect(as(s, `INSERT INTO users (id, email, full_name, is_super_admin) VALUES ($1, $2, 'x', true)`, [randomUUID(), `${randomUUID()}@x.example`]))
      .rejects.toThrow(/row-level security/);
  });

  it.each(['tenant', 'platform', 'auth'])('keeps the audit log append-only in %s scope', async (scope) => {
    const s = { scope, tenant: A };
    await expect(as(s, `UPDATE audit_logs SET action = 'x'`)).rejects.toThrow(/permission denied/);
    await expect(as(s, 'DELETE FROM audit_logs')).rejects.toThrow(/permission denied/);
  });

  it('stops a clinic from forging audit entries for another', async () => {
    await expect(as(inA, `INSERT INTO audit_logs (id, tenant_id, actor_type, action, entity_type) VALUES ($1, $2, 'USER', 'x', 'clinic')`, [randomUUID(), B]))
      .rejects.toThrow(/row-level security/);
  });
});

it('does not leak a scope to the next user of a pooled connection', async () => {
  const single = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL, max: 1 });
  const client = await single.connect();
  await client.query('BEGIN');
  await client.query(`SELECT set_config('app.scope', 'tenant', true), set_config('app.tenant_id', $1, true)`, [A]);
  expect((await client.query('SELECT 1 FROM branches')).rowCount).toBe(1);
  await client.query('COMMIT');
  client.release();
  expect((await single.query('SELECT 1 FROM branches')).rowCount).toBe(0);
  await single.end();
});

describe('switching clinics', () => {
  it('shows each clinic only its own rows when one connection serves both in turn', async () => {
    const single = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL, max: 1 });
    const client = await single.connect();
    for (const tenant of [A, B, A]) {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.scope', 'tenant', true), set_config('app.tenant_id', $1, true)`, [tenant]);
      expect((await client.query('SELECT id FROM patients')).rows).toEqual([{ id: ids[tenant].patient }]);
      await client.query('COMMIT');
    }
    client.release();
    await single.end();
  });

  it('drops the clinic when a transaction fails', async () => {
    const single = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL, max: 1 });
    const client = await single.connect();
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.scope', 'tenant', true), set_config('app.tenant_id', $1, true)`, [A]);
    await expect(client.query('SELECT 1/0')).rejects.toThrow();
    await client.query('ROLLBACK');
    expect((await client.query('SELECT 1 FROM patients')).rowCount).toBe(0);
    client.release();
    await single.end();
  });
});

describe('schedules in the database', () => {
  const [a, b] = [ids[A], ids[B]];
  const session = (schedule: string, branch: string, start: number, end: number, weekday = 1) => as(inA,
    'INSERT INTO doctor_schedule_sessions (id, tenant_id, schedule_id, branch_id, weekday, start_minute, end_minute) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [randomUUID(), A, schedule, branch, weekday, start, end]);

  it('cannot use a schedule, branch or doctor of clinic B', async () => {
    await expect(session(b.schedule, a.branch, 900, 960)).rejects.toThrow(/foreign key/);
    await expect(session(a.schedule, b.branch, 900, 960)).rejects.toThrow(/foreign key/);
    await expect(as(inA, `INSERT INTO doctor_schedules (id, tenant_id, doctor_profile_id, status, effective_from, requested_by) VALUES ($1, $2, $3, 'APPROVED', now(), $1)`,
      [randomUUID(), A, b.doctor])).rejects.toThrow(/foreign key/);
    await expect(as(inA, `INSERT INTO clinic_holidays (id, tenant_id, branch_id, date, name) VALUES ($1, $2, $3, now(), 'x')`, [randomUUID(), A, b.branch])).rejects.toThrow(/foreign key/);
  });

  it('cannot hold overlapping or impossible hours', async () => {
    await expect(session(a.schedule, a.branch, 700, 800)).rejects.toThrow(/no_overlap/);
    await expect(session(a.schedule, a.branch, 800, 800)).rejects.toThrow(/_times/);
    expect((await session(a.schedule, a.branch, 780, 900)).rowCount).toBe(1);
    expect((await session(a.schedule, a.branch, 700, 800, 2)).rowCount).toBe(1);
  });

  it('cannot hold overlapping leave', async () => {
    const leave = (day: string) => as(inA, `INSERT INTO doctor_leaves (id, tenant_id, doctor_profile_id, duration, category, status, start_date, end_date, start_minute, end_minute, requested_by)
      VALUES ($1, $2, $3, 'CUSTOM', 'OTHER', 'PENDING', $4::date, $4::date, 600, 660, $1)`, [randomUUID(), A, a.doctor, day]);
    await expect(leave('2027-02-02')).rejects.toThrow(/doctor_leaves_no_overlap/);
    expect((await leave('2027-02-03')).rowCount).toBe(1);
  });

  it('keeps the change history append-only', async () => {
    await expect(as(inA, `UPDATE schedule_changes SET action = 'y'`)).rejects.toThrow(/permission denied/);
    await expect(as(inA, 'DELETE FROM schedule_changes')).rejects.toThrow(/permission denied/);
  });
});

describe('rules a clinic cannot change about itself', () => {
  it('cannot lift its suspension or take another short name', async () => {
    await expect(as(inA, `UPDATE clinics SET status = 'SUSPENDED' WHERE id = $1`, [A])).rejects.toThrow(/managed by the platform/);
    await expect(as(inA, `UPDATE clinics SET slug = 'other' WHERE id = $1`, [A])).rejects.toThrow(/managed by the platform/);
    expect((await as(inA, `UPDATE clinics SET name = 'New name' WHERE id = $1`, [A])).rowCount).toBe(1);
  });

  it('cannot change clinic code after an appointment exists, in tenant or platform scope', async () => {
    await expect(as(inA, `UPDATE clinics SET code = 'NEWCODE1' WHERE id = $1`, [A])).rejects.toMatchObject({
      code: '23001',
      message: expect.stringMatching(/clinic code cannot be changed/),
    });
    await expect(as({ scope: 'platform' }, `UPDATE clinics SET code = 'NEWCODE2' WHERE id = $1`, [A])).rejects.toMatchObject({
      code: '23001',
      message: expect.stringMatching(/clinic code cannot be changed/),
    });
    // No-op update leaving code unchanged is still permitted.
    expect((await as(inA, `UPDATE clinics SET code = code WHERE id = $1`, [A])).rowCount).toBe(1);
    const fresh = randomUUID();
    const code = `F${fresh.replaceAll('-', '').slice(0, 8).toUpperCase()}`;
    await owner.query('INSERT INTO clinics (id, name, slug, code) VALUES ($1, $2, $3, $4)', [fresh, 'No Appt', `no-appt-${fresh}`, code]);
    try {
      expect((await as({ scope: 'tenant', tenant: fresh, user: ids[A].user }, `UPDATE clinics SET code = 'UPDATED1' WHERE id = $1`, [fresh])).rowCount).toBe(1);
      expect((await as({ scope: 'platform' }, `UPDATE clinics SET code = 'UPDATED2' WHERE id = $1`, [fresh])).rowCount).toBe(1);
    } finally {
      await owner.query('DELETE FROM clinics WHERE id = $1', [fresh]);
    }
  });

  it('cannot rewrite consent, notices or the access log', async () => {
    for (const sql of [
      `UPDATE consent_records SET action = 'GRANTED'`, 'DELETE FROM consent_records', `UPDATE privacy_notices SET body = 'x'`,
      'DELETE FROM patient_access_logs', `UPDATE patient_access_logs SET action = 'LIST'`,
    ]) await expect(as(inA, sql), sql).rejects.toThrow(/permission denied/);
    // The one permitted change, used by erasure, still stops at the clinic border.
    expect((await as(inA, 'UPDATE consent_records SET guardian_name = NULL')).rowCount).toBe(1);
  });
});

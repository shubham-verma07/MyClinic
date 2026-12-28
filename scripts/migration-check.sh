#!/usr/bin/env bash
# Migrations on a throwaway server: from nothing, twice, against schema.prisma, and as an
# upgrade of a first-release database that already has data.
set -euo pipefail
cd "$(dirname "$0")/.."
compose=(docker compose -f "$PWD/docker-compose.test.yml" -p clinic-migrations)
export TEST_PG_PORT=55433
trap '"${compose[@]}" down >/dev/null 2>&1' EXIT
"${compose[@]}" up -d --wait postgres >/dev/null 2>&1
cd backend
fail() { echo "FAIL: $1"; exit 1; }
sql() { "${compose[@]}" exec -T postgres psql -qAt -v ON_ERROR_STOP=1 -U clinic_owner -d "$1" "${@:2}"; }
use() { export MIGRATION_DATABASE_URL="postgresql://clinic_owner:test-owner@127.0.0.1:$TEST_PG_PORT/$1"; }
deploy() { npx prisma migrate deploy 2>&1; }

use clinic_test
deploy >/dev/null || fail "fresh install"
grep -q 'No pending migrations' <<<"$(deploy)" || fail "second run is not a no-op"
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code >/dev/null 2>&1 || fail "schema.prisma and the migrations differ"
echo "ok: fresh install, repeat, no drift"

# A database as the first release left it
phase1() {
  sql postgres -c "CREATE DATABASE $1"; use "$1"
  for m in 20261226000000_init 20261226000100_row_level_security; do
    sql "$1" < "prisma/migrations/$m/migration.sql"; npx prisma migrate resolve --applied "$m" >/dev/null 2>&1
  done
  sql "$1" -c "INSERT INTO clinics (id, name, slug) VALUES ('00000000-0000-0000-0000-000000000001', 'Old', 'old');
               INSERT INTO users (id, email, full_name) VALUES ('00000000-0000-0000-0000-000000000002', 'old@x.example', 'Old')"
}
phase1 upgrade
sql upgrade -c "INSERT INTO memberships (id, tenant_id, user_id, display_name, roles) VALUES ('00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002', 'Dr. Old', '{DOCTOR}');
                INSERT INTO doctor_profiles (id, tenant_id, membership_id, registration_number, consultation_minutes) VALUES ('00000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000004', 'R-1', 25)"
deploy >/dev/null || fail "upgrade"
[ "$(sql upgrade -c "SELECT (SELECT count(*) FROM clinics) || ',' || (SELECT count(*) FROM users WHERE email_verified_at IS NULL)")" = 1,1 ] || fail "upgrade lost data"
[ "$(sql upgrade -c "SELECT registration_number, consultation_minutes, buffer_minutes, is_active FROM doctor_profiles")" = "R-1|25|0|t" ] || fail "upgrade changed a doctor"
echo "ok: upgrade keeps existing data"

phase1 with_patients
sql with_patients -c "INSERT INTO patients (id, tenant_id, full_name, phone) VALUES ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000001', 'P', '+919876543210')"
if out=$(deploy); then fail "readable phone numbers were dropped"; fi
grep -q 'patients is not empty' <<<"$out" || fail "unexpected error"
[ "$(sql with_patients -c 'SELECT phone FROM patients')" = +919876543210 ] || fail "the refused upgrade changed data"
echo "ok: refuses to drop phone numbers that are not encrypted yet"

# A database as Phase 2 left it, with colliding clinic slugs and a REQUESTED appointment
sql postgres -c "CREATE DATABASE phase2_upgrade"; use phase2_upgrade
for m in 20261226000000_init 20261226000100_row_level_security 20261227000000_security_and_privacy 20261228000000_doctors_and_scheduling; do
  sql phase2_upgrade < "prisma/migrations/$m/migration.sql"; npx prisma migrate resolve --applied "$m" >/dev/null 2>&1
done
sql phase2_upgrade -c "
  INSERT INTO clinics (id, name, slug, created_at) VALUES
    ('00000000-0000-0000-0000-000000000101', 'Alpha', 'abcdefghij', '2026-01-01T00:00:00Z'),
    ('00000000-0000-0000-0000-000000000102', 'Alpha Two', 'abcdefghij-2', '2026-01-02T00:00:00Z'),
    ('00000000-0000-0000-0000-000000000103', 'Alpha Suffix', 'abcdefgh01', '2026-01-03T00:00:00Z');
  INSERT INTO users (id, email, full_name) VALUES ('00000000-0000-0000-0000-000000000201', 'doc@x.example', 'Dr. Two');
  INSERT INTO memberships (id, tenant_id, user_id, display_name, roles) VALUES ('00000000-0000-0000-0000-000000000301', '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000201', 'Dr. Two', '{DOCTOR}');
  INSERT INTO branches (id, tenant_id, name) VALUES ('00000000-0000-0000-0000-000000000401', '00000000-0000-0000-0000-000000000101', 'Main');
  INSERT INTO doctor_profiles (id, tenant_id, membership_id) VALUES ('00000000-0000-0000-0000-000000000501', '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000301');
  INSERT INTO patients (id, tenant_id, full_name) VALUES ('00000000-0000-0000-0000-000000000601', '00000000-0000-0000-0000-000000000101', 'Patient One');
  INSERT INTO appointments (id, tenant_id, branch_id, doctor_profile_id, patient_id, status, starts_at, ends_at) VALUES
    ('00000000-0000-0000-0000-000000000701', '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000401',
     '00000000-0000-0000-0000-000000000501', '00000000-0000-0000-0000-000000000601', 'REQUESTED', '2026-12-20T10:00:00Z', '2026-12-20T10:30:00Z');"
deploy >/dev/null || fail "phase 2 upgrade"
[ "$(sql phase2_upgrade -c "SELECT code FROM clinics ORDER BY created_at" | paste -sd,)" = "ABCDEFGHIJ,ABCDEFGH01,ABCDEFGH02" ] || fail "clinic code backfill collided"
[ "$(sql phase2_upgrade -c "SELECT status || '|' || appointment_number FROM appointments WHERE id = '00000000-0000-0000-0000-000000000701'")" = "PENDING_APPROVAL|LEGACY-20261220-000001" ] || fail "appointment status/number backfill failed"
if out=$(sql phase2_upgrade -c "UPDATE clinics SET code = 'BLOCKED001' WHERE id = '00000000-0000-0000-0000-000000000101'" 2>&1); then
  fail "clinics.code update succeeded after appointment existed"
fi
grep -q 'clinic code cannot be changed' <<<"$out" || fail "unexpected clinics.code trigger error: $out"
echo "ok: phase 2 upgrade resolves cross-base clinic code collisions, renames REQUESTED, backfills appointment numbers, and locks clinic code"

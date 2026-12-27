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

#!/usr/bin/env bash
# Proves that the isolation tests notice a missing database layer. On a throwaway in-memory
# database it switches Row-Level Security off and then expects:
#   test/rls.spec.ts                  to FAIL (it tests the database alone)
#   test/tenant-isolation.spec.ts     to PASS (the application layer holds by itself)
#   test/appointments-booking.spec.ts to PASS (likewise)
#   the clinic checks in test/doctors.spec.ts and test/scheduling.spec.ts  to PASS, likewise
# Failures of rls.spec.ts are expected here and nowhere else. See docs/PHASE-1-FINAL-SECURITY-REPORT.md.
set -euo pipefail
cd "$(dirname "$0")/.."
compose=(docker compose -f "$PWD/docker-compose.test.yml")
trap '"${compose[@]}" down >/dev/null 2>&1' EXIT

"${compose[@]}" down >/dev/null 2>&1
"${compose[@]}" up -d --wait >/dev/null 2>&1
cd backend
run() { npx vitest run --project integration "$@"; }

run test/rls.spec.ts >/dev/null || { echo "FAIL: rls.spec.ts must pass before the mutation"; exit 1; }
"${compose[@]}" exec -T postgres psql -qU clinic_owner clinic_test -c "
  DO \$\$ DECLARE t text; BEGIN
    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
      EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', t);
    END LOOP;
  END \$\$"

if out=$(run test/rls.spec.ts 2>&1); then echo "FAIL: rls.spec.ts did not notice that RLS is off"; exit 1; fi
grep -E '^ +×|Tests ' <<<"$out"
{ run test/tenant-isolation.spec.ts test/appointments-booking.spec.ts && run test/doctors.spec.ts test/scheduling.spec.ts -t "other clinics|within their clinic|across clinics"; } >/dev/null || { echo "FAIL: the application layer does not hold by itself"; exit 1; }
echo "OK: rls.spec.ts fails without RLS; the application layer still isolates clinics."

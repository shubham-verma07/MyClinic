#!/usr/bin/env bash
# Every check that needs no browser, in parallel. scripts/e2e.sh and scripts/infra-check.sh
# build the whole stack and run separately.
set -uo pipefail
cd "$(dirname "$0")/.."
logs=$(mktemp -d); trap 'rm -rf "${logs:?}"' EXIT
declare -A pids
start() { local name=$1; shift; "$@" >"$logs/$name" 2>&1 & pids[$name]=$!; }
in_dir() { (cd "$1" && shift && "$@"); }

(cd backend && npx prisma generate >/dev/null 2>&1) || exit 1
start backend-static in_dir backend sh -c 'npm run -s typecheck && npm run -s lint && npm audit --audit-level=high'
start backend-unit   in_dir backend npm test
start frontend       in_dir frontend sh -c 'npx tsc -b && npm run -s lint && npm test && npm audit --audit-level=high'
start migrations     ./scripts/migration-check.sh
# One database: the mutation check comes after the integration suite, which it would disturb
start integration    sh -c 'docker compose -f docker-compose.test.yml down >/dev/null 2>&1; docker compose -f docker-compose.test.yml up -d --wait >/dev/null 2>&1 &&
                            (cd backend && npm run test:integration) && ./scripts/rls-mutation-check.sh'
failed=0
for name in "${!pids[@]}"; do
  if wait "${pids[$name]}"; then echo "ok    $name $(grep -E '^ +Tests ' "$logs/$name" | head -1 | sed 's/^ *//')"
  else echo "FAIL  $name"; tail -40 "$logs/$name"; failed=1; fi
done
exit $failed

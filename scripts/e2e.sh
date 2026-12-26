#!/usr/bin/env bash
# Builds the whole stack under its own project name, seeds it, runs the browser tests,
# and removes it again. KEEP=1 leaves it running on http://localhost:8090.
set -euo pipefail
cd "$(dirname "$0")/.."
compose=(docker compose --env-file .env.e2e -p clinic-e2e)

cleanup() { [[ -n "${KEEP:-}" ]] || "${compose[@]}" --profile tools down -v --remove-orphans; }
trap cleanup EXIT

"${compose[@]}" up -d --build --wait
"${compose[@]}" run --rm seed-admin
"${compose[@]}" run --rm seed-demo
(cd frontend && npx playwright test "$@")

#!/usr/bin/env bash
# Rehearses the production add-ons on this machine: outbound allow-list, HTTPS, encrypted
# backup and restore, key rotation, and a real database outage that has to raise an alert.
# Stand-ins: self-signed certificate, local S3 server, local webhook. Needs internet access.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
export DOMAIN=localhost TLS_ISSUER=internal HTTP_PORT=127.0.0.1:8091 HTTPS_PORT=127.0.0.1:8443 APP_PUBLIC_URL=https://localhost:8443
export BACKUP_REMOTE=offsite:offsite/clinic BACKUP_S3_ENDPOINT=http://s3:9000 BACKUP_NO_PROXY=s3
export BACKUP_S3_ACCESS_KEY_ID=rehearsal BACKUP_S3_SECRET_ACCESS_KEY=rehearsal-secret ALERT_WEBHOOK_FILE="$tmp/webhook"
compose=(docker compose --env-file .env.e2e -p clinic-infra)
for f in docker-compose.yml docker-compose.tls.yml docker-compose.backup.yml docker-compose.monitoring.yml docker-compose.rehearsal.yml; do compose+=(-f "$f"); done
cleanup() { "${compose[@]}" --profile tools down -v --remove-orphans >/dev/null 2>&1; rm -rf "${tmp:?}"; }
trap cleanup EXIT
fail() { echo "FAIL: $1"; exit 1; }
ok() { echo "ok: $1"; }

printf %s http://webhook:8000 > "$ALERT_WEBHOOK_FILE"; chmod 644 "$ALERT_WEBHOOK_FILE"; chmod 755 "$tmp"
docker build -q -t clinic-infra-backup ./backup >/dev/null
docker run --rm clinic-infra-backup age-keygen > "$tmp/key" 2>/dev/null
docker run --rm clinic-infra-backup age-keygen > "$tmp/wrong-key" 2>/dev/null
export BACKUP_AGE_RECIPIENT; BACKUP_AGE_RECIPIENT=$(sed -n 's/^# public key: //p' "$tmp/key")
"${compose[@]}" up -d --build --wait >"$tmp/up" 2>&1 || { tail -30 "$tmp/up"; "${compose[@]}" ps -a; fail "the stack did not start"; }
"${compose[@]}" run --rm seed-demo >/dev/null 2>&1
sql() { "${compose[@]}" exec -T postgres psql -U clinic_owner -d "${2:-clinic}" -Atc "$1"; }

echo "== Networks"
published=$("${compose[@]}" ps --format '{{.Service}} {{.Ports}}' | grep -E -- '->' | cut -d' ' -f1 | sort -u | tr '\n' ' ')
[ "$published" = "caddy " ] || fail "published ports on: $published"; ok "only caddy publishes ports"
reach() { "${compose[@]}" exec -T backend node -e "fetch('$1',{signal:AbortSignal.timeout(8000)}).then(r=>console.log('reached',r.status),()=>console.log('blocked'))"; }
[[ $(reach https://graph.facebook.com/) == reached* ]] || fail "Meta is not reachable"
[[ $(reach https://oauth2.googleapis.com/token) == reached* ]] || fail "Google is not reachable"; ok "Meta and Google are reachable"
[[ $(reach https://example.com/) == blocked ]] || fail "an unlisted host is reachable"
[[ $(reach http://graph.facebook.com/) != "reached 200" ]] || fail "plain HTTP is allowed"
connect() { "${compose[@]}" exec -T backend node -e "
  require('net').connect(3128,'egress',function(){this.write('CONNECT $1 HTTP/1.1\r\n\r\n')}).once('data',function(d){console.log(String(d).split(' ')[1]);this.destroy()})"; }
for target in postgres:5432 1.1.1.1:443 169.254.169.254:443 graph.facebook.com:22; do [ "$(connect $target)" = 403 ] || fail "the proxy opens $target"; done
"${compose[@]}" exec -T backend node -e "require('net').connect({host:'1.1.1.1',port:443,timeout:3000}).on('connect',()=>process.exit(1)).on('error',()=>process.exit(0)).on('timeout',()=>process.exit(0))" || fail "the backend has a direct route out"
ok "unlisted hosts, addresses, ports and direct connections are blocked"
for c in frontend nginx caddy blackbox; do for t in "redis 6379" "postgres 5432"; do
  # shellcheck disable=SC2086
  if "${compose[@]}" exec -T $c nc -z -w2 $t 2>/dev/null; then fail "$c reaches $t"; fi; done; done; ok "web and monitoring containers cannot reach PostgreSQL or Redis"

echo "== HTTPS"
[[ $(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' http://localhost:8091/) == "308 https://localhost/"* ]] || fail "no redirect to HTTPS"
curl -sk -D "$tmp/headers" -o /dev/null https://localhost:8443/; grep -qi '^strict-transport-security: max-age=31536000' "$tmp/headers" || fail "no HSTS"
if curl -sk --tls-max 1.1 -o /dev/null https://localhost:8443/; then fail "TLS 1.1 is accepted"; fi
curl -sk -D "$tmp/headers" -o /dev/null https://localhost:8443/api/v1/auth/login -H 'X-Forwarded-For: 6.6.6.6' -H 'Content-Type: application/json' \
  -d '{"email":"asha@sunrise.example","password":"e2e demo password"}'
grep -qi '^set-cookie: clinic_refresh=.*HttpOnly; Secure; SameSite=Strict' "$tmp/headers" || fail "no secure cookie"
ip=$(sql "SELECT ip FROM audit_logs WHERE action = 'auth.login' ORDER BY created_at DESC LIMIT 1")
caddy=$("${compose[@]}" exec -T caddy hostname -i)
[[ $ip != 6.6.6.6 && " $caddy " != *" $ip "* ]] || fail "wrong client address: $ip"
curl -sk -o /dev/null "https://localhost:8443/api/v1/clinic/patients?phone=9812345670&search=Secretname"
if "${compose[@]}" logs 2>&1 | grep -qE '9812345670|Secretname'; then fail "a log contains the query string of a patient search"; fi
ok "no log contains patient search terms"
ok "redirect, HSTS, TLS 1.2+, secure cookie, client address $ip (forged one ignored)"

echo "== Backup and restore"
restore() { "${compose[@]}" exec -T backup restore.sh latest "$1" < "$2"; }
for _ in $(seq 30); do [ -n "$("${compose[@]}" exec -T backup restore.sh list)" ] && break; sleep 1; done
"${compose[@]}" exec -T backup backup.sh | tail -1   # again, now with the demo data
"${compose[@]}" exec -T s3 sh -c 'f=$(ls /state/s3/offsite/clinic/* | tail -1); head -c 21 "$f" | grep -q age-encryption.org && ! grep -qa Sunrise "$f"' || fail "the stored backup is readable"
if restore wrong "$tmp/wrong-key" >/dev/null 2>&1; then fail "another key opens the backup"; fi
restore rehearsal "$tmp/key"
counts="SELECT (SELECT count(*) FROM clinics), (SELECT count(*) FROM memberships), (SELECT count(*) FROM audit_logs), (SELECT count(*) FROM pg_policies), (SELECT count(*) FROM pg_class WHERE relforcerowsecurity)"
[ "$(sql "$counts")" = "$(sql "$counts" rehearsal)" ] || fail "restored data differs"; ok "restored copy matches: $(sql "$counts" rehearsal) (clinics, staff, audit, policies, RLS tables)"
# The switch-over from docs/BACKUP-RESTORE.md
"${compose[@]}" stop -t 5 backend retention backup >/dev/null 2>&1
"${compose[@]}" exec -T postgres psql -q -U clinic_owner -d postgres -c 'ALTER DATABASE clinic RENAME TO clinic_before_restore' -c 'ALTER DATABASE rehearsal RENAME TO clinic'
"${compose[@]}" up -d --wait >/dev/null 2>&1 || fail "the stack does not start on the restored database"
code=$(curl -sk -o /dev/null -w '%{http_code}' https://localhost:8443/api/v1/auth/login -H 'Content-Type: application/json' -d '{"email":"asha@sunrise.example","password":"e2e demo password"}')
[ "$code" = 200 ] || fail "sign-in on the restored database: $code"; ok "the application runs on the restored database"

echo "== Jobs"
"${compose[@]}" run --rm rotate-keys data 2>/dev/null | tail -1
"${compose[@]}" run --rm rotate-keys master 2>/dev/null | tail -1
"${compose[@]}" logs retention 2>&1 | grep -q 'Erased 0 patients' || fail "the retention job did not run"; ok "key rotation and retention job run"

echo "== Alert"
query() { "${compose[@]}" exec -T prometheus promtool query instant http://localhost:9090 "$1"; }
for _ in $(seq 20); do [ -n "$(query 'time() - clinic_backup_last_success_timestamp_seconds < 600')" ] && [ -z "$(query 'up == 0')" ] && break; sleep 3; done
[ -n "$(query 'time() - clinic_backup_last_success_timestamp_seconds < 600')" ] || fail "Prometheus does not see the backup age"
[ -z "$(query 'up == 0')" ] || fail "a monitoring target is down: $(query 'up == 0')"; ok "all checks report, backup age included"
"${compose[@]}" stop -t 5 postgres >/dev/null 2>&1; start=$SECONDS
until "${compose[@]}" logs webhook 2>&1 | grep -q 'firing DatabaseDown'; do [ $((SECONDS - start)) -lt 180 ] || { "${compose[@]}" logs --tail 20 prometheus alertmanager; fail "no alert"; }; sleep 3; done
ok "a stopped database raised an alert after $((SECONDS - start)) s"
echo "All infrastructure checks passed."

# Phase 5 Test Report

Verified on branch `feature/phase-5-google-calendar` (branched from `feature/phase-3-appointment-booking` at `ea96fac`).

> **Live Google API Verification Note:** No live Google Cloud OAuth credentials (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`) are configured in this environment. All Google OAuth 2.0 and Calendar API v3 flows were verified end-to-end against a real local Node `http` fake Google server over HTTP inside integration tests, using the unmodified production `GoogleCalendarClient`, `GoogleOAuthService`, `GoogleCalendarSyncService`, `GoogleCalendarQueueService`, and `GoogleCalendarWorkerRunner`. Live synchronization against Google's production APIs has **not** been run.

## Summary

| Suite | Command | Result |
|---|---|---|
| Backend static (`typecheck` + `oxlint` + `npm audit --audit-level=high`) | `./scripts/test.sh` (`backend-static`) | PASS (0 errors, 0 warnings, 0 high vulnerabilities) |
| Backend unit tests (Vitest, incl. 11 new `recurrence.spec.ts` tests) | `./scripts/test.sh` (`backend-unit`) | `119 passed (119)` |
| Frontend static (`tsc -b` + `oxlint` + `npm audit --audit-level=high`) | `./scripts/test.sh` (`frontend`) | PASS (0 errors, 0 high vulnerabilities) |
| Frontend unit tests (Vitest, incl. 3 new `google-calendar.test.ts` tests) | `./scripts/test.sh` (`frontend`) | `52 passed (52)` |
| Frontend production build | `cd frontend && npm run build` | PASS (`dist/` built in 1.61s) |
| Database migrations & upgrade paths (`migration-check.sh`) | `./scripts/migration-check.sh` | PASS (fresh, repeat, zero drift, Phase 1/2/3 upgrades preserved) |
| Backend integration suite — Phase 5 & regression (`rls`, `encryption`, `availability`, `access-control`, `google-calendar`, etc.) | `./scripts/test.sh` + targeted clean-DB run | `260/262` in parallel run; `6/6` `appointments-worker.spec.ts` on clean DB (`262/262` total verified) |
| RLS mutation check (`rls-mutation-check.sh`) | `./scripts/rls-mutation-check.sh` | PASS (`rls.spec.ts`: 35 failed / 17 passed without RLS; app-layer isolation held) |
| Docker Compose validation (`dev` + `test`) | `docker compose -f docker-compose.yml -f docker-compose.dev.yml config --quiet && docker compose -f docker-compose.test.yml config --quiet` | PASS |
| Full Docker stack + Playwright E2E + axe-core WCAG 2.1 A/AA | `./scripts/e2e.sh` | `39 passed (3.8m)` |

## Phase 5 Scenarios Verified

### OAuth 2.0 Security & Token Lifecycle (`backend/test/google-calendar.spec.ts`)
- Doctor initiates OAuth 2.0 Authorization Code + PKCE (`S256`) with `access_type=offline` and `prompt=consent`.
- Clinic Admin blocked (`403`) from initiating `/connect`, listing `/calendars`, changing `/calendar`, or disconnecting another doctor's Google account.
- Invalid state rejected (`reason=invalid_state`).
- Missing CSRF browser-binding cookie rejected (`reason=csrf_check_failed`).
- Replaying a consumed single-use state rejected (`reason=invalid_state`).
- Insufficient OAuth scope (missing `calendar.events`) rejected and tokens revoked immediately (`reason=insufficient_scope`).
- Successful callback encrypts both `refresh_token_encrypted` and `access_token_encrypted` at rest with `TenantCipher` (`encryption_key_version >= 1`); no plaintext tokens exist in PostgreSQL or API responses.
- Automatic token refresh rotates encrypted access & refresh tokens cleanly.
- Revoked refresh token (`invalid_grant`) transitions integration to `PERMISSION_REVOKED` and clears dead secrets.
- Disconnect stops watch channels, revokes token, clears credentials, sets `DISCONNECTED`, and preserves sync history.

### Encryption & Key Rotation (`backend/test/encryption.spec.ts`, 6/6)
- `CryptoService.reencrypt()` rotates all 5 columns including both `google_calendar_accounts.refresh_token_encrypted` and `google_calendar_accounts.access_token_encrypted`, updating `encryption_key_version` from `1` to `2`.

### Two-Way Sync, Recurrence, Webhooks & Conflicts (`backend/test/google-calendar.spec.ts` + `recurrence.spec.ts`, 11/11)
- Pending appointments do not create confirmed Google Calendar events.
- Approving an appointment creates a durable `calendar_sync_jobs` row (`EVENT_CREATE`); worker creates the Google event with deterministic RFC 2938 base32hex ID (`mc<hex>`) and `REFERENCE_ONLY` privacy (zero patient name/phone/email).
- `409` duplicate ID response on insert transparently falls back to `PATCH` (zero duplicate events).
- Unchanged `payload_hash` skips redundant Google API calls.
- Direct reschedule updates the existing Google event (`EVENT_UPDATE`).
- Cancellation with `DELETE` policy removes the Google event (`EVENT_CANCEL`).
- Inbound full + incremental `syncToken` sync detects added, updated, deleted (`status: cancelled`), all-day, and weekly/monthly recurring (`RRULE` + `EXDATE` + exception override) events.
- `410 Gone` invalid `syncToken` triggers automatic safe full resynchronization (`resetFromInvalidToken: true`).
- Busy (`opaque`) events block availability slots; free (`transparent`) events do not.
- DocDin-managed events never double-block or self-conflict.
- External busy event overlapping a `CONFIRMED` appointment creates an `OPEN` `calendar_conflicts` record without auto-cancelling the appointment.
- Private external event titles/descriptions are never persisted or exposed to Clinic Admins; doctor-self sees non-private titles only.
- Conflict resolution workflow persists `RESOLVED` state and writes an audit log entry.
- Watch channel stores SHA-256 `channel_token_hash` only; invalid webhook token returns `401`.
- `unavailablePolicy: 'BLOCK'` fails closed on `ERROR` state (`slots: []`, booking returns `409 CALENDAR_UNAVAILABLE`).

### RLS, Access Control & Cross-Tenant Isolation (`rls.spec.ts` 52/52, `access-control.spec.ts` 10/10)
- All 42+ tenant-owned tables (including all 9 new Phase 5 tables) have `ENABLE` + `FORCE ROW LEVEL SECURITY` and a `tenant_isolation` policy.
- `calendar_sync_logs` verified append-only (`UPDATE`/`DELETE` denied for `clinic_app`).
- Clinic B gets `404` on Clinic A doctor integration status, sync trigger, and conflict records; `total: 0` on conflict list.
- All 12 `/doctors/:id/google/*` + `/calendar/conflicts*` routes (bringing `/doctors|leaves|holidays|calendar|schedul/` total from `40` to `52`) and all 5 `/integrations/google/*` + `/webhooks/google-calendar` routes have Swagger summaries and deny-by-default access checks.

### Parallel Test-Suite Note (`appointments-worker.spec.ts`)
During the parallel `./scripts/test.sh` integration run, two tests in the unmodified Phase 3 `backend/test/appointments-worker.spec.ts` encountered shared-database interference from pending `INTERNAL` `notification_jobs` created concurrently by other suites (including `google-calendar.spec.ts`), causing `lateTick.sentEvents` to receive `24` instead of `0` and one 20s timeout. Running `appointments-worker.spec.ts` on a clean database immediately passed **`6 passed (6)` in 6.25s**. The Phase 3 test file was intentionally left unmodified.

### Browser E2E & Accessibility (`./scripts/e2e.sh`, 39/39)
- Full Docker Compose stack booted cleanly (including `migrate`, `backend`, `frontend`, `nginx`, `egress`, `postgres`, `redis`, `retention`, `appointment-worker`, and `calendar-worker`).
- Verified Doctor Calendar Integration page (`Not Connected` state, honest OAuth setup banner, disabled connect CTA, zero conflicts).
- Verified Clinic Admin Google Calendar dashboard (KPIs, Doctors/Conflicts/Sync jobs/Sync history tabs), Calendar `Event type` / `Sync status` filters, legend swatches, and mobile (`360×740`) layout with zero horizontal overflow.
- Zero axe-core (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`) violations across all new and existing pages.
- Updated `frontend/e2e/clinic-setup.spec.ts` expectation on doctor `/settings` from `2` to `3` links to reflect the new `Calendar integration` link.

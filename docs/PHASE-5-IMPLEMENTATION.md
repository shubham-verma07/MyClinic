# Phase 5: Google Calendar Integration & Two-Way Synchronization

Branch: `feature/phase-5-google-calendar`

## Branch Dependency & Prior Phases

- `main` (`8295356`): Phase 1 multi-tenant foundation, RLS, envelope encryption, MFA, email, patient privacy API, Phase 2 doctor management & scheduling engine, and DocDin Modern Healthcare UI redesign.
- `feature/phase-3-appointment-booking` (`ea96fac`): Phase 3 appointment booking, approval workflow, rescheduling, cancellations, patient merge, and `appointment-worker`. **Not yet merged to `main`.**
- Phase 4 (WhatsApp Business Cloud API): **Not yet implemented in this repository.** `OutboxService.enqueue` (`channel: 'WHATSAPP'`) and `WHATSAPP` skipping in `appointment-worker` are preserved untouched.
- Phase 5 (`feature/phase-5-google-calendar`) branches from `feature/phase-3-appointment-booking` (`ea96fac`).

## Sprint Status

| Sprint | Scope | Status |
|---|---|---|
| Sprint 1 | OAuth 2.0 + PKCE architecture, Prisma schema + forced-RLS migration, encrypted token storage | Complete |
| Sprint 2 | Doctor Calendar Integration settings UI, calendar listing & selection, 7 status states | Complete |
| Sprint 3 | Outbound MyClinic → Google Calendar sync (`EVENT_CREATE`, `EVENT_UPDATE`, `EVENT_CANCEL`) | Complete |
| Sprint 4 | Inbound Google Calendar → MyClinic sync, `syncToken`, `410 Gone` recovery, watch webhooks, busy periods | Complete |
| Sprint 5 | Availability engine external busy blocking, stale/unavailable policy, conflict detection & resolution UI | Complete |
| Sprint 6 | BullMQ + Redis workers, exponential backoff, DLQ, reconciliation scheduler, watch renewal, token refresh | Complete |
| Sprint 7 | Clinic Admin Google Calendar dashboard, calendar overlays & filters, full Swagger API | Complete |
| Sprint 8 | Security & RLS checks, unit/integration/E2E tests, browser screenshots, documentation & final report | In verification |

## Architecture Overview

| Path | Contents |
|---|---|
| `backend/prisma/migrations/20261230000000_google_calendar_integration` | Extends `google_calendar_accounts` & `IntegrationStatus`, adds 9 forced-RLS tables, partial unique indexes, CHECK constraints, `app.lookup_google_watch_channel`, `clinic_app` grants |
| `backend/src/modules/google-calendar/recurrence.ts` | Pure deterministic RFC 2938 base32hex IDs (`mc<hex>`), privacy-controlled event formatter, DST-safe all-day/timed parsing, bounded `RRULE`/`EXDATE`/`RDATE`/exception expansion, error redaction |
| `backend/src/modules/google-calendar/google-calendar.client.ts` | Real Google OAuth 2.0 & Calendar API v3 REST client via native `fetch` (egress-proxy compatible, timeout bounded, error classification) |
| `backend/src/modules/google-calendar/google-oauth.service.ts` | Authorization Code + PKCE (`S256`), single-use Redis state (`GETDEL`), `HttpOnly; SameSite=Lax` CSRF cookie binding, minimal scope check, `TenantCipher` encryption, auto-refresh, revocation & disconnect |
| `backend/src/modules/google-calendar/google-calendar-sync.service.ts` | Outbound create/update/cancel with payload hashing & `409` idempotency, inbound `syncToken` incremental sync + `410 Gone` full resync, watch channels & webhook verification, conflict detection |
| `backend/src/modules/google-calendar/google-calendar.queue.ts` | Durable Postgres `calendar_sync_jobs` ledger + BullMQ producers (`google-calendar-outbound`, `google-calendar-sync`, `google-calendar-dlq`) + sweeper |
| `backend/src/modules/google-calendar/google-calendar.worker.ts` | BullMQ workers (concurrency + quota-aware rate limits, exponential backoff, DLQ forwarding, unrecoverable auth classification) + periodic scheduler tick |
| `backend/src/modules/google-calendar/google-calendar.service.ts` | Status, calendar selection, settings, conflict CRUD/resolution, Clinic Admin overview/jobs/sync-logs with strict privacy filtering |
| `backend/src/modules/google-calendar/google-calendar.controller.ts` | REST endpoints (`/doctors/:id/google/*`, `/integrations/google/*`, `/webhooks/google-calendar`, `/calendar/conflicts/*`), Swagger docs, RBAC & ownership guards |
| `backend/src/scripts/calendar-worker.ts` | Standalone `calendar-worker` Docker Compose service with graceful `SIGINT`/`SIGTERM` shutdown |
| `backend/src/modules/scheduling/{engine,rules,availability.service,calendar.service}.ts` | External busy slot blocking, stale/unavailable sync health metadata, privacy-preserving calendar overlays & conflict markers |
| `frontend/src/pages/clinic/google-calendar-settings.tsx` | Doctor Dashboard → Settings → Calendar Integration |
| `frontend/src/pages/clinic/google-calendar-admin.tsx` | Clinic Admin → Integrations → Google Calendar |
| `frontend/src/pages/clinic/calendar.tsx` | External busy blocks, red conflict outlines, Event type & Sync status filters, Day dialog overlays |

## Database Schema Changes

Existing table extended (no duplicate table created):
- `google_calendar_accounts`: added `google_account_sub`, `calendar_name`, `calendar_timezone`, `access_token_encrypted`, `access_token_expires_at`, `encryption_key_version`, `granted_scopes`, `auto_sync_enabled`, `event_privacy_mode`, `cancel_policy`, `unavailable_policy`, `last_sync_at`, `last_sync_error`, `last_sync_error_code`, `connected_at`, `disconnected_at`, `revoked_at`.
- `IntegrationStatus`: added `CONNECTING`, `SYNCING`, `AUTH_EXPIRED`, `PERMISSION_REVOKED`.

New tenant-owned tables (every table has `tenant_id`, composite `(tenant_id, id)` foreign keys, `ENABLE` + `FORCE ROW LEVEL SECURITY`, and `tenant_isolation` policy):
1. `google_calendar_selections` (`SELECT, INSERT, UPDATE, DELETE` — partial unique index enforces 1 selected calendar per integration)
2. `calendar_events` (`SELECT, INSERT, UPDATE` — outbound appointment ↔ Google event mapping)
3. `external_calendar_events` (`SELECT, INSERT, UPDATE` — minimal inbound event metadata, no descriptions/attendees)
4. `external_calendar_busy_periods` (`SELECT, INSERT, UPDATE, DELETE` — normalized UTC half-open busy intervals)
5. `calendar_sync_states` (`SELECT, INSERT, UPDATE` — persisted `sync_token` & failure counters)
6. `calendar_watch_channels` (`SELECT, INSERT, UPDATE, DELETE` — SHA-256 `channel_token_hash` only)
7. `calendar_sync_jobs` (`SELECT, INSERT, UPDATE` — durable job ledger backing BullMQ & DLQ)
8. `calendar_conflicts` (`SELECT, INSERT, UPDATE` — partial unique index prevents duplicate `OPEN` conflicts)
9. `calendar_sync_logs` (`SELECT, INSERT` — append-only operational audit trail)

## API Endpoints (`/api/v1`)

| Method & Path | Access | Purpose |
|---|---|---|
| `GET /doctors/:id/google/connect` | Doctor self (`schedule:request`) | Start OAuth 2.0 + PKCE flow; sets CSRF binding cookie |
| `GET /integrations/google/callback` | Public (state + cookie validated) | Complete OAuth callback, store encrypted tokens, queue initial sync |
| `GET /doctors/:id/google/status` | Doctor self or Clinic Admin (`doctor:manage`) | Connection status without tokens or private data |
| `DELETE /doctors/:id/google` | Doctor self (`schedule:request`) | Stop watch, revoke token, clear credentials, purge future busy periods |
| `GET /doctors/:id/google/calendars` | Doctor self (`schedule:request`) | List primary & authorized secondary calendars |
| `PUT /doctors/:id/google/calendar` | Doctor self (`schedule:request`) | Select calendar and policies; triggers full reconcile & watch renewal |
| `PATCH /doctors/:id/google/settings` | Doctor self (`schedule:request`) | Update `autoSyncEnabled`, privacy, cancel, and unavailable policies |
| `POST /doctors/:id/google/sync` | Doctor self or Clinic Admin (`doctor:manage`) | Queue incremental (or `?full=true`) sync (`202 Accepted`) |
| `GET /doctors/:id/google/sync-status` | Doctor self or Clinic Admin (`doctor:manage`) | Sync cursors, watch health, job counts, sanitized recent logs |
| `POST /webhooks/google-calendar` | Public (rate-limited + token hash verified) | Receive Google push ping and queue incremental sync |
| `GET /calendar/conflicts` | Clinic staff (`doctor:read`, scoped) | List calendar conflicts (no private titles) |
| `GET /calendar/conflicts/:id` | Clinic staff (`doctor:read`, scoped) | View single calendar conflict |
| `POST /calendar/conflicts/:id/resolve` | Doctor self, approver, or Clinic Admin | Mark conflict `RESOLVED` with optional note |
| `POST /calendar/conflicts/:id/dismiss` | Doctor self, approver, or Clinic Admin | Mark conflict `DISMISSED` with optional note |
| `GET /integrations/google/overview` | Clinic Admin (`doctor:manage`) | Dashboard KPIs, doctor connection matrix, recent sanitized logs |
| `GET /integrations/google/sync-logs` | Clinic Admin (`doctor:manage`) | Paginated sanitized sync audit log |
| `GET /integrations/google/jobs` | Clinic Admin (`doctor:manage`) | Paginated background job history |

## Redis & BullMQ Change

`docker-compose.yml` configures Redis with `--maxmemory 256mb --maxmemory-policy noeviction` so BullMQ queue keys are never evicted under memory pressure. A dedicated `calendar-worker` container executes `npm run calendar:worker` on `[data, egress]` networks using the existing `egress` allow-list (`oauth2.googleapis.com` and `www.googleapis.com` were already allow-listed).

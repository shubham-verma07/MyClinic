# DocDin — Clinic Token & Live Queue Management Implementation Report

Date: 2026-12-30  
Branch: `feature/docdin-frontend-transformation`  
Migration: `20270111000000_clinic_token_live_queue_module` (20 total migrations applied)

## 1. Overview

Implemented the Clinic Token & Live Queue Management module directly inside the existing DocDin multi-tenant architecture, **extending** the existing Phase B `queue_entries`, `queue_sequences`, `patient_check_ins`, `CheckInQueueService`, `WalkInService`, `QueueEventsService`, and `AvailabilityService` — with zero duplicate booking/scheduling engines and zero weak standalone PIN auth.

Companion plan: [TOKEN_QUEUE_IMPLEMENTATION_PLAN.md](file:///home/essence/Documents/clinic_automation/docs/TOKEN_QUEUE_IMPLEMENTATION_PLAN.md)

## 2. Database Migrations & Security

Additive migration: [migration.sql](file:///home/essence/Documents/clinic_automation/backend/prisma/migrations/20270111000000_clinic_token_live_queue_module/migration.sql)

- **Enum extension**: added `SKIPPED` to `QueueStatus`, plus `QueueResetPolicy` (`DAILY` / `NEVER`), `QueueSessionStatus` (`OPEN` / `PAUSED` / `CLOSED`), and `TvDisplayTheme` (`CLINICAL_DARK` / `CLINICAL_LIGHT`).
- **Extended `queue_entries`**: added `token_code` (backfilled for existing rows), `public_token_hash` (unique SHA-256 of CSPRNG patient tracking token), `status_note`, `manual_order_offset`, `consultation_room`, `recall_count`, `last_recalled_at`, `skipped_at`, `cancelled_at`, `no_show_at`.
- **New forced-RLS tenant-isolated tables** (all verified live in `clinic-postgres-1` with `relrowsecurity = t`, `relforcerowsecurity = t`, composite `(tenant_id, ...)` foreign keys, `CHECK` constraints, and `clinic_app` grants):
  - `queue_configs`
  - `queue_doctor_rooms`
  - `queue_sessions`
  - `queue_token_history`
  - `queue_display_tokens`
- **Narrow `SECURITY DEFINER` token lookups** (explicitly `REVOKE ALL ... FROM PUBLIC; GRANT EXECUTE ... TO clinic_app`, verified live with `prosecdef = t`):
  - `app.lookup_queue_tracking_token(char(64))`
  - `app.lookup_queue_display_token(char(64))`
- **Numbering & timezone safety**: `queue_sequences.date_key` uses clinic-timezone `YYYYMMDD` when `resetPolicy = 'DAILY'`, or `'ALLDAYS1'` when `resetPolicy = 'NEVER'`, while `queue_entries.date_key` always records clinic-timezone `YYYYMMDD` so daily views, TV boards, and Aaj Ka Hisaab stay partitioned accurately by day.
- **Appointment completion safety**: `sync_appointment_on_complete` in `queue_configs` defaults to `true` to preserve existing Phase B behavior verified by `phase-b-operations.spec.ts`; Clinic Admins can set it to `false` in Queue Settings so completing a queue token leaves the appointment `CONFIRMED`.

## 3. API Endpoints & RBAC

| Method & Path | Access | Purpose |
| --- | --- | --- |
| `GET /api/v1/patient-queue` | `appointment:read` | Daily queue list with `tokenCode`, room, session status, search, status/priority/branch/doctor filters, and labeled wait estimates |
| `GET /api/v1/patient-queue/stream` | `appointment:read` | Tenant-scoped SSE stream |
| `GET /api/v1/patient-queue/summary` | `appointment:read` | **Aaj Ka Hisaab** real DB daily aggregation (totals, avg wait/consult, doctor-wise, branch-wise, hourly volume) |
| `GET /api/v1/patient-queue/eligible-appointments` | `appointment:read` | Confirmed appointments without an active token |
| `GET /api/v1/patient-queue/:id/history` | `appointment:read` | Immutable token audit history |
| `POST /api/v1/patient-queue/call-next` | `appointment:manage` or `appointment:approve` | Atomic `FOR UPDATE SKIP LOCKED` next-token call respecting priority + manual order offset + arrival time |
| `POST /api/v1/patient-queue/:id/{call,recall,start-consultation,complete,skip,cancel,no-show,return-to-waiting}` | `appointment:manage` or `appointment:approve` | Full queue lifecycle transitions with optimistic locking and audit logging |
| `POST /api/v1/patient-queue/:id/priority` | `appointment:manage` | Priority update with audit reason (preserves `arrivalAt`) |
| `POST /api/v1/patient-queue/:id/reorder` | `appointment:manage` | Manual order offset adjustment with required audit reason (preserves `arrivalAt`) |
| `POST /api/v1/patient-queue/:id/tracking-link` | `appointment:manage` | Issue/rotate CSPRNG Mera Number patient tracking token (SHA-256 stored) |
| `GET /api/v1/queue/settings` | `clinic:read` | Effective queue config, branch overrides, doctor room configs, clinic timezone, and TV display tokens (no hashes) |
| `PUT /api/v1/queue/settings` | `clinic:update` | Update clinic/branch queue settings & doctor rooms |
| `POST /api/v1/queue/sessions/status` | `appointment:manage` or `appointment:approve` | Set daily doctor queue session to `OPEN`, `PAUSED`, or `CLOSED` |
| `POST /api/v1/queue/display-tokens` | `clinic:update` | Create revocable CSPRNG TV display token (raw token returned once) |
| `DELETE /api/v1/queue/display-tokens/:id` | `clinic:update` | Revoke TV display token immediately |
| `GET /api/v1/public/queue/track/:token` | `@Public()` | Patient **Mera Number** snapshot (opaque token, zero phone/notes/medical info) |
| `GET /api/v1/public/queue/track/:token/stream` | `@Public()` | Token-scoped public SSE stream |
| `GET /api/v1/public/queue/display/:token` | `@Public()` | **TV Display** snapshot (revocable token, zero patient names/phones/appointment numbers/medical info) |
| `GET /api/v1/public/queue/display/:token/stream` | `@Public()` | Display-scoped public SSE stream |

Nginx SSE config ([nginx.conf](file:///home/essence/Documents/clinic_automation/nginx/nginx.conf)) adds `proxy_buffering off`, `proxy_cache off`, and `proxy_read_timeout 3600s` for queue stream endpoints.

## 4. Five Frontend Views

| View | Route | File |
| --- | --- | --- |
| A. Patient — Mera Number | `/q/:token` | [patient-queue-tracker.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/public/patient-queue-tracker.tsx) |
| B. Reception — Token & Live Queue | `/c/:clinicId/queue` | [patient-queue.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/patient-queue.tsx) |
| C. TV — Full-Screen Queue Display | `/tv/:token` | [queue-tv-display.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/public/queue-tv-display.tsx) |
| D. Aaj Ka Hisaab — Daily Summary | `/c/:clinicId/queue/summary` | [queue-summary.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/queue-summary.tsx) |
| E. Queue Settings | `/c/:clinicId/settings/queue` | [queue-settings.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/queue-settings.tsx) |

Shared SSE/polling hook & types: [queue.ts](file:///home/essence/Documents/clinic_automation/frontend/src/lib/queue.ts)

## 5. Files Created & Modified

### Backend
- New: [migration.sql](file:///home/essence/Documents/clinic_automation/backend/prisma/migrations/20270111000000_clinic_token_live_queue_module/migration.sql)
- New: [queue-wait-estimator.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/queue-wait-estimator.ts)
- New: [queue-wait-estimator.spec.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/queue-wait-estimator.spec.ts)
- New: [queue-config.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/queue-config.service.ts)
- New: [queue-views.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/queue-views.service.ts)
- New: [token-queue.controller.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/token-queue.controller.ts)
- New: [token-queue.spec.ts](file:///home/essence/Documents/clinic_automation/backend/test/token-queue.spec.ts)
- Modified: [schema.prisma](file:///home/essence/Documents/clinic_automation/backend/prisma/schema.prisma), [check-in-queue.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/check-in-queue.service.ts), [operations.controller.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/operations.controller.ts), [operations.dto.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/operations.dto.ts), [operations.module.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/operations.module.ts), [queue-events.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/queue-events.service.ts), [no-show.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/no-show.service.ts), [audit.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/audit/audit.service.ts), [appointments.module.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/appointments/appointments.module.ts), [appointments-lifecycle.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/appointments/appointments-lifecycle.service.ts), [rls.spec.ts](file:///home/essence/Documents/clinic_automation/backend/test/rls.spec.ts), [access-control.spec.ts](file:///home/essence/Documents/clinic_automation/backend/test/access-control.spec.ts)

### Frontend & Infra
- New: [queue.ts](file:///home/essence/Documents/clinic_automation/frontend/src/lib/queue.ts), [queue.test.ts](file:///home/essence/Documents/clinic_automation/frontend/src/lib/queue.test.ts), [patient-queue-tracker.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/public/patient-queue-tracker.tsx), [queue-tv-display.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/public/queue-tv-display.tsx), [queue-summary.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/queue-summary.tsx), [queue-settings.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/queue-settings.tsx), [token-queue.spec.ts](file:///home/essence/Documents/clinic_automation/frontend/e2e/token-queue.spec.ts)
- Modified: [patient-queue.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/patient-queue.tsx), [app.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/app.tsx), [shell.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/components/shell.tsx), [settings.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/settings.tsx), [nginx.conf](file:///home/essence/Documents/clinic_automation/nginx/nginx.conf)

### Docs
- [TOKEN_QUEUE_IMPLEMENTATION_PLAN.md](file:///home/essence/Documents/clinic_automation/docs/TOKEN_QUEUE_IMPLEMENTATION_PLAN.md)
- [TOKEN_QUEUE_IMPLEMENTATION_REPORT.md](file:///home/essence/Documents/clinic_automation/docs/TOKEN_QUEUE_IMPLEMENTATION_REPORT.md)

## 6. Verification Results

### Static checks, unit tests, and builds
- Backend `typecheck`: **0 errors**
- Backend `oxlint`: **0 warnings, 0 errors** (217 files)
- Backend unit tests (`vitest --project unit`): **15/15 files, 155/155 tests passed** (includes 5 new `queue-wait-estimator.spec.ts` tests)
- Backend `nest build`: **PASS**
- Frontend `tsc -b`, `oxlint`, unit tests (`10/10` files, `57/57` tests including 2 new `queue.test.ts` tests), and `vite build`: **PASS** (3547 modules transformed inside Docker)

### Integration tests (`docker-compose.test.yml`, torn down cleanly)
**7/7 suites, 106/106 tests passed**:
- `test/rls.spec.ts`: **53/53** (includes all 5 new tables)
- `test/access-control.spec.ts`: **11/11** (includes all new private & public routes)
- `test/token-queue.spec.ts`: **4/4** (concurrent generation, prefix/resetPolicy `NEVER`, duplicate guard, `SKIPPED`/`RE-CALL`/`REORDER`/`CANCELLED`/`NO_SHOW`, `syncAppointmentOnComplete=false`, history, SSE events, daily summary, public Mera Number/TV zero-PII & revocation, RBAC & cross-tenant isolation)
- `test/phase-b-operations.spec.ts`: **4/4**
- `test/phase-c-automation.spec.ts`: **5/5**
- `test/appointments-booking.spec.ts`: **11/11**
- `test/appointments-workflow.spec.ts`: **18/18**

### Multi-context Playwright E2E (`./scripts/e2e.sh e2e/token-queue.spec.ts`, isolated `clinic-e2e` stack on port `8090`, torn down cleanly)
**1/1 test passed (25.1s)** across 4 separate browser contexts (`admin`, `reception`, `patient` `390×844`, `tv` `1600×900`):
- Unauthorized access verified: receptionist `403` on `PUT /queue/settings` and `POST /queue/display-tokens`; guessed `/public/queue/track/T-001` → `404`; receptionist Queue Settings UI hides `Save settings`.
- Admin updated prefix (`OPD`), assigned room (`Room 102`), and minted a revocable TV display token.
- Reception created `OPD-001` and `OPD-002`, called/started/completed `OPD-001`, then called/started `OPD-002`.
- **Automatic live update verified without manual reload**: Patient Mera Number switched from `Waiting in queue` (`1 ahead`, `12 min – 19 min` labeled `Estimate`) to `Consultation in progress` (`0 ahead`, `Live` SSE); TV Display switched `Now Serving` from `Waiting for next call` to `OPD-002` with `Room 102` and `Dr. Asha Kulkarni` (`Live` SSE, updated from `05:37:52 pm` to `05:37:54 pm`).
- **Zero PII verified** in TV Display DOM and zero other-patient PII in Patient Mera Number DOM.
- **Aaj Ka Hisaab** rendered real counts (`Total tokens: 2`, `Completed: 1`, `2 walk-in · 0 booked`, `Avg consult 1 min`, hourly chart, doctor-wise & branch-wise tables).
- **axe-core WCAG 2.1 A/AA audits passed** with zero violations on all 5 views.
- Zero uncaught `pageerror` exceptions.

### Visual inspection polish fixes applied after viewing screenshots
1. Added `end: true` on `/queue` nav item in [shell.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/components/shell.tsx#L460) so `Patient queue` and `Aaj Ka Hisaab` are no longer both highlighted active on `/queue/summary`.
2. Added `maxBarSize={64}` on the hourly bar chart in [queue-summary.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/queue-summary.tsx#L103).
3. Avoided duplicate `"Room: Room 102"` wording on [patient-queue-tracker.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/public/patient-queue-tracker.tsx#L268-L271).
4. Balanced single-doctor desk width (`max-w-4xl` when 1 doctor, `xl:grid-cols-2` when 2+) in [patient-queue.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/patient-queue.tsx#L393-L396).

### Live Local Deployment Smoke Checks
- `clinic-migrate-1`: applied `20270111000000_clinic_token_live_queue_module` (20 total migrations); `clinic_app` role provisioned.
- `clinic-nginx-1`: `nginx -t` OK and reloaded with SSE unbuffered location block.
- `GET /api/v1/health/ready` → `200` (`{"status":"ok","database":"up","redis":"up"}`); `GET /` → `200`.
- Unauthenticated `401` on `/patient-queue`, `/patient-queue/summary`, `/patient-queue/eligible-appointments`, `/queue/settings`.
- Invalid public tokens return `404` (`/public/queue/track/T-001`, `/public/queue/display/invalid`).
- `clinic-openwa-gateway-1` (`Up 9 hours (healthy)`) and `myclinic-openwa-staging-myclinic-openwa-custom-1` (`Up 3 hours (healthy)`) remained untouched.

## 7. Remaining Limitations

- **Reception SSE transport**: native `EventSource` cannot send the in-memory `Authorization: Bearer` header, so the authenticated Reception view honestly displays `Polling (5s)` and refreshes every 5 seconds. Public Patient **Mera Number** and **TV Display** streams authenticate via opaque path token and ran over live SSE (`Live` indicator verified). Upgrading Reception to a `fetch()`-based SSE stream with `Authorization` + `X-Clinic-Id` headers is a clean follow-up.
- **Multi-replica pub/sub**: `QueueEventsService` uses an in-process `EventEmitter`; behind multiple backend replicas, SSE events should be fanned out via Redis pub/sub (5s polling fallback already covers multi-replica setups today).
- **Audio announcements**: optional Web Audio chime + `speechSynthesis` is disabled by default (`tvAudioEnabled = false`) and requires a manual click on the TV device to satisfy browser autoplay rules.
- **Live demo login password**: seeded accounts on the local `clinic_automation` database did not match `.env`'s `DEMO_PASSWORD`, so full browser E2E verification was executed against an isolated throwaway `clinic-e2e` stack (leaving the live local database completely untouched).
- **Post-polish E2E screenshot recapture**: the 4 small UI polish fixes above were verified with `typecheck`, `lint`, unit tests, and Docker `frontend` rebuild/redeploy; Playwright was not re-run a second time for those 4 cosmetic tweaks.

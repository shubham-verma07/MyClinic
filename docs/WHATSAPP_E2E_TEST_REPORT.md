# WhatsApp Interactive Booking & Lifecycle Notifications — Verification Report

Date: 2026-12-30  
Branch: `feature/docdin-frontend-transformation`  
Base commit: `3655eb6`

## Summary

| Verification Layer | Status | Actual Result |
|---|---|---|
| Database migration (`20270106000000_whatsapp_interactive_and_lifecycle_diff`) | PASS | Applied to live `clinic` DB (`clinic-migrate-1` Exited 0, 15 migrations deployed, no pending migrations) |
| Live DB legacy `WHATSAPP` `DRAFT` template refresh | PASS | 6 unmodified default `DRAFT` rows (`appointment_confirmed`, `appointment_rescheduled`, `appointment_cancelled` in `en` and `hi`) updated for `sunrise-family` with MD5 guards (`UPDATE 1` × 6) |
| Backend `typecheck` / `lint` / `build` | PASS | `tsc --noEmit` 0 errors; `oxlint src test` 0 warnings, 0 errors (192 files); `nest build` clean |
| Backend unit tests | PASS | 14/14 test files, 149/149 tests passed (including 12 tests in `openwa.unit.spec.ts`) |
| Backend integration tests (WhatsApp, appointments, notifications) | PASS | 8/8 test files, 53/53 tests passed |
| Backend integration tests (RLS, isolation, RBAC, scheduling, GCal, worker, availability, privacy) | PASS (after RBAC update) | 8/8 test files, 134/134 tests passed (see note below on `access-control.spec.ts`) |
| Frontend `typecheck` / `lint` / `unit` / `build` | PASS | `tsc -b` 0 errors; `oxlint` 0 errors (32 pre-existing warnings); 9/9 test files, 55/55 tests passed; Vite build succeeded in 1.01s |
| Docker Compose local deployment (`127.0.0.1:8080`) | PASS | 12/12 containers healthy; `GET /api/v1/health/ready` returned `{"status":"ok","database":"up","redis":"up"}`; `/` and `/login` returned HTTP 200 |
| Isolated Playwright E2E suite (`clinic-e2e` on `localhost:8090`) | 9/10 PASS | 7/7 `appointments.spec.ts` passed; 2/3 `notifications.spec.ts` passed; 1 pre-existing stale assertion in `notifications.spec.ts:40` (expects `'WhatsApp Cloud API'`, UI shows `'WhatsApp Provider'`) |
| Visual & interactive UI verification (Playwright + axe-core) | PASS | Verified Notifications rules/templates, Scheduling rules dialog, Appointment detail (`Created by`, `Last modified by`, `Notification history`, live `Retry` click `FAILED → QUEUED`), and Reschedule dialog (`Doctor` reassignment select); 0 WCAG 2.0/2.1 A/AA axe violations across inspected pages |
| Live WhatsApp handset delivery | NOT RUN | No safe synthetic WhatsApp test handset was available; live `sunrise-family` `openwa` session was not messaged to avoid contacting real phones |

## Detailed Test Results

### 1. Backend Unit Tests (14/14 files, 149/149 tests)

Run before the final single-line RBAC hardening in `notifications.service.ts` (followed by `typecheck`, `lint`, `build`, and integration verification after that edit):

- `src/modules/whatsapp/providers/openwa/openwa.unit.spec.ts` — 12 tests covering `OpenWaProvider` text fallback (`interactiveButtons: false, interactiveList: false, polls: true`), zero `sendPoll()` calls, inbound `selectedOptionId` parsing across OpenWA/Baileys payload variants, and `formatInteractiveFallbackText()`.
- All other 13 backend unit test files passed (149/149 total).

### 2. Backend Integration Tests (Mocked OpenWA / Meta Cloud API / Local KMS / Mailpit)

First run (8 files, 53/53 passed):

- `test/patient-whatsapp-crm.spec.ts` (2 tests)
- `test/whatsapp.spec.ts` (4 tests) — Meta mock Graph server asserts native `type: 'interactive'` button/list payloads
- `test/openwa.spec.ts` (4 tests) — OpenWA webhook end-to-end flow with zero polls
- `test/whatsapp-automation-bilingual.spec.ts` (2 tests) — asserts `sendPollCalls === 0`, Hindi and English selection, main menu, branch/doctor/date/slot pagination, `Change time` preserving `patientName`, double-tap idempotency, legacy `poll.vote` migration, doctor reassignment, time change, `requireCancelReason` enforcement, terminal status blocking cancel, real reception contact phone numbers, auto/manual retry, RBAC, patient ownership, cross-tenant isolation, and no phone number leaks
- `test/notifications.spec.ts` (3 tests)
- `test/appointments-booking.spec.ts` (11 tests)
- `test/appointments-concurrency.spec.ts` (9 tests)
- `test/appointments-workflow.spec.ts` (18 tests)

Regression & security suite (8 files, 134/134 passed after RBAC test update):

- `test/rls.spec.ts` (53 tests)
- `test/tenant-isolation.spec.ts` (11 tests)
- `test/privacy.spec.ts` (14 tests)
- `test/google-calendar.spec.ts` (3 tests)
- `test/availability.spec.ts` (17 tests)
- `test/scheduling.spec.ts` (19 tests)
- `test/appointments-worker.spec.ts` (6 tests)
- `test/access-control.spec.ts` (11 tests) — initial run flagged `POST /notification-deliveries/:id/retry` returning `404` instead of `403` for `RECEPTIONIST` because `appointment:manage` now intentionally grants retry access for appointments in assigned branches. Hardened `NotificationsService.retryDelivery()` to reject non-appointment deliveries for callers without `clinic:update`, and added `'post /notification-deliveries/{id}/retry'` to `RECEPTION_WRITABLE` in `access-control.spec.ts`. Re-run of `access-control.spec.ts` (11/11), `notifications.spec.ts` (3/3), and `whatsapp-automation-bilingual.spec.ts` (2/2) passed (3/3 files, 16/16 tests).

### 3. Production Bugs Caught & Fixed During Verification

1. **Booking idempotency key length overflow (`VARCHAR(128)`):** Raw `wa-book:<uuid>:<uuid>:<uuid>:<iso>` keys were 143 chars and caused booking transactions to fail. Replaced with SHA-256 compact keys (`wa-book:<32-hex>`, `wa-resched:<32-hex>`, `wa-cancel:<32-hex>`, ≤ 43 chars).
2. **`Change time` dropped new patient name:** Returning from `CONFIRM` to `SELECT_SLOT` for an existing conversation cleared `data.patientName` and re-prompted for the patient's name. Preserved `context.patient?.fullName ?? data.patientName`.
3. **Reschedule lock ordering:** Fixed `lockAndRead()` in `appointments-lifecycle.service.ts` to lock both current and target `doctorProfileId` in deterministic sorted UUID order before `SELECT ... FROM appointments FOR UPDATE`.
4. **Outbox privacy invariant:** Removed free-text `reason` from `notification_jobs.payload`; `AutomationService.deliverById()` now reads `reason` from `appointment_status_logs` via `metadata.statusLogId`.
5. **Retry authorization hardening:** Restricted callers holding `appointment:manage` (without `clinic:update`) strictly to appointment-linked deliveries within their assigned branches.

### 4. Browser & Visual E2E Verification (`clinic-e2e` on `localhost:8090`)

- Ran `KEEP=1 ./scripts/e2e.sh e2e/notifications.spec.ts e2e/appointments.spec.ts` on an isolated Compose stack (`clinic-e2e`, torn down after verification).
  - **Passed (9/10):** All 7 tests in `e2e/appointments.spec.ts` (booking, phone masking/decryption, approve/reject/suggest alternative/reschedule/cancel with reason, duplicate-phone merge, mobile & desktop axe-core checks) and 2/3 tests in `e2e/notifications.spec.ts` (360px mobile overflow/axe check, doctor notification center RBAC).
  - **Failed (1/10 — pre-existing stale test):** `e2e/notifications.spec.ts:40` expects `'WhatsApp Cloud API'`, while the Providers card displays `'WhatsApp Provider'` (changed prior to this task for multi-provider OpenWA support).
- Additional Playwright + axe-core visual check on `clinic-e2e`:
  - **Notifications & automation (`/settings/notifications`):** Verified all 20 automation rules including `Appointment request submitted`, `Appointment date changed`, `Appointment time changed`, `Doctor changed`, `Branch changed`, and `Appointment status changed`, plus EN/HI WhatsApp templates (`0` axe violations). Pre-existing visual note: on the Templates tab at 1280px width, the rightmost Actions column scrolls horizontally inside the table container.
  - **Scheduling rules dialog (`/doctors`):** Verified `Require a cancellation reason on WhatsApp self-service` checkbox renders cleanly.
  - **Appointment detail (`/appointments/:id`):** Verified `Created by`, `Last modified by` with timestamp, `Notification history` with masked recipient (`••••0000`), channel, language badge (`HI`/`EN`), error reason, and live **Retry** button on a synthetic `FAILED` delivery (clicking **Retry** showed toast `"Notification re-queued for retry"` and moved status from `Failed (3/3)` to `Queued (3/4)`; `0` axe violations).
  - **Reschedule dialog:** Verified `Branch`, optional `Doctor` reassignment selector, `Date`, and live available time slots render cleanly.
  - **WhatsApp settings (`/integrations/whatsapp`):** Verified `"Interactive polls"` label is absent and `0` axe violations. Because `.env.e2e` leaves `WHATSAPP_PROVIDER` unset (`none`), the OpenWA-specific `AutomationPanel` (`Interactive booking menus` + `Reminder lead time (minutes)`) was not rendered in the `clinic-e2e` screenshot; it was verified via `tsc -b`, `oxlint`, Vitest, and Vite production build.
  - Console errors observed during scripted login flow: single expected `401` on the initial unauthenticated session probe before signing in.

## Live Environment Findings & Remaining Limitations

1. **OpenWA v0.42.1 gateway limitation:** Running `ghcr.io/rmyndharis/openwa:0.42.1` (`baileys`) exposes no outbound button/list/interactive REST endpoints (`send-buttons`, `send-list`, `send-interactive`). `OpenWaProvider` therefore uses clean numbered plain-text WhatsApp messages (zero polls). Native interactive reply buttons and list messages are implemented in `MetaCloudApiProvider` and will activate automatically when migrating to `WHATSAPP_PROVIDER=meta`.
2. **Live `sunrise-family` privacy notice gap (no consent fabricated):** `clinic` DB currently has `0` rows in `privacy_notices` for `sunrise-family` (and `lakeside-dental`). As designed for DPDP/consent compliance, all 18 existing outbound `notification_deliveries` (`6` WhatsApp, `6` Email, `6` SMS) were `SKIPPED` due to missing `APPOINTMENT_MESSAGES` consent. Clinic admins must publish a real privacy notice under Settings → Privacy before automated confirmations/reminders will deliver.
3. **Live `sunrise-family` rule seeding:** `sunrise-family` currently has `14` `notification_rules` rows; opening `/settings/notifications` or processing the next outbox event invokes `ensureDefaults()` idempotently to seed the 6 new rules and 16 new EN/HI WhatsApp templates.
4. **Live handset delivery not executed:** While the real local Compose stack (`clinic-openwa-gateway-1` in `CONNECTED` status) is running and healthy, no unsolicited WhatsApp messages were sent to any live phone number. Full interactive conversation flows (Hindi & English, pagination, reschedule, cancel, doctor change, retries) were verified against mocked OpenWA and Meta Graph HTTP servers in integration tests.
5. **No separate token queue module:** DocDin only has `appointment_sequences` / immutable `appointmentNumber` (`CLINICCODE-YYYYMMDD-NNNNNN`). No separate token queue table exists, so none was invented.
6. **Screenshots not attached:** No image files were present in the conversation workspace or artifact directory; root-cause analysis was completed directly from commit `836f1c2`, database schema, and the running OpenWA v0.42.1 container.
7. **Legacy `notifications.spec.ts:40` selector:** Pre-existing test expects `'WhatsApp Cloud API'` rather than `'WhatsApp Provider'`.

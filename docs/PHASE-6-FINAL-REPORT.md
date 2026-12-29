# Phase 6 — Final Report

Date: `2026-12-29`
Branch: `feature/phase-6-notification-automation` (awaiting human review before merge to `main`)

## Phase 5 Audit Summary
Recorded in [PHASE-5-VERIFICATION-REPORT.md](PHASE-5-VERIFICATION-REPORT.md). Three important defects were fixed:
1. Account/calendar-switch cleanup of stale watch channels, busy periods, external events, and `sync_token` (`google-oauth.service.ts`).
2. Strict `X-Goog-Resource-ID` header verification (`google-calendar-sync.service.ts`).
3. Concurrent conflict insert `P2002` idempotency guard (`google-calendar-sync.service.ts`).

Live Google Calendar API verification remains **BLOCKED** pending real Google OAuth credentials and a public HTTPS webhook origin.

## Phase 6 Features Delivered
1. **Database Migration (`20270101000000_notifications_automation`)**: 9 forced-RLS tables (`notifications`, `notification_preferences`, `notification_templates`, `notification_rules`, `notification_deliveries`, `appointment_reminders`, `notification_provider_accounts`, `notification_webhook_events`, `notification_suppressions`), append-only webhook ledger, `notifications_platform_self` Super Admin policy, `app.lookup_notification_provider`, and `ENCRYPTED_COLUMNS` key rotation registration. Also resolved pre-existing drift in `20261231000000_whatsapp_cloud_api/migration.sql` (`whatsapp_messages.id` `DEFAULT uuidv7()`).
2. **Notification Engine & Outbox Reuse (`backend/src/modules/notifications/`)**: Reuses `notification_jobs` (`channel = 'NOTIFY_EVENT'`), wraps Phase 4 `WhatsappService`, extends `MailTransport` / `SmtpTransport` for HTML + text, provides extensible `SmsProvider` / `HttpSmsProvider` with Indian E.164 normalization and DLT fields, enforces live pre-send appointment status + consent + preference + suppression checks, and isolates per-clinic failures during sweeps.
3. **18 Domain Events & Non-Executable Rule Engine**: Wired across appointments (`OutboxService`), schedules (`SchedulesService`), leaves (`LeavesService`), and Google Calendar (`GoogleCalendarSyncService` conflict alerts & `GoogleCalendarWorkerRunner` terminal sync failure alerts).
4. **Reminder Engine**: Configurable `H24`, `H2`, and `CUSTOM` reminders with cancellation on cancel/reject/reschedule/expiry/no-show, deterministic deduplication, timezone/DST-safe quiet hours deferral, and live status/time revalidation.
5. **REST APIs (26 Swagger-documented routes) & Signed Webhooks**: `/notifications*`, `/notification-preferences`, `/notification-templates*`, `/automation-rules*`, `/notification-deliveries*`, `/notification-providers`, `/webhooks/email`, `/webhooks/sms`, plus status/suppression sync inside existing `/webhooks/whatsapp`.
6. **Frontend Notification Center & Admin Hub**: Live unread counter in `ClinicBell`/`PlatformBell`, personal Notification Center (`/c/:clinicId/notifications`, `/platform/notifications`), Clinic Admin Hub (`/c/:clinicId/settings/notifications`) with KPIs, Automation Rules, Templates (safe preview + approval controls), Delivery Logs (retry), and write-only Email/SMS provider setup linked to existing WhatsApp settings.
7. **Background Worker**: `notification-worker` service added to `docker-compose.yml` running BullMQ (`notifications-dispatch`, `notifications-dlq`), exponential backoff, rate limiting, and graceful shutdown.

## Verification & Evidence
- See [PHASE-6-TEST-REPORT.md](PHASE-6-TEST-REPORT.md) for exact command results:
  - Backend: `typecheck` PASS, `oxlint` 0 warnings/0 errors, `131/131` unit tests PASS, `nest build` PASS, `0` high npm vulnerabilities.
  - Frontend: `tsc -b` PASS, `oxlint` 0 errors, `55/55` unit tests PASS, `vite build` PASS, `0` high npm vulnerabilities.
  - Migrations: `migration-check.sh` PASS (fresh, repeat, zero drift, upgrades preserved).
  - RLS mutation check: `rls-mutation-check.sh` PASS (`36 failed / 17 passed` without RLS).
  - Integration: `17/21` suites (`261/272`) on initial parallel run; after test/isolation fixes `notifications.spec.ts` `3/3` PASS, `appointments-booking.spec.ts` `11/11` PASS, `appointments-worker.spec.ts` `6/6` PASS (clean DB), `appointments-concurrency.spec.ts` `9/9` PASS (standalone).
  - Playwright + axe-core WCAG 2.1 A/AA E2E: `41/42` passed on Run 3 (all `notifications.spec.ts` and `google-calendar.spec.ts` passed; single transient `patients.spec.ts:52` activity-log assertion passed in Runs 1 & 2).
- Screenshots inspected visually (saved in artifacts directory, removed from git tree):
  - `notification-center.png`
  - `notifications-admin-rules.png`
  - `notifications-admin-templates.png`
  - `notifications-admin-mobile.png`

## Remaining Production Prerequisites
1. **Google Calendar**: Provision Google Cloud OAuth 2.0 credentials, redirect URI, and public HTTPS webhook origin; run live test-account sync verification.
2. **WhatsApp Business Cloud API**: Provision Meta WABA access token, app secret, phone number ID, and verify Meta-approved template names before flipping templates from `DRAFT` to `APPROVED`.
3. **Email**: Configure production SMTP / Amazon SES credentials and bounce webhook endpoint (`POST /api/v1/webhooks/email`).
4. **SMS (India)**: Complete TRAI DLT Principal Entity, Header (Sender ID), and Content Template registration with your aggregator before enabling templates; configure HTTPS gateway credentials and `POST /api/v1/webhooks/sms`. No regulatory approval is claimed by this repository.
5. **Egress Allow-List**: Add your chosen live SMS gateway hostname to `egress/allowed-domains.txt` before production rollout.
6. **Legal Review**: Review DPDP Act consent notices, retention schedules, and opt-out wording with qualified counsel.

Phase 7 has **not** been started. Do not merge to `main` until human review is complete.

# Phase 5 Verification Report — Google Calendar Integration

Audit Date: `2026-12-29`
Branch Audited: `feature/phase-5-google-calendar` (branched from `feature/phase-3-appointment-booking` at `ea96fac`; `main` at `8295356`).
Phase 6 Branch Created: `feature/phase-6-notification-automation`.

> **Honest External API Disclosure:** No live Google Cloud OAuth credentials (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`) are configured in this workspace. Automated verification used a real local Node `http` fake Google OAuth 2.0 + Calendar API v3 server exercised over HTTP by the unmodified production code. **Live Google API synchronization has NOT been verified.**

## Acceptance Audit Matrix

| Area | Criterion | Status | Evidence / Notes |
|---|---|---|---|
| A1 | Individual doctor Google account connection (`UNIQUE (tenant_id, doctor_profile_id)`) | **PASS (mocked)** | `google-oauth.service.ts`, `google-calendar.spec.ts` |
| A1 | OAuth 2.0 Authorization Code + PKCE (`S256`) | **PASS (mocked)** | `google-calendar.client.ts`, `google-oauth.service.ts`, `google-calendar.spec.ts` |
| A1 | Single-use state validation (`GETDEL`) & CSRF browser-binding cookie (`timingSafeEqual`) | **PASS (mocked)** | Tested: invalid state, missing CSRF cookie, replay rejected |
| A1 | Strict redirect URI validation & HTTPS enforcement in production | **PASS** | `backend/src/config/env.ts` (`validateEnv`) |
| A1 | Refresh & access token AES-256-GCM envelope encryption + key rotation | **PASS** | `tenant-cipher.ts`, `crypto.service.ts`, `encryption.spec.ts` (6/6) |
| A1 | Automatic access token refresh + rotated refresh token persistence | **PASS (mocked)** | `google-oauth.service.ts`, `google-calendar.spec.ts` |
| A1 | Revoked token handling (`invalid_grant` → `PERMISSION_REVOKED`) | **PASS (mocked)** | Clears dead secrets, disables auto-sync, stops retries |
| A1 | Account disconnection (stops watch, revokes token, clears secrets, keeps logs) | **PASS (mocked)** | `google-calendar.spec.ts` |
| A1 | Reconnection with different Google account clears old external events/watch channels | **PASS (fixed in audit)** | Fixed defect #1 below in `google-oauth.service.ts` |
| A1 | Doctor ownership (`403` for admin acting on another doctor) & tenant isolation (`404`) | **PASS** | `access-control.spec.ts` (10/10), `rls.spec.ts` (52/52), `google-calendar.spec.ts` |
| A1 | Live Google Cloud OAuth consent screen & real token issuance | **BLOCKED** | Awaiting Google Cloud OAuth credentials |
| A2 | Doctor can list & select primary or authorized secondary calendars | **PASS (mocked)** | `google-calendar.service.ts`, `google-calendar.spec.ts` |
| A2 | Approved MyClinic appointment creates Google event (`mc<hex>` deterministic ID) | **PASS (mocked)** | Verified `REFERENCE_ONLY` payload (zero patient PII) |
| A2 | Rescheduled appointment updates Google event (`EVENT_UPDATE`) | **PASS (mocked)** | Verified in `google-calendar.spec.ts` |
| A2 | Cancelled appointment deletes or marks `[Cancelled]` per policy | **PASS (mocked)** | Verified `DELETE` path; `MARK_CANCELLED` implemented |
| A2 | Duplicate Google events prevented (`409` → `PATCH` fallback + `payload_hash`) | **PASS (mocked)** | Verified in `google-calendar.spec.ts` |
| A2 | Google event IDs persisted in `calendar_events` & `appointments.google_event_id` | **PASS** | Verified in `google-calendar-sync.service.ts` |
| A2 | Incremental sync via `syncToken` & automatic `410 Gone` full resync recovery | **PASS (mocked)** | Verified in `google-calendar.spec.ts` |
| A2 | Push notification watch channels & strict webhook header verification | **PASS (fixed in audit)** | Fixed defect #2 below (`X-Goog-Resource-ID` required when stored) |
| A2 | Watch channel renewal & scheduled reconciliation | **PASS** | `google-calendar.worker.ts` (`runSchedulerTick`) |
| A2 | Live Google push webhook delivery over public HTTPS | **BLOCKED** | Requires public HTTPS domain + `GOOGLE_WEBHOOK_BASE_URL` + Google credentials |
| A3 | External busy (`opaque`) blocks slots; free (`transparent`) does not | **PASS (mocked)** | `engine.ts`, `rules.ts`, `google-calendar.spec.ts` |
| A3 | All-day, recurring (`RRULE`/`EXDATE`/`RDATE`/exception) & timezone handling | **PASS** | `recurrence.spec.ts` (11/11), `google-calendar.spec.ts` |
| A3 | External events never silently cancel confirmed appointments | **PASS** | Confirmed status preserved; `OPEN` `calendar_conflicts` row created |
| A3 | Conflict detection concurrency safety (`P2002` guard on partial unique index) | **PASS (fixed in audit)** | Fixed defect #3 below in `google-calendar-sync.service.ts` |
| A3 | Conflict resolution UI & APIs | **PASS** | `google-calendar-settings.tsx`, `google-calendar-admin.tsx`, `google-calendar.spec.ts` |
| A4 | Doctor Settings → Calendar Integration (Not Connected / setup banner / conflicts / logs) | **PASS** | Verified in Playwright (`39/39`) + screenshot inspected |
| A4 | Clinic Admin → Google Calendar dashboard (KPIs, tabs, doctor matrix, 360px mobile) | **PASS** | Verified in Playwright (`39/39`) + desktop/mobile screenshots inspected |
| A4 | Doctor Calendar overlays, Event type / Sync status filters, legend | **PASS** | Verified in Playwright (`39/39`) + screenshot inspected |
| A4 | Live Connected account interactive browser flow (calendar switcher modal after real OAuth) | **BLOCKED** | Requires live Google OAuth credentials (no fake connected state allowed) |
| A5 | TypeScript, oxlint, `npm audit`, unit tests, migration check, RLS mutation check, E2E | **PASS** | Backend 119 unit, Frontend 52 unit, RLS 52, Access 10, Enc 6, Avail 17, GCal 3, E2E 39 |
| A5 | Prior Phase 4 (WhatsApp) & Billing files present in working tree | **NOTED** | Added concurrently before Phase 6; verified together in Phase 6 full suite |

## Defects Found & Fixed During Audit

1. **Important — Account-switch stale data leak (`google-oauth.service.ts`)**: Reconnecting a doctor's integration with a different Google account (`googleAccountSub`) or primary calendar did not deactivate previous watch channels or purge previous `external_calendar_busy_periods`/`external_calendar_events`/`sync_token`. **Fixed**: stops prior watch channels best-effort, deactivates them, deletes old busy periods, marks old external events deleted, and clears `sync_token` when account/calendar changes.
2. **Important — Optional `X-Goog-Resource-ID` bypass (`google-calendar-sync.service.ts`)**: `verifyWebhookNotification` previously skipped comparing `resource_id` if the header was omitted. **Fixed**: missing or mismatched `X-Goog-Resource-ID` is now rejected whenever the channel stores a `resource_id`.
3. **Important — Concurrent conflict creation race (`google-calendar-sync.service.ts`)**: Concurrent sync jobs overlapping the same appointment/external event could raise an unhandled `P2002` against `calendar_conflicts_one_open`. **Fixed**: catches `P2002` cleanly and continues idempotently.

## Decision

**PROCEED TO PHASE 6 (with documented external Google credential limitation).**
Zero unresolved critical or important local defects remain in Phase 5. Live Google Cloud API verification stays `BLOCKED` pending provisioning of Google OAuth credentials and a public HTTPS webhook origin, so Phase 6 proceeds independently while emitting `calendar.sync_failed` / `calendar.conflict_detected` hooks into the unified notification engine without altering or faking Google connectivity.

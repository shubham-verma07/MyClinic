# DocDin (MyClinic) Phase A — Advanced WhatsApp Messaging Improvements: Implementation & Test Report

**Date:** 2026-12-30  
**Repository:** `/home/essence/Documents/clinic_automation` (branch `feature/docdin-frontend-transformation`, base `3655eb6`)  
**Migration:** `20270108000000_phase_a_whatsapp_continuity_takeover_escalation` (applied to live local PostgreSQL 18)  
**Production OpenWA gateway:** `clinic-openwa-gateway-1` (`ghcr.io/rmyndharis/openwa:0.42.1`) — **untouched**, `OPENWA_INTERACTIVE_MODE` defaults to `'fallback'` (`backend/src/config/env.ts:202`).  
**Staging custom OpenWA fork:** `myclinic-openwa-staging-myclinic-openwa-custom-1` (`myclinic-openwa-custom:0.42.1-myclinic.1`) — **healthy and untouched**, `sessions: []`.

---

## 1. Existing Architecture Reused (No Parallel Systems Created)

Phase A extended the existing DocDin stack directly:
- **Backend:** NestJS, Prisma ORM, PostgreSQL 18 with forced Row Level Security (`clinic_app` non-bypass role), Redis 8, BullMQ workers, transactional outbox (`AutomationService`).
- **Frontend:** React 19, Vite, Tailwind CSS v4, shadcn/ui (`whatsapp-inbox.tsx`, `notifications-admin.tsx`).
- **WhatsApp:** Existing `WhatsappBookingService` state machine, `WhatsappMessageService`, `OpenWaWebhookService`, Meta `WhatsappWebhookService`, and existing fallback interactive messaging (`OPENWA_INTERACTIVE_MODE=fallback`).
- **Security & Compliance:** Preserved encrypted patient phone storage (`patients.phone_encrypted`), blind-index lookups (`phone_index`), separate consent/privacy-notice enforcement (`getConsentState`), RBAC (`@RequirePermission`), and forced tenant RLS on all 3 new tables.

---

## 2. Features Implemented

### Feature 1 — Smart Conversation Resume
- Configurable clinic-level windows on `WhatsappAccount`: `inactivityWarningMinutes` (default `20`), `conversationExpiryMinutes` (default `1440`), `resumeWindowMinutes` (default `1440`).
- Persisted on `WhatsappConversation`: `workflowType`, `ownerType`, `version` (optimistic locking), `lastInteractionAt`, `lastInboundMessageId`, `warningSentAt`, `handoffRequestedAt`, `handedBackAt`, `resolvedAt`.
- Added `RESUME_PROMPT` state with workflow-aware recovery (`Continue` / `Start Again` / `Talk to Reception`) via `backend/src/modules/whatsapp/whatsapp-phase-a.ts` (`inferWorkflowType`, `isResumableState`, `shouldPromptResume`).
- Revalidates appointment slot availability (`availability.assertFree`) before allowing a patient to confirm a previously selected slot; if the slot is taken or unavailable, re-prompts alternatives instead of reusing a stale slot.
- Expired sessions (`expiresAt <= now`) reset cleanly without deleting appointment history.
- Inbound `providerMessageId` deduplication prevents double state transitions on replayed messages (wired through both `OpenWaWebhookService` and Meta `WhatsappWebhookService`).

### Feature 2 — Human Takeover and Handback
- Exclusive `ownerType` (`BOT` / `HUMAN`) with optimistic concurrency (`expectedVersion` -> `409 CONVERSATION_CONFLICT` on stale updates).
- `handoverToReception` preserves prior booking state/data, transitions `status: 'HANDED_OVER'`, `ownerType: 'HUMAN'`, `automationPaused: true`, records `ConversationOwnershipHistory` (`TAKEOVER`) strictly for `{ tenantId, phoneIndex }`, and creates staff in-app notifications (`whatsapp.handover_requested`, link `/c/${tenantId}/inbox`).
- Both `OpenWaWebhookService` (including legacy poll-vote handling) and Meta `WhatsappWebhookService` suppress automated bot replies while `automationPaused || ownerType === 'HUMAN'` (explicit `STOP` opt-out remains active for DPDP compliance).
- New endpoints under `/integrations/whatsapp/conversations`:
  - `POST /:id/takeover`
  - `POST /:id/handback`
  - `POST /:id/assign`
  - `POST /:id/notes`
  - `POST /:id/resume`
- Existing `GET /integrations/whatsapp/conversations` supports `ownerType`, `unassignedOnly`, `waitingOnly`, and statuses `PENDING`/`RESOLVED`/`EXPIRED`.
- Existing `GET /integrations/whatsapp/conversations/:id/messages` returns `ownershipHistory`, `upcomingAppointments`, `previousAppointments`, `resumable`, `selectedBranchName`, `selectedDoctorName`, and `patientRelationship`.
- Logout leaves assigned conversations intact (no automatic handback).
- Frontend `frontend/src/pages/clinic/whatsapp-inbox.tsx`: Added `My conversations`, `Unassigned`, `Waiting response`, extended status filters, Bot/Human & Resume & Relationship indicators, `Take over` / `Return to Bot` (sending `expectedVersion`), `Assign`, `Pending` / `Resolve` / `Reopen`, appointment context strip, internal staff notes, and ownership history timeline.

### Feature 3 — Previous and Upcoming Appointment Menu
- Upcoming appointments exclude `CANCELLED` and `REJECTED` records.
- Added `SELECT_APPT_PATIENT` disambiguation when multiple **verified** family members share a WhatsApp number (`Whose appointments would you like to view?` / `आप किसकी अपॉइंटमेंट देखना चाहते हैं?`). Unverified shared numbers block appointment disclosure and direct callers to reception.
- Added `appt:past` and `SELECT_PAST_APPOINTMENT` with pagination (`page:next` / `page:prev`), returning non-clinical metadata only (zero clinical notes, diagnoses, or internal UUIDs).
- Added `GET /integrations/whatsapp/patients/:id/appointments` (`@RequirePermission('patient:manage')`) for dashboard context (non-clinical metadata only).

### Feature 4 — Doctor and Clinic Information
- Appended menu option `7` (`menu:info`: `Clinic & Doctor Information` / `क्लिनिक और डॉक्टर की जानकारी`), keeping indexes `1..6` backward-compatible.
- Added `INFO_MENU`, `INFO_SELECT_BRANCH`, `INFO_SELECT_DOCTOR`, and `INFO_DOCTOR_DETAIL` states.
- Extended `Branch` (`mapsUrl`, `facilities`) and `DoctorProfile` (`experienceYears`, `publicProfileEnabled`).
- Reuses real DB clinic/branch/doctor/schedule (`kind: 'WEEKLY'`, `status: 'APPROVED'`) and holiday records — zero hardcoded demo strings.
- Automatically skips branch selection when only 1 active branch exists, and automatically skips doctor selection when only 1 active, `publicProfileEnabled` doctor exists at the selected branch.
- Bilingual EN/HI formatting helpers in `whatsapp-phase-a.ts`.
- Added `GET /integrations/whatsapp/clinic-info` and `GET /integrations/whatsapp/clinic-info/doctors` (`@RequirePermission('patient:manage')`).

### Feature 5 — Delivery Failure Escalation
- Extended `NotificationDeliveryStatus` enum with `RETRYING` and `EXHAUSTED` (DLQ).
- Extended `NotificationDelivery` with `maxAttempts` (default `4`), `failureCategory`, `lastErrorAt`, `deadLetteredAt`, and composite unique `[tenantId, id]`.
- Added `classifyDeliveryFailure()` (`TEMPORARY` / `PERMANENT` / `CONSENT`) and `computeNotificationBackoffMs()` (`1m`, `5m`, `15m`, `30m` + `0–15%` jitter).
- Temporary failures transition `QUEUED -> RETRYING` until `maxAttempts`, then `EXHAUSTED` (`deadLetteredAt`).
- Permanent failures (`INVALID_PHONE`, `UNSUPPORTED_CAPABILITY`, `INVALID_CREDENTIALS`, etc.) move immediately to `EXHAUSTED` without retrying.
- Consent/preference skips write `status: 'SKIPPED'`, `failureCategory: 'CONSENT'`, `lastErrorAt`, and never retry or bypass consent.
- Every attempt logs a row in `MessageDeliveryAttempt`.
- Critical exhausted/permanent failures (`appointment.{confirmed,approved,cancelled,rescheduled,doctor_changed,branch_changed,rejected}`, `clinic.security_alert`) upsert `MessageEscalation` (`OPEN`) and create staff `ALERT` notifications (`notification.delivery_escalated`, `linkPath: /c/${tenantId}/settings/notifications`).
- Added endpoints under `/notification-deliveries`:
  - `GET /failures`
  - `GET /dead-letter`
  - `GET /escalations`
  - `POST /escalations/:id/resolve`
  - Extended `POST /:id/retry` to accept `FAILED`, `RETRYING`, and `EXHAUSTED` (bumping `maxAttempts`).
- Frontend `frontend/src/pages/clinic/notifications-admin.tsx`: Added `Retrying`, `Failed / DLQ`, and `Open escalations` KPI cards, `Failures & escalations` tab with filters, escalation `Resolve` action, and manual `Retry` on `FAILED`/`RETRYING`/`EXHAUSTED`.

---

## 3. Database Changes & RLS

Migration: `backend/prisma/migrations/20270108000000_phase_a_whatsapp_continuity_takeover_escalation/migration.sql`

- New RLS-protected tables (all with `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, `tenant_isolation` policy, composite `(tenant_id, ...)` FKs, and `clinic_app` grants):
  1. `conversation_ownership_history`
  2. `message_delivery_attempts`
  3. `message_escalations`
- Additive columns on `branches`, `doctor_profiles`, `whatsapp_accounts`, `whatsapp_conversations`, `notification_deliveries`.
- Enum additions to `NotificationDeliveryStatus`: `RETRYING`, `EXHAUSTED`.
- Live DB verification (`clinic-postgres-1`):
  - `20270108000000_phase_a_whatsapp_continuity_takeover_escalation` recorded with `finished_at` populated (`t`).
  - All 3 tables present in `public`.
  - Existing privacy notice counts unchanged: `sunrise-family` = `1`, `lakeside-dental` = `0`.

---

## 4. Issues Caught & Fixed During Verification

1. **Wrong escalation notification `linkPath`** (`backend/src/modules/notifications/automation.service.ts:1111`): fixed `/c/${tenantId}/notifications-admin` -> `/c/${tenantId}/settings/notifications` to match `frontend/src/app.tsx:109`.
2. **Broad `handoverToReception` lookup** (`backend/src/modules/whatsapp/whatsapp-booking.service.ts`): switched from `findFirst({ tenantId, patientId })` to `findUnique({ tenantId_phoneIndex: { tenantId, phoneIndex } })` so `TAKEOVER` history always attaches to the exact conversation.
3. **Meta webhook gap** (`backend/src/modules/whatsapp/whatsapp-webhook.service.ts`): now suppresses bot responses when `automationPaused || ownerType === 'HUMAN'` and forwards `providerMessageId` for deduplication.
4. **OpenWA webhook gap** (`backend/src/modules/whatsapp/providers/openwa/openwa.webhook.service.ts` + `whatsapp-message.service.ts`): now returns and checks `ownerType === 'HUMAN'` in both message handling and legacy poll-vote handling so patients cannot break out of human takeover via `BOOK`.
5. **Direct `BOOK` re-entry state reset** (`backend/src/modules/whatsapp/whatsapp-booking.service.ts:830`): resets `ownerType: 'BOT'` alongside `automationPaused: false` on direct/legacy `handleInboundMessage('BOOK')` re-entry (unreachable from webhooks while `ownerType === 'HUMAN'`).
6. **Consent-skip categorization** (`backend/src/modules/notifications/automation.service.ts:788,804`): consent and preference skips now explicitly record `failureCategory: 'CONSENT'` and `lastErrorAt`.
7. **Prisma enum mismatch** (`backend/src/modules/whatsapp/whatsapp-phase-a.ts`): fixed `kind: 'REGULAR'` -> `kind: 'WEEKLY'` and added `status: 'APPROVED'` so only approved weekly schedules are shown.
8. **Duplicate `SELECT_APPT_PATIENT` paste** (`backend/src/modules/whatsapp/whatsapp-booking.service.ts`): removed duplicate block from `handlePastAppointments` (kept only in `handleMyAppointments`).
9. **Test updates:** registered the 3 new tables in `backend/test/rls.spec.ts`, updated `backend/test/access-control.spec.ts` (`notifyRoutes` `26 -> 30`, scheduling/doctor regex `52 -> 53` for `/clinic-info/doctors`, added reception permissions), updated `backend/test/whatsapp-automation-bilingual.spec.ts:519` (`FAILED -> RETRYING` + `next_retry_at` non-null), and added `backend/test/phase-a-whatsapp.spec.ts`.

---

## 5. Verification Results

### Static Checks, Unit Tests & Production Builds
| Suite | Result |
|---|---|
| Backend `tsc --noEmit` | **PASS** (0 errors) |
| Backend `oxlint src test` | **PASS** (0 warnings, 0 errors, 196 files) |
| Backend unit tests (`vitest run --project unit`) | **PASS** (14/14 files, 150/150 tests) |
| Backend `nest build` | **PASS** |
| Frontend `tsc -b` | **PASS** (0 errors) |
| Frontend `oxlint` | **PASS** (0 errors; pre-existing warnings only) |
| Frontend unit tests (`vitest`) | **PASS** (9/9 files, 55/55 tests) |
| Frontend `vite build` | **PASS** (1.61s) |

### Integration Tests (`docker-compose.test.yml`, PostgreSQL 18 + Redis 8)
| File | Result |
|---|---|
| `test/rls.spec.ts` | **PASS** (53/53) |
| `test/access-control.spec.ts` | **PASS** (11/11) |
| `test/notifications.spec.ts` | **PASS** (3/3) |
| `test/openwa.spec.ts` | **PASS** (4/4) |
| `test/whatsapp.spec.ts` | **PASS** (4/4) |
| `test/patient-whatsapp-crm.spec.ts` | **PASS** (2/2) |
| `test/whatsapp-family-booking.spec.ts` | **PASS** (1/1) |
| `test/phase1-smart-booking.spec.ts` | **PASS** (3/3) |
| `test/whatsapp-automation-bilingual.spec.ts` | **PASS** (3/3, re-run green after `RETRYING` update) |
| `test/phase-a-whatsapp.spec.ts` | **PASS** (5/5 — covers Smart Resume, Takeover/Handback, Upcoming/Past + Family Privacy, Clinic/Doctor Info EN/HI, and Failure Classification/Retry/DLQ/Escalation/Resolve/Manual Retry + Permanent + Consent Skip) |

All 10 integration files (89/89 tests) passed, and `docker-compose.test.yml` was torn down cleanly (`down -v --remove-orphans`).

### Local Deployment & Smoke Checks
- Built `clinic-backend` and `clinic-frontend` via `docker compose build migrate frontend`.
- `clinic-migrate-1` exited `0` (17 migrations applied, `clinic_app` provisioned).
- `clinic-backend-1` (`healthy`), `clinic-frontend-1` (`healthy`), and all 5 worker containers running with **0** startup errors/exceptions in backend, WhatsApp worker, and notification worker logs.
- `GET http://127.0.0.1:8080/api/v1/health/live` -> `{"status":"ok"}`.
- `GET http://127.0.0.1:8080/api/v1/health/ready` -> `{"status":"ok","database":"up","redis":"up"}`.
- Unauthenticated checks return `401` on all 5 new endpoint groups (`/integrations/whatsapp/clinic-info`, `/integrations/whatsapp/clinic-info/doctors`, `/notification-deliveries/failures`, `/notification-deliveries/dead-letter`, `/notification-deliveries/escalations`).
- `clinic-openwa-gateway-1` (`Up 8 hours (healthy)`) and `myclinic-openwa-staging-myclinic-openwa-custom-1` (`Up About an hour (healthy)`) remained untouched.

---

## 6. Known Limitations & Verification Gates

- **Native WhatsApp buttons & lists (handset delivery):** **`NOT VERIFIED`**. No dedicated test WhatsApp number is paired with `myclinic-openwa-staging-myclinic-openwa-custom-1` (`sessions: []`). Production continues using numbered-text fallback (`OPENWA_INTERACTIVE_MODE=fallback`).
- **Live WhatsApp end-to-end Phase A chat test:** **`NOT VERIFIED`** on a physical handset in this phase; verified via automated PostgreSQL/Redis integration tests and live container smoke checks.
- **Live privacy notice gap:** `lakeside-dental` still has `0` published privacy notices (never fabricated); automated outbound reminders/messages for that clinic remain honestly blocked until a real notice is published in Settings -> Privacy.
- **Pre-existing E2E mismatch (not modified):** `frontend/e2e/notifications.spec.ts:40` expects `'WhatsApp Cloud API'` while the UI renders `'WhatsApp Provider'`.
- **Disk utilization:** `/` was measured at ~90% (23G free) prior to the Phase A build; no Docker caches, volumes, or images were pruned without approval.

---

## 7. Rollback & Production Readiness

### Rollback
- Because `20270108000000` is strictly additive (new tables, nullable/defaulted columns, enum additions), rolling back application containers to the previous image keeps data intact without dropping tables.
- Production OpenWA gateway (`clinic-openwa-gateway-1`) was never modified; no gateway rollback is required.

### Production Readiness Decision
- **Phase A backend, database, RLS, workers, and dashboard UI (under `OPENWA_INTERACTIVE_MODE=fallback`):** **READY** for controlled internal/staff verification.
- **Native WhatsApp interactive buttons & lists via custom OpenWA fork:** **HOLD** — requires pairing a dedicated test WhatsApp number to staging, executing the physical handset verification matrix, and recording real screenshots/provider message IDs before any cutover.

# DocDin (MyClinic) Phase B — Advanced Appointment Operations: Implementation & Test Report

**Date:** 2026-12-30  
**Repository:** `/home/essence/Documents/clinic_automation` (branch `feature/docdin-frontend-transformation`, base `3655eb6`)  
**Architecture Audit:** [PHASE_B_ARCHITECTURE_AUDIT.md](file:///home/essence/Documents/clinic_automation/docs/PHASE_B_ARCHITECTURE_AUDIT.md)  
**Migration:** `20270109000000_phase_b_operations_waitlist_walkin_checkin_queue_noshow` (applied on live PostgreSQL 18; 18 migrations total)  
**Production OpenWA gateway:** `clinic-openwa-gateway-1` (`ghcr.io/rmyndharis/openwa:0.42.1`) — **untouched**, `OPENWA_INTERACTIVE_MODE` defaults to `'fallback'`.  
**Staging custom OpenWA fork:** `myclinic-openwa-staging-myclinic-openwa-custom-1` — **healthy and untouched**, `sessions: []`.

---

## 1. Completed Features

### 1. Waiting-list Management
- **Backend:** [waiting-list.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/waiting-list.service.ts), [operations.controller.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/operations.controller.ts), [operations.dto.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/operations.dto.ts).
- Duplicate active entry guard (`409 WAITLIST_DUPLICATE`) per `(tenant, patient, branch, doctor, preferredDate)`.
- Priority ordering (`EMERGENCY` > `PRIORITY` > `NORMAL`, then `createdAt` ASC).
- Automatic matching (`matchWaitlistForReleasedSlotTx`) triggered on appointment cancellation inside [appointments-lifecycle.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/appointments/appointments-lifecycle.service.ts), verifying slot availability through the single canonical `AvailabilityService.assertFree` engine.
- Temporary slot offers (`WaitingListOffer`) backed by `AppointmentHold` (`kind: 'CHECKOUT'`) and configurable `waitlistOfferExpiryMinutes` (default `15`).
- Atomic single-winner acceptance (`acceptOffer`): strict `doctor -> patient` lock order, conditional `UPDATE ... WHERE status = 'OFFER_SENT' AND expires_at > now()`, hold consumption, real `Appointment` creation (`waitlistEntryId` linked), and competing-offer cancellation.
- Decline & expiry cascade (`declineOffer`, `expireDueWaitlistOffersForClinic` wired into [appointments-worker.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/appointments/appointments-worker.ts)) releases holds and automatically offers the next eligible waiting patient.
- WhatsApp integration ([whatsapp-booking.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/whatsapp/whatsapp-booking.service.ts)): `WAITLIST_PROMPT` state offers explicit confirmation (`Yes, join waiting list` / `Choose another time` / `Talk to reception`) when no slots remain on a chosen date; never auto-registers without confirmation.
- Frontend: [waiting-list.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/waiting-list.tsx) (`/waiting-list`, `appointment:manage`) with filters, Add dialog (reusing patient search), Pause/Resume/Cancel, Manual offer dialog, and offer expiration display.

### 2. Walk-in Appointments
- **Backend:** [walk-in.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/walk-in.service.ts).
- Extended `AppointmentSource` enum with `WALK_IN` and added `isWalkIn`, `priority`, `visitReason`, `waitlistEntryId`, `checkInTokenHash` to `Appointment`.
- Reuses existing patient search/duplicate-phone checks (`409 DUPLICATE_PATIENT_PHONE` unless `allowSharedPhone: true` for family members), `walkInDailyCapacityPerDoctor` (default `20`), `appointment:manage` authorization for `PRIORITY`/`EMERGENCY` assignment (zero symptom-based auto-triage), and `AvailabilityService.assertFree` for conflict checks.
- Supports optional immediate check-in with atomic daily queue numbering.
- Frontend: [walk-in-dialog.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/components/walk-in-dialog.tsx) wired as `New walk-in` in [appointments.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/appointments.tsx).

### 3. Patient Check-in
- **Backend:** [check-in-queue.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/check-in-queue.service.ts).
- Rejects non-`CONFIRMED` appointments (`409 CHECK_IN_NOT_ELIGIBLE`) and duplicate check-ins (`409 ALREADY_CHECKED_IN`).
- Configurable `earlyCheckInMinutes` (`30`), `lateGraceMinutes` (`15`), and `selfCheckInEnabled` (`false`) on `SchedulingSettings`.
- Authorized late arrivals check in with `isLate: true` and mark any open `NoShowReview` as `LATE_ARRIVAL`.
- Self-check-in (`POST /public/clinics/:tenantId/check-in`) requires `selfCheckInEnabled === true` and constant-time SHA-256 verification of a CSPRNG one-time token (`POST /appointments/:id/check-in-token`) — never a bare appointment number.
- `check-out` records `checkedOutAt`/`checkedOutBy` with audit logs.
- Frontend: `Check in` / `Check out` buttons and `Arrival & queue status` panel in [appointment.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/appointment.tsx).

### 4. Daily Patient Queue Management
- **Backend:** [check-in-queue.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/check-in-queue.service.ts) + [queue-events.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/queue-events.service.ts).
- Dedicated `queue_sequences` atomic counter `(tenant_id, branch_id, doctor_profile_id, date_key)` preventing duplicate queue numbers under concurrent check-ins.
- Strict `QUEUE_TRANSITIONS` map (`SCHEDULED`, `CHECKED_IN`, `WAITING`, `CALLED`, `IN_CONSULTATION`, `COMPLETED`, `CANCELLED`, `NO_SHOW`).
- Atomic `call-next` using `FOR UPDATE SKIP LOCKED` respecting `queuePriorityFirst` (`EMERGENCY` > `PRIORITY` > `NORMAL`, then `arrival_at ASC`).
- Priority changes require `appointment:manage`, preserve original `arrivalAt`, and record `priorityReason` in the audit log.
- Doctor isolation: doctors without `CLINIC_ADMIN`/`RECEPTIONIST` see and act only on their own assigned queue.
- Completing a queue consultation transitions the underlying `CONFIRMED` appointment to `COMPLETED` and enqueues `appointment.completed`.
- Tenant-scoped SSE endpoint (`GET /patient-queue/stream`) + controlled 5s polling fallback in [patient-queue.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/patient-queue.tsx) (`/queue`, `appointment:read`).

### 5. No-show Management
- **Backend:** [no-show.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/operations/no-show.service.ts).
- Background sweep (`flagEligibleNoShowsForClinic`) wired into [appointments-worker.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/appointments/appointments-worker.ts) flags overdue `CONFIRMED`, un-checked-in appointments past `noShowGraceMinutes` (`15`) as `ELIGIBLE_FOR_REVIEW` — never auto-confirming `NO_SHOW`.
- Manual `confirm` requires reason (`DID_NOT_ARRIVE`, `UNREACHABLE`, `ARRIVED_LATE`, `OTHER`), updates `Appointment` & active `QueueEntry` to `NO_SHOW`, and enqueues non-accusatory bilingual `appointment.no_show` notifications (consent-checked).
- Manual `excuse` records `EXCUSED_ABSENCE` (excluded from confirmed no-show rate numerator).
- Analytics (`GET /no-show/analytics`): `confirmedNoShows / eligibleAppointments × 100`, doctor-wise, branch-wise, and daily trends.
- Frontend: [no-shows.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/pages/clinic/no-shows.tsx) (`/no-shows`, `appointment:manage`) with `Review queue` and `Analytics` tabs.

### Notifications & Audit
- Added bilingual EN/HI templates for `waitlist.offer_sent`, `waitlist.offer_expired`, `queue.checked_in`, `queue.called`, plus `queue_number` variable in [notification-events.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/notifications/notification-events.ts).
- Added 22 Phase B audit actions & 5 entity types in [audit.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/audit/audit.service.ts).

---

## 2. Database Migration & RLS

Migration: [migration.sql](file:///home/essence/Documents/clinic_automation/backend/prisma/migrations/20270109000000_phase_b_operations_waitlist_walkin_checkin_queue_noshow/migration.sql)
- Added `AppointmentSource` value `'WALK_IN'`.
- Added 7 enums: `WaitlistStatus`, `WaitlistOfferStatus`, `QueuePriority`, `QueueStatus`, `CheckInMethod`, `NoShowReviewStatus`, `NoShowReason`.
- Extended `scheduling_settings` (8 configurable columns) and `appointments` (5 columns + walk-in index).
- Created 6 RLS-protected tables with composite `(tenant_id, ...)` FKs, `ENABLE`/`FORCE ROW LEVEL SECURITY`, `tenant_isolation` policies, and `clinic_app` grants:
  1. `waiting_list_entries`
  2. `waiting_list_offers`
  3. `patient_check_ins`
  4. `queue_sequences`
  5. `queue_entries`
  6. `no_show_reviews`

---

## 3. Issues Caught & Fixed During Verification

1. **NestJS route ordering (`GET /appointments/walk-in` shadowed by `:id`)**: `WhatsappModule` imported `AppointmentsModule` before `OperationsModule`, registering `/appointments/:id` ahead of `/appointments/walk-in`. Fixed by removing `AppointmentsModule` from `OperationsModule.imports` (providing stateless `NumberingService` & `IdempotencyService` directly) and registering `OperationsModule` ahead of `WhatsappModule` in [app.module.ts](file:///home/essence/Documents/clinic_automation/backend/src/app.module.ts).
2. **`AppointmentActorAccess` scoping & `NumberingService` args**: Fixed role/own-doctor lookup in `check-in-queue.service.ts`, passed `clinic.code` + `YYYYMMDD` date key to `numbering.next(...)`, switched walk-in patient `registrationSource` to `'MANUAL'`, and imported `OptionalDay` from `../scheduling/time.js`.
3. **Frontend component API mismatches**: Updated `Tabs`, `EmptyState`, and `appointmentErrorMessage` props in `waiting-list.tsx`, `patient-queue.tsx`, `no-shows.tsx`, and `walk-in-dialog.tsx`; removed unused `Clock` import.
4. **Shared test-DB clock isolation**: Verified `appointments-worker.spec.ts` (which advances `now` to `2030`) cleanly on a fresh database separate from `appointments-workflow.spec.ts`.

---

## 4. Test & Verification Results

### Static Checks, Unit Tests & Builds
| Suite | Result |
|---|---|
| Backend `tsc --noEmit` | **PASS** (0 errors) |
| Backend `oxlint src test` | **PASS** (0 warnings, 0 errors, 205 files) |
| Backend unit tests (`vitest run --project unit`) | **PASS** (14/14 files, 150/150 tests) |
| Backend `nest build` | **PASS** |
| Frontend `tsc -b` | **PASS** (0 errors) |
| Frontend `oxlint` | **PASS** (0 errors, 131 files; pre-existing warnings only) |
| Frontend unit tests (`vitest run`) | **PASS** (9/9 files, 55/55 tests) |
| Frontend `vite build` | **PASS** (2.81s) |

### Integration Tests (`docker-compose.test.yml`, PostgreSQL 18 + Redis 8)
| File | Result |
|---|---|
| `test/rls.spec.ts` | **PASS** (53/53 — all Phase A + Phase B tables isolated) |
| `test/access-control.spec.ts` | **PASS** (11/11 — includes `/appointments/walk-in`, SSE 401 check, RBAC, Swagger) |
| `test/phase-b-operations.spec.ts` | **PASS** (4/4 — waitlist cascade/concurrency/expiry, walk-in, check-in/self-check-in/queue/priority/isolation, no-show/excuse/analytics) |
| `test/appointments-booking.spec.ts` | **PASS** (11/11) |
| `test/appointments-concurrency.spec.ts` | **PASS** (9/9) |
| `test/appointments-workflow.spec.ts` | **PASS** (18/18) |
| `test/appointments-worker.spec.ts` | **PASS** (6/6 on clean DB) |
| `test/phase1-smart-booking.spec.ts` | **PASS** (3/3) |
| `test/phase-a-whatsapp.spec.ts` | **PASS** (5/5) |

Total integration tests passed: **120/120 (9/9 files)**. Test stack torn down cleanly (`down -v --remove-orphans`).

### Local Deployment & Smoke Checks
- Built `clinic-backend` and `clinic-frontend` via `docker compose build migrate frontend`.
- `clinic-migrate-1` exited `0` (18 migrations applied, `clinic_app` provisioned).
- `clinic-backend-1` (`healthy`), `clinic-frontend-1` (`healthy`), and all 5 workers running.
- `GET http://127.0.0.1:8080/api/v1/health/ready` -> `{"status":"ok","database":"up","redis":"up"}`.
- Unauthenticated checks return `401` on `/waiting-list`, `/appointments/walk-in`, `/patient-queue`, `/no-show/reviews`, and `/no-show/analytics`.
- `clinic-openwa-gateway-1` (`Up 8 hours (healthy)`) and `myclinic-openwa-staging-myclinic-openwa-custom-1` (`Up 2 hours (healthy)`) remained untouched.

---

## 5. Partially Completed / Remaining Limitations

- **WhatsApp waitlist offer reply shortcuts & queue push notifications:** Outbox rows (`waitlist.offer_sent`, `waitlist.offer_expired`, `queue.checked_in`, `queue.called`) are persisted and bilingual templates are seeded, **but** live WhatsApp delivery requires templates to be approved/configured and a physical handset test session; direct WhatsApp `ACCEPT_OFFER`/`DECLINE_OFFER` button tap routing is **not yet wired** in `WhatsappBookingService` (patients are directed to `MENU` / reception while staff can accept/decline via API/dashboard).
- **Direct reschedule waitlist trigger:** Appointment `cancel`, offer `decline`, and offer `expiry` trigger waitlist slot matching; direct `rescheduleRequest` slot release is **not yet wired** to trigger `matchWaitlistForReleasedSlotTx` for the old slot.
- **Settings UI for Phase B policies:** All 8 clinic policy fields are persisted and validated via `PATCH /scheduling-settings`, while a dedicated Settings UI form for editing those 8 fields is not yet added.
- **Real-time SSE auth in browser:** Backend exposes tenant-scoped `GET /patient-queue/stream`; the frontend queue screen uses controlled 5-second polling so bearer Authorization headers work seamlessly through nginx without leaking tokens in query strings.
- **Staging / handset verification:** Physical WhatsApp handset verification for native buttons/lists and live end-to-end Phase B WhatsApp messages remains **`NOT VERIFIED`** (no test WhatsApp number paired to staging).
- **Pre-existing E2E mismatch (untouched):** `frontend/e2e/notifications.spec.ts:40`.

---

## 6. Rollback Procedure & Production Readiness

### Rollback
- Migration `20270109000000` is strictly additive (new tables, nullable/defaulted columns, enum additions). Rolling back application containers to the previous `clinic-backend`/`clinic-frontend` tags restores prior behavior safely without dropping any tables or data.
- `clinic-openwa-gateway-1` was never modified; no gateway rollback is required.

### Production Readiness Decision
- **Phase B core APIs, database, RLS, workers, and dashboard UI (under `OPENWA_INTERACTIVE_MODE=fallback`):** **READY** for controlled staff/staging verification.
- **Full WhatsApp automated waitlist/queue handset workflows & native buttons/lists:** **HOLD** until direct offer-reply routing in WhatsApp is wired, templates are published/approved, and a dedicated test WhatsApp number passes physical handset verification.

# DocDin (MyClinic) Phase B — Architecture Audit Report

**Date:** 2026-12-30  
**Repository:** `/home/essence/Documents/clinic_automation` (branch `feature/docdin-frontend-transformation`, base `3655eb6`)  
**Scope:** Waiting-list Management, Walk-in Appointments, Patient Check-in, Daily Patient Queue Management, and No-show Management.

---

## 1. Existing Modules Inspected

### Backend (`backend/src/`)
| Layer | Existing Asset | Reuse Strategy for Phase B |
|---|---|---|
| Core Models | `Appointment`, `AppointmentHold`, `AppointmentStatusLog`, `AppointmentCancellation`, `AppointmentRescheduleRequest`, `SchedulingSettings` ([schema.prisma](file:///home/essence/Documents/clinic_automation/backend/prisma/schema.prisma)) | Keep all existing `AppointmentStatus` values and `APPOINTMENT_TRANSITIONS` unchanged. Add operational fields (`isWalkIn`, `priority`, `visitReason`, `checkInStatus`) or additive linked tables (`WaitingListEntry`, `WaitingListOffer`, `PatientCheckIn`, `QueueSequence`, `QueueEntry`, `NoShowReview`) so booking history and operational queue state never conflict. |
| Scheduling | `AvailabilityService` (`find`, `assertFree`), `planDay`, `freeSlots`, `lockDoctor`, `OCCUPYING`, `timezoneOf`, `settingsOf` ([availability.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/scheduling/availability.service.ts), [settings.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/scheduling/settings.ts)) | **Single availability engine.** Waitlist matching, waitlist acceptance, walk-in booking, and late-arrival checks all call `AvailabilityService.find` / `assertFree` inside the same PostgreSQL transaction. Extend `SchedulingSettings` with clinic-configurable Phase B rules (`waitlistOfferExpiryMinutes`, `walkInDailyCapacityPerDoctor`, `earlyCheckInMinutes`, `lateGraceMinutes`, `selfCheckInEnabled`, `noShowGraceMinutes`, `autoFlagNoShowReview`, `queuePriorityOrdering`). |
| Appointments | `AppointmentsService`, `AppointmentsLifecycleService`, `NumberingService`, `IdempotencyService`, `APPOINTMENT_TRANSITIONS` ([appointments.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/appointments/appointments.service.ts), [appointments-lifecycle.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/appointments/appointments-lifecycle.service.ts)) | Extend `AppointmentSource` enum with `WALK_IN`. Walk-ins create real `Appointment` rows through `AppointmentsService` (conflict checks + `appointments_no_overlap` exclusion constraint + Google Calendar sync queue). Cancel/reschedule/hold-expiry hooks trigger waitlist slot matching (`WaitingListService.onSlotReleased`). |
| Workers & Outbox | `appointments-worker.ts` (30s interval), `notification-worker` (BullMQ), `OutboxService`, `AutomationService` ([appointments-worker.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/appointments/appointments-worker.ts), [outbox.service.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/notifications/outbox.service.ts)) | Reuse the existing periodic worker (`appointments-worker.ts`) to expire stale `WaitingListOffer` rows (releasing temporary `AppointmentHold`s and offering the next eligible entry), match released slots, and flag overdue confirmed appointments as `NoShowReview` (`ELIGIBLE_FOR_REVIEW`). Reuse `OutboxService` + `AutomationService` for bilingual WhatsApp/in-app notifications respecting consent (`getConsentState`) and `STOP`. |
| WhatsApp | `WhatsappBookingService`, `OpenWaWebhookService`, `WhatsappWebhookService`, `whatsapp-copy.ts` | Extend booking flow so when no slot is available, patients are offered explicit waitlist registration (`Yes, join waiting list` / `Choose another time` / `Talk to reception`), waitlist offer acceptance/decline via stable option IDs, and secure self-check-in verification (never accepting bare appointment numbers alone). |
| Security & RLS | `permissions.ts` (`CLINIC_ADMIN`, `DOCTOR`, `RECEPTIONIST`; Super Admin absent), `DbService` scoped RLS (`clinic_app` non-bypass), `AuditService`, `CryptoService` | Every new table uses `ENABLE` + `FORCE ROW LEVEL SECURITY`, composite `(tenant_id, ...)` foreign keys, `tenant_isolation` policies, and `clinic_app` grants. Enforce branch visibility (`appointment-visibility.ts`) and doctor own-queue scoping (`doctor.membershipId === ctx.membershipId`). |
| Real-time | No WebSocket gateway currently mounted; API uses NestJS Express HTTP. | Provide an authenticated, tenant-scoped **Server-Sent Events (SSE)** stream endpoint (`GET /patient-queue/stream`) backed by an in-process emitter + PostgreSQL polling fallback (5s refetch) in the frontend so queue updates work seamlessly behind nginx and across multi-replica deployments. |

### Frontend (`frontend/src/`)
- Navigation defined in `CLINIC_NAV` ([shell.tsx](file:///home/essence/Documents/clinic_automation/frontend/src/components/shell.tsx)): Workspace (`Today`, `Calendar`, `Appointments`, `Approvals`, `My schedule`), Care & People (`Patients`, `WhatsApp inbox`, `Analytics`, `Doctors`, `Leave`, `Holidays`), Administration (`Branches`, `Staff`, `Activity history`, `Settings`).
- New navigation entries (without duplicating `Appointments`):
  - `Patient queue` (`/queue`, `appointment:read`, Workspace)
  - `Waiting list` (`/waiting-list`, `appointment:manage`, Care & People)
  - `No-show review` (`/no-shows`, `appointment:manage`, Care & People)
- Extend `Appointments` page (`New Walk-in` modal reusing patient search) and `Appointment` detail page (arrival status, check-in/out actions, queue number & position, walk-in badge, no-show review status, waitlist linkage).
- Extend `Settings` (or dedicated tab in Settings) with Phase B operational policies.

---

## 2. Gap Analysis & Key Design Decisions

1. **Zero duplicate booking engines:** Walk-ins and accepted waitlist offers create standard `Appointment` rows inside `DbService.tenant` transactions guarded by `AvailabilityService.assertFree` and `appointments_no_overlap`.
2. **Existing `AppointmentStatus` preserved:** Operational check-in/queue states (`SCHEDULED`, `CHECKED_IN`, `WAITING`, `CALLED`, `IN_CONSULTATION`, `COMPLETED`, `CANCELLED`, `NO_SHOW`) live in `QueueEntry` & `PatientCheckIn`, separate from booking lifecycle states (`PENDING_APPROVAL`, `CONFIRMED`, `COMPLETED`, `NO_SHOW`, `CANCELLED`, etc.).
3. **Atomic concurrency guarantees:**
   - **Waitlist acceptance:** Conditional `UPDATE waiting_list_offers ... WHERE status = 'OFFER_SENT' AND expires_at > now()`, `lockDoctor`, `AvailabilityService.assertFree`, hold consumption, and `Appointment` creation in a single transaction.
   - **Queue numbering:** Dedicated `queue_sequences` counter table `(tenant_id, branch_id, doctor_profile_id, date_key)` updated with `INSERT ... ON CONFLICT DO UPDATE SET last_value = last_value + 1 RETURNING last_value` (same pattern as existing `appointment_sequences`).
   - **Call-next:** `SELECT ... FOR UPDATE SKIP LOCKED` ordered by configured priority policy + `arrival_at ASC` so two receptionists cannot call the same patient simultaneously.
4. **No silent medical triage or automatic punitive actions:**
   - Priority (`NORMAL`, `PRIORITY`, `EMERGENCY`) is assigned manually by authorized staff only; no symptom-based auto-classification.
   - Overdue appointments enter `NoShowReview` (`ELIGIBLE_FOR_REVIEW`), never automatically marked confirmed `NO_SHOW` unless staff confirms with a reason (or an explicitly configured clinic policy is reviewed).
   - Excused absences are tracked separately (`EXCUSED_ABSENCE`) and excluded from confirmed no-show rate numerator.
5. **Privacy & Consent:**
   - Self-check-in requires a CSPRNG signed/hashed token (`check_in_token_hash`, SHA-256) or verified WhatsApp phone ownership — never a bare appointment number.
   - All WhatsApp notifications go through `OutboxService` + `AutomationService` with `getConsentState` checks and `STOP` suppression.
   - No plaintext phone numbers or clinical notes in logs, queue views, or WhatsApp messages.
6. **Production OpenWA gateway untouched:** `clinic-openwa-gateway-1` and `OPENWA_INTERACTIVE_MODE=fallback` remain unchanged. Native interactive buttons/lists remain `HOLD` pending physical handset verification.

---

## 3. Planned Additive Migration

Migration name: `20270109000000_phase_b_operations_waitlist_walkin_checkin_queue_noshow`
- Enum additions: `AppointmentSource` += `'WALK_IN'`.
- New enums: `WaitlistStatus`, `WaitlistOfferStatus`, `QueuePriority`, `QueueStatus`, `CheckInMethod`, `NoShowReviewStatus`, `NoShowReason`.
- Columns on `scheduling_settings`: `waitlist_offer_expiry_minutes`, `walk_in_daily_capacity_per_doctor`, `early_check_in_minutes`, `late_grace_minutes`, `self_check_in_enabled`, `no_show_grace_minutes`, `auto_notify_waitlist`, `queue_priority_first`.
- Columns on `appointments`: `priority` (`QueuePriority`, default `NORMAL`), `is_walk_in` (`Boolean`, default `false`), `visit_reason` (`VarChar(160)`), `waitlist_entry_id` (`Uuid`, nullable).
- New RLS-protected tables (with composite `(tenant_id, ...)` FKs, `ENABLE`/`FORCE ROW LEVEL SECURITY`, `tenant_isolation`, `clinic_app` grants):
  1. `waiting_list_entries`
  2. `waiting_list_offers`
  3. `patient_check_ins`
  4. `queue_sequences`
  5. `queue_entries`
  6. `no_show_reviews`

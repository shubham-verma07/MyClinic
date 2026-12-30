# DocDin Phase 1 — Smart Clinic Booking, Bilingual WhatsApp, Family Patients & Approval Reliability

Date: 2026-12-30  
Branch: `feature/docdin-frontend-transformation`

## 1. Architecture Inspected

- `AGENTS.md`, `GEMINI.md`, `PRODUCT.md` (DocDin conventions: React 19 + Vite + Tailwind v4 + shadcn/ui; NestJS + Prisma + PostgreSQL `FORCE ROW LEVEL SECURITY` + `AES-256-GCM` `TenantCipher` + BullMQ/outbox workers).
- Prisma schema & migrations (`backend/prisma/schema.prisma`, `backend/prisma/migrations/`).
- WhatsApp integration (`WhatsappBookingService`, `whatsapp-copy.ts`, `OpenWaProvider`, `OpenWaWebhookService`, `MetaCloudApiProvider`, `WhatsappWebhookService`, `WhatsappService`).
- Appointments & scheduling (`AppointmentsService`, `AppointmentsLifecycleService`, `AvailabilityService`, `engine.ts`, `rules.ts`, `settings.ts`).
- Patients, privacy & consent (`PatientsService`, `consent.ts`, `privacy.dto.ts`).
- Notifications (`notification-events.ts`, `automation.service.ts`, `notifications.service.ts`, `template-renderer.ts`).
- Frontend pages (`appointments.tsx`, `approvals.tsx`, `appointment.tsx`, `appointment-dialogs.tsx`, `patients.tsx`, `patient.tsx`, `patient-form.tsx`, `whatsapp.tsx`, `whatsapp-inbox.tsx`, `doctors.tsx`, `notifications-admin.tsx`).

## 2. Conditional Location & Doctor Selection (No Obvious Questions Asked)

Implemented dynamically against live tenant DB state and `AvailabilityService.find()` (zero hardcoded IDs):

- **Locations (`startBooking()`)**:
  - `0` active branches → stops booking with `noBranches` message (no appointment created).
  - `1` active branch → **auto-selects** that branch without prompting `SELECT_BRANCH` and runs `promptDoctors()`.
  - `>1` active branches → prompts `SELECT_BRANCH` (`"Please select your preferred clinic location."` / Hindi equivalent, paginated).
- **Doctors (`promptDoctors()`)**:
  - Counts only `isActive = true` doctors with `membership.status = 'ACTIVE'` assigned to the chosen branch (or unassigned = all branches) who have **≥1 open slot** in the next 14 days (respecting schedules, breaks, leaves, holidays, conflicts, Google Calendar busy periods).
  - `0` eligible doctors → stops booking with `noDoctors` message and reception contact guidance.
  - `1` eligible doctor → **auto-selects** that doctor without prompting `SELECT_DOCTOR` and jumps directly to `promptDates()`.
  - `>1` eligible doctors → prompts `SELECT_DOCTOR` with doctor name, specialty, and next open date.
- **Combinations covered**: `1 branch + 1 doctor` (skips both), `1 branch + >1 doctor` (doctor only), `>1 branch + 1 doctor at selected branch` (branch only), `>1 branch + >1 doctor` (both). Final confirmation summary always displays the auto-selected clinic, branch/location, doctor, patient, date, and time.

## 3. Bilingual WhatsApp Experience & OpenWA Capability

- First contact (when no language is saved) sends the bilingual greeting (`buildLanguagePrompt()`):
  - English: `"Welcome to {{clinicName}}! Which language would you prefer?"`
  - Hindi: `"नमस्ते! {{clinicName}} में आपका स्वागत है। आप किस भाषा में बात करना चाहेंगे?"`
  - Options: `English` (`lang:en`), `हिंदी` (`lang:hi`).
- Saved in `whatsapp_conversations.language`, `patients.preferred_language`, and `notification_preferences.locale`. Changeable anytime via Main Menu (`6 — Change Language` / `भाषा बदलें`).
- **No WhatsApp Polls**: OpenWA v0.42.1 (`baileys`) was verified directly inside the running container to lack outbound button/list endpoints (`send-buttons`, `send-list`, `send-interactive`), so `OpenWaProvider` delivers clean numbered plain-text fallback prompts. `MetaCloudApiProvider` implements native reply buttons and list messages when `WHATSAPP_PROVIDER=meta`.
- Handles duplicate webhooks, legacy `poll.vote` migration, legacy `{ id, label }` stored options (`normalizeStoredOptions`), strict numeric bounds in `pickOption()`, expired sessions, `0`/keyword restart, and OpenWA downtime.

## 4. Patient Matching, Suggestions & Family-Member Booking

- Uses existing `AES-256-GCM` `phone_encrypted` and HMAC-SHA256 blind index `phone_index` (no plaintext phones logged; `pushName` never overwrites names; family members are never merged).
- **Verified phone (`≥1` record with `isVerified = true`)**: Displays `SELECT_PATIENT` with minimal `{ fullName — Relationship }` rows for verified records + `Book for a new family member` (zero appointment details shown).
- **Unverified existing phone (`isVerified = false` only)**: Hides registered names and asks `SELECT_BOOKING_TARGET` (`अपने लिए` / `परिवार के सदस्य के लिए` or English equivalents).
- **New family member**: Asks full name (`FAMILY_NAME`) and relationship (`FAMILY_RELATIONSHIP`: `Father`, `Mother`, `Spouse`, `Child`, `Other`). Exact normalized-name collisions enter `FAMILY_DISAMBIGUATE` (DOB check or reception handoff). Distinct patients create separate `patients` rows sharing `phone_index`.
- **Dashboard**: `patient-form.tsx` adds optional `Relationship`, `patient.tsx` adds **Family members sharing this contact number** panel, `appointments.tsx`/`appointment.tsx` show relationship badges, `Possible duplicate` warnings, and **Change patient** reassignment (`POST /api/v1/appointments/:id/reassign-patient` with audit trail).

## 5. Duplicate Booking Policy & Rebooking Rules

- Enforced both after patient selection (`proceedOrBlockDuplicateForPatient`) and transactionally inside `AppointmentsService.createExternalBooking()` under `pg_advisory_xact_lock(tenantId:patient:patientId)`.
- Blocks duplicate active bookings (`PENDING_APPROVAL`, `CONFIRMED`, `RESCHEDULE_REQUESTED` with `endsAt > now`) for the **same `patient_id`** across both same date and different dates.
- Allows separate bookings for **different family members** sharing the same WhatsApp number (same or different date).
- Terminal statuses (`COMPLETED`, `CANCELLED`, `REJECTED`, `NO_SHOW`, `EXPIRED`) allow rebooking; `bookingAttemptId` nonce prevents stale idempotency replay when rebooking the exact same slot after cancellation while keeping confirmation double-taps idempotent.
- Privacy guard: appointment details are hidden when multiple unverified profiles share a phone number.
- Reception contact uses real configured `clinic.phone` / `branch.phone` (no hardcoded numbers; `https://wa.me/<digits>` added only for valid E.164).

## 6. Consent, Privacy Notice & Notifications

- `consent_records` keeps `TREATMENT`, `APPOINTMENT_MESSAGES`, `RECORD_SHARING`, and `MARKETING` separate; `privacy_notices` tracks legal notice publication separately (`consent_granted_needs_notice` CHECK constraint enforced — zero fabricated consent).
- `getConsentState()` distinguishes `GRANTED`, `OPTED_OUT`, `WITHDRAWN`, `PRIVACY_NOTICE_MISSING`, `NOT_GRANTED`.
- `AutomationService.deliverById()` classifies `BOOKING_TRANSACTIONAL`, `APPOINTMENT_UPDATE`, `REMINDER`, and `OTHER`, returning exact `NO_PRIVACY_NOTICE` vs `NO_MESSAGE_CONSENT` codes.
- `handleMyAppointments()` (inbound self-service `My Appointments`, `Reschedule`, `Cancel`) is never blocked by missing privacy notices — only by explicit `STOP` suppressions.
- `STOP` replies in the patient's saved language (`hi`/`en`); `START` reports exact suppression/notice state without trapping patients in a loop.
- Outbox tracks `QUEUED`, `ACCEPTED`, `SENT`, `DELIVERED`, `READ`, `FAILED`, `SKIPPED`, `SUPPRESSED`, `CANCELLED`, with retries/backoff, `wa-direct` in-band dedupe, and authorized manual retry (`POST /api/v1/notification-deliveries/:id/retry`).

## 7. Approval Slot Conflict Root Cause (`SUNRISEFAM-20261230-000003`)

Live DB & log inspection of `SUNRISEFAM-20261230-000003` (`07:15–07:30Z` / `12:45–1:00 pm IST`) proved:
- Doctor `buffer_minutes = 0`, `consultation_minutes = 15`, no leaves, no holidays, no holds, no Google Calendar busy periods, and `SUNRISEFAM-20261230-000002` ended cleanly at `07:15:00Z`.
- Booking was created at `07:14:48Z` with `approval_expires_at = 07:29:48Z` (15 minutes later — *after* `starts_at`).
- Clicking **Approve** after `07:15:00Z` triggered `assertFree()` → `freeSlots(..., { now })`, which filters out `slot.start < now` and threw `SLOT_TAKEN`.
- Additionally, `approve()` did not purge expired `appointment_holds` before calling `assertFree()`, and `describeSlotConflict()` fell through to the generic `"Cannot approve: this slot conflicts with another appointment, hold, or schedule rule."` with zero alternative slots.

**Fix implemented** (`appointments-lifecycle.service.ts` + `approvals.tsx`):
- `approve()` now purges expired `appointment_holds` before `assertFree()`.
- `describeSlotConflict()` now reports exact reasons (`PAST_START`, `INACTIVE`, `LEAVE`, `HOLIDAY`, `OUTSIDE_HOURS`, `EXTERNAL_BUSY`, `APPOINTMENT_OVERLAP`, `ACTIVE_HOLD`, `SCHEDULE_MISMATCH`) **and** returns up to 5 real upcoming `alternativeSlots` (non-PII).
- `approvals.tsx` displays the specific reason and next open alternative times inline alongside `Suggest alternative`.

## 8. Database Migrations Applied

1. `20270106000000_whatsapp_interactive_and_lifecycle_diff`: `scheduling_settings.require_cancel_reason`, `appointment_reschedule_requests.previous_doctor_profile_id` / `proposed_doctor_profile_id`.
2. `20270107000000_family_member_booking_and_relationship`: `patients.family_relationship`, `patients.contact_owner_patient_id`, `patients_tenant_id_contact_owner_patient_id_idx`, `appointments_tenant_id_patient_id_status_ends_at_idx`.

## 9. Key Files Changed

- **Schema/Migrations**: `backend/prisma/schema.prisma`, `backend/prisma/migrations/20270106000000_...`, `backend/prisma/migrations/20270107000000_...`
- **WhatsApp**: `whatsapp-provider.interface.ts`, `openwa.provider.ts`, `openwa.mapper.ts`, `openwa.client.ts`, `openwa.webhook.service.ts`, `meta-cloud-api.provider.ts`, `whatsapp.client.ts`, `whatsapp-webhook.service.ts`, `whatsapp-copy.ts`, `whatsapp-booking.service.ts`, `whatsapp.service.ts`, `whatsapp.dto.ts`
- **Appointments/Scheduling/Privacy/Notifications**: `appointments.service.ts`, `appointments-lifecycle.service.ts`, `appointments.controller.ts`, `appointments.dto.ts`, `patients.service.ts`, `consent.ts`, `privacy.dto.ts`, `audit.service.ts`, `settings.ts`, `scheduling.dto.ts`, `notification-events.ts`, `automation.service.ts`, `notifications.service.ts`, `notifications.controller.ts`, `outbox.service.ts`, `template-renderer.ts`
- **Frontend**: `types.ts`, `appointments.ts`, `notifications.ts`, `patient-form.tsx`, `patient.tsx`, `appointments.tsx`, `appointment.tsx`, `appointment-dialogs.tsx`, `approvals.tsx`, `doctors.tsx`, `whatsapp.tsx`, `whatsapp-inbox.tsx`
- **Tests**: `phase1-smart-booking.spec.ts`, `whatsapp-family-booking.spec.ts`, `whatsapp-automation-bilingual.spec.ts`, `openwa.spec.ts`, `whatsapp.spec.ts`, `patient-whatsapp-crm.spec.ts`, `access-control.spec.ts`, `openwa.unit.spec.ts`, `notifications.test.ts`

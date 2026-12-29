# Phase 3: appointments and booking

Branch `feature/phase-3-appointment-booking`.

## Status

| Area | Contents | Status |
|---|---|---|
| Schema & migration | `20261229000000_appointments_and_booking`, 5 new forced-RLS tables, clinic code backfill & lock triggers | Done |
| Booking engine | Availability with appointment types, checkout holds, `Idempotency-Key` replay, transactional `CLINICCODE-YYYYMMDD-NNNNNN` numbering | Done |
| Lifecycle & approvals | 8-state machine, RBAC + `approvesAppointments`, inline/worker expiry, reschedule requests, `suggest-alternative`, cancellations | Done |
| Patient enhancements | Extended profile fields, `GET /clinic/patients/search`, `GET /clinic/patients/:id/appointments`, duplicate phone warning, `POST /clinic/patients/:id/merge` | Done |
| Background worker | `appointment-worker` Docker service (`npm run appointments:worker`) | Done |
| Web screens | Appointments list, appointment detail, approvals queue, booking dialog, action/reschedule/cancel/merge dialogs, calendar appointment numbers & status badges, staff `approvesAppointments` toggle | Done |
| Tests & verification | See `docs/PHASE-3-TEST-REPORT.md` (written after E2E completes) | Pending E2E |

Out of scope for Phase 3 (deferred): WhatsApp Cloud API delivery, Google Calendar OAuth sync, live email delivery, and billing. `OutboxService` writes `INTERNAL` events for Phase 3 transitions and keeps the `WHATSAPP` enqueue method ready for Phase 4; the worker skips `WHATSAPP` rows unless given a custom delivery handler.

## Where things are

| Path | Contents |
|---|---|
| `backend/src/modules/appointments` | Controller, DTOs, booking service, lifecycle service, visibility rules, idempotency, numbering, worker, transition port |
| `backend/src/modules/notifications/outbox.service.ts` | Transactional outbox for `INTERNAL` appointment events and future `WHATSAPP` jobs |
| `backend/src/scripts/appointment-worker.ts` | CLI entry point invoked by the `appointment-worker` container |
| `backend/src/modules/privacy` | Patient search, extended profile fields, duplicate phone check, patient appointments, merge, merged-consent resolution |
| `backend/src/modules/scheduling` | Calendar read model (zero-PII with appointment numbers/source/status), scheduling settings for Phase 3 rules, hold/availability locking |
| `backend/prisma/migrations/20261229000000_appointments_and_booking` | Phase 3 schema, constraints, triggers, grants, and RLS policies |
| `frontend/src/pages/clinic` | `appointments.tsx`, `appointment.tsx`, `approvals.tsx`, plus updates to `calendar.tsx`, `overview.tsx`, `patient.tsx`, `patients.tsx`, `doctors.tsx`, `staff.tsx` |
| `frontend/src/components` | `book-appointment-dialog.tsx`, `appointment-dialogs.tsx`, `day-timeline.tsx` |
| `frontend/src/lib/appointments.ts` | Expiry countdown, status labels, action helpers, `Idempotency-Key` generator |

## Schema and migration (`20261229000000_appointments_and_booking`)

Five new tenant-owned tables were added, each with `tenant_id`, composite `(tenant_id, id)` foreign keys where referencing child rows, `ENABLE` + `FORCE ROW LEVEL SECURITY`, and a `tenant_isolation` policy:

| Table | `clinic_app` privileges | Purpose |
|---|---|---|
| `appointment_sequences` | `SELECT, INSERT, UPDATE` | Per-clinic, per-date counter for immutable appointment numbers |
| `appointment_status_logs` | `SELECT, INSERT` (append-only) | Every status transition with actor, reason, and metadata |
| `appointment_reschedule_requests` | `SELECT, INSERT, UPDATE` | Pending/decided slot change proposals with `previous_status` and `hold_id`; partial unique index enforces at most one `PENDING` request per appointment |
| `appointment_cancellations` | `SELECT, INSERT` (append-only) | Cancellation record per appointment (`UNIQUE (tenant_id, appointment_id)`) |
| `idempotency_records` | `SELECT, INSERT, UPDATE, DELETE` | 24-hour cached responses for `(tenant_id, scope, idempotency_key)` |

Existing tables updated in the same migration:

- `clinics`: added unique `code VARCHAR(10)` with `CHECK (code ~ '^[A-Z0-9]{2,10}$')`. Existing clinics are backfilled collision-free from `slug` (uppercased alphanumeric, minimum 2 chars padded with `X`, base-36 suffix on collision). Trigger `clinics_protect_code` blocks changing `code` once any appointment exists for that clinic.
- `memberships`: added `approves_appointments BOOLEAN NOT NULL DEFAULT false`.
- `patients`: added `address_line`, `city`, `date_of_birth`, `email` (lowercase `CHECK`), `gender` (`PatientGender`), `is_active`, `merged_into_id` (self-FK + no-self-merge `CHECK`), `postal_code`, `state`. Added `MERGE` to `PatientAccessAction`.
- `appointments`: replaced `AppointmentStatus` enum atomically so `REQUESTED` maps to `PENDING_APPROVAL` and `RESCHEDULE_REQUESTED` is included in `appointments_no_overlap`. Added `appointment_number` (backfilled as `LEGACY-YYYYMMDD-NNNNNN`, protected by trigger `appointments_protect_number`), `appointment_type`, `approval_expires_at`, `cancellation_reason`, `cancelled_at`, `cancelled_by`, `completed_at`, `created_by`, `decided_at`, `decided_by`, `decision_reason`, `no_show_at`, `notes`, `reschedule_count` (non-negative `CHECK`), and `source` (`AppointmentSource`).
- `appointment_holds`: added nullable `appointment_id` (cascade FK to `appointments`) and `kind` (`HoldKind`: `CHECKOUT`, `APPROVAL`, `RESCHEDULE`).
- `scheduling_settings`: added `appointment_types` (JSONB), `approval_expiry_minutes` (default `15`, 5–1440), `max_reschedules_per_appointment` (default `3`, 0–20), `patient_cancel_cutoff_minutes` (default `60`, 0–10080), `require_approval_for_external` (default `true`), `require_approval_for_staff` (default `true`), `reschedule_policy` (default `APPROVAL`).
- `notification_jobs`: added `DEAD` and `SKIPPED` to `NotificationStatus`; added `event_type`, `last_error`, `locked_at`, `max_attempts` (default `5`, `>= 1`), and `processed_at`.

To let the `SECURITY DEFINER` trigger `app.protect_clinic_code()` inspect `public.appointments` under `FORCE ROW LEVEL SECURITY` (even from platform scope or when the owner role lacks `BYPASSRLS`), the migration adds policy `appointments_owner_select` (`FOR SELECT TO CURRENT_USER USING (true)`).

## Background worker (`appointment-worker`)

`docker-compose.yml` runs a dedicated `appointment-worker` service using the restricted `clinic_app` role (`APP_DATABASE_URL`). Every `APPOINTMENT_WORKER_INTERVAL_SECONDS` (default `30`), it runs `npm run -s appointments:worker`, executing `runAppointmentWorkerTick()` one clinic at a time without widening RLS:

1. Expires overdue `PENDING_APPROVAL` appointments (`approval_expires_at <= now`) using `FOR UPDATE SKIP LOCKED` in `doctor_profiles` -> `appointments` lock order.
2. Expires overdue `PENDING` reschedule requests (`expires_at <= now`), releases their holds, and restores `previous_status` (or transitions to `EXPIRED` if `previous_status` was `PENDING_APPROVAL` and `approval_expires_at <= now`).
3. Purges expired `appointment_holds` and `idempotency_records`.
4. Claims due `INTERNAL` `notification_jobs` rows (including stale `PROCESSING` locks older than 5 minutes), dispatches them with lease fencing, exponential backoff (`min(30s * 2^attempts, 1h)`), and `DEAD` marking when `attempts >= max_attempts`.

## Web screens

| Route | Component | Purpose |
|---|---|---|
| `/c/:clinicId/appointments` | `AppointmentsPage` | KPI summary, filters (date, doctor, branch, status, source, search), paginated list with masked phones, book button |
| `/c/:clinicId/appointments/:appointmentId` | `AppointmentPage` | Full details with decrypted phone (logs `VIEW`), expiry countdown chips, lifecycle actions, reschedule requests, cancellation, status history |
| `/c/:clinicId/approvals` | `ApprovalsPage` | Pending-approval queue ordered soonest expiry first, urgency countdown, approve/reject/suggest-alternative actions |
| `/c/:clinicId/calendar` | `CalendarPage` | Zero-PII day/week/month view showing occupied slots, appointment numbers, source, status, and optional cancelled toggle |
| `/c/:clinicId/patients`, `/patients/:patientId` | `PatientsPage`, `PatientPage` | Extended fields, duplicate phone prompt, appointment buckets (`upcoming`, `history`, `cancelled`, `all`), merge dialog |
| `/c/:clinicId/staff` | `StaffPage` | Individual `approvesAppointments` toggle for receptionists |
| `/c/:clinicId/settings` -> Scheduling rules | `RulesDialog` | Configure approval expiry, staff/external approval defaults, reschedule policy/limits, cancel cutoff, and appointment types |

## Decisions

- **No hard deletes on appointments.** Cancellations update status and append to `appointment_cancellations` and `appointment_status_logs`.
- **No PII in outbox or idempotency storage.** `notification_jobs.payload` holds IDs and non-sensitive metadata only; `idempotency_records.response_body` stores masked patient phones.
- **Zero-PII calendar preserved.** Calendar endpoints expose `appointmentNumber`, `source`, `status`, `branchId`, and times, never patient names or phone numbers.
- **Merged patients retain history and consent.** Merging moves appointments to the surviving patient, marks the source inactive with `merged_into_id`, and `consent.ts` evaluates consent across the target and merged records (with `WITHDRAWN` winning ties on equal timestamps).
- **Platform `clinics.code` locks on first booking.** Prevents appointment number prefix drift after numbers are issued.

## Deferred items

- WhatsApp Cloud API inbound/outbound integration and consent-gated reminder delivery.
- Google Calendar OAuth two-way sync (`google_event_id` column and `google_calendar_accounts` table exist, no sync code).
- Live email notifications for appointment events.
- Billing and subscription management.

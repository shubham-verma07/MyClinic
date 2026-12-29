# Appointment booking engine

Covers availability lookup, short-lived checkout holds, `Idempotency-Key` replay semantics, transactional appointment numbering, duration precedence, and the transactional outbox.

## Availability

`GET /api/v1/appointments/availability` wraps `AvailabilityService.find` with appointment-type resolution. Callers pass `doctorId`, optional `branchId`, optional `from`/`to` (defaults to today through +6 days, maximum 31 days), and optional `appointmentType` or `duration` (5–240 minutes).

Slots are never stored; they are computed on read from approved weekly schedules, single-day overrides, breaks, approved leave, active holidays, occupying appointments (`PENDING_APPROVAL`, `CONFIRMED`, `RESCHEDULE_REQUESTED`), and unexpired holds. A read snapshot is never trusted at booking time: every booking, hold, reschedule, and approval re-runs `AvailabilityService.assertFree` inside the write transaction after locking the doctor row.

## Duration precedence

Slot duration is resolved in this order:

1. Configured `appointmentType` duration from `scheduling_settings.appointment_types` (matched case-insensitively by `code`; unknown codes return `400 UNKNOWN_APPOINTMENT_TYPE`).
2. Explicit `duration` query parameter (availability endpoint only) or existing appointment duration (`endsAt - startsAt`) when rescheduling without specifying `appointmentType`.
3. Effective schedule's `consultationMinutes` (`OVERRIDE` or active `WEEKLY`).
4. Doctor profile's `consultationMinutes` (default `15`).

On `POST /api/v1/appointments/holds` and `POST /api/v1/appointments`, if `appointmentType` is omitted or `null`, duration falls through to step 3/4. Buffer (`bufferMinutes`) and step interval (`slotIntervalMinutes`) follow the same schedule-over-profile fallback, with step clamped to at least `consultation + buffer`.

## Checkout holds

`POST /api/v1/appointments/holds` reserves a slot for 10 minutes (`HOLD_MINUTES = 10`, `kind = 'CHECKOUT'`).

- Validates doctor existence, branch existence and active status (`409 BRANCH_INACTIVE`), and caller branch scope.
- Locks the doctor row, deletes expired holds for that doctor, calls `assertFree`, and inserts into `appointment_holds`.
- Overlapping holds or appointments fail with `409 SLOT_TAKEN`.

`DELETE /api/v1/appointments/holds/:id` releases a hold only if `kind = 'CHECKOUT'`; reschedule holds cannot be released via that route (`409 HOLD_NOT_RELEASABLE`).

When booking with `holdId`:

1. Hold must exist, have `kind = 'CHECKOUT'` (`409 HOLD_INVALID`), and not be expired (`409 HOLD_EXPIRED`).
2. `doctorProfileId`, `branchId`, and `startsAt` must match the request (`409 HOLD_MISMATCH`).
3. Inside the same transaction, the hold is deleted, any other expired holds for that doctor are purged, `assertFree` runs under `lockDoctor`, and the appointment is inserted.

## Booking flow and sources

`POST /api/v1/appointments` accepts `ADMIN`, `RECEPTIONIST`, or `INTERNAL_API` as optional `source`. Staff calls cannot supply `WHATSAPP` or `ONLINE` (`400 EXTERNAL_SOURCE_FORBIDDEN`). When omitted, `source` defaults to `ADMIN` for `CLINIC_ADMIN` callers and `RECEPTIONIST` otherwise.

`AppointmentsService.createWithScope` supports `allowExternalSource: true` for future trusted Phase 4 callers (WhatsApp/online booking). External sources evaluate `scheduling_settings.requireApprovalForExternal`; staff calls always evaluate `scheduling_settings.requireApprovalForStaff`. When approval is required, the appointment starts as `PENDING_APPROVAL` with `approvalExpiresAt = now + approvalExpiryMinutes`; otherwise it starts as `CONFIRMED`.

Booking checks:

- Branch must exist and be active (`409 BRANCH_INACTIVE`), and be allowed for branch-scoped receptionists (`404 NOT_FOUND`).
- Patient must exist, not be erased (`409 PATIENT_ERASED`), not be merged (`409 PATIENT_MERGED`), and be active (`409 PATIENT_INACTIVE`).
- Writes `appointment_status_logs` (`fromStatus: null`), two `INTERNAL` outbox events (`appointment.created` plus either `appointment.pending_approval` or `appointment.approved`), an `audit_logs` entry (`appointment.created`), and a `patient_access_logs` entry (`UPDATE`).

## `Idempotency-Key` semantics

Supported via the `Idempotency-Key` request header on:

- `POST /api/v1/appointments` (scope `appointments.create`)
- `POST /api/v1/appointments/:id/approve` (scope `appointments.approve`)
- `POST /api/v1/appointments/:id/approve-reschedule` (scope `appointments.approve_reschedule`)

Rules implemented in `IdempotencyService`:

- Keys are trimmed; blank/absent keys bypass storage. Maximum length is 128 characters (`400 INVALID_IDEMPOTENCY_KEY`).
- Concurrent requests with the same `(tenantId, scope, key)` serialize on `pg_advisory_xact_lock(hashtextextended(tenantId:scope:key, 0))`.
- The request body is canonicalized (sorted object keys, ordered arrays, omitted `undefined`, `toJSON()` normalization) and hashed with SHA-256.
- Matching non-expired records replay the stored `statusCode` and `responseBody` without re-executing the mutation.
- Different request hash for an active key returns `409 IDEMPOTENCY_KEY_REUSED`.
- Records expire after 24 hours (`IDEMPOTENCY_TTL_MS`). Expired rows are deleted on reuse or purged by `appointment-worker`.
- On `approve` and `approve-reschedule`, authorization (`actorAccessOf`, scope check, `canApprove`) runs **before** reading `idempotency_records`, preventing unauthorized callers from probing or replaying cached responses.
- Cached `appointments.create` responses mask the patient phone number (`••••1234`), so decrypted phones are never persisted in `idempotency_records`.
- When inline expiry triggers on `approve` or `approve-reschedule`, the handler returns `{ statusCode: 409, body: ... }` instead of throwing so both the `EXPIRED`/restoration write and the idempotency record commit cleanly, and the service throws `409 APPOINTMENT_EXPIRED` or `409 RESCHEDULE_EXPIRED` afterward.

## Transactional numbering and `clinics.code` lock

Appointment numbers have the format `CLINICCODE-YYYYMMDD-NNNNNN`:

- `CLINICCODE`: `clinics.code`, 2–10 uppercase alphanumeric characters (`^[A-Z0-9]{2,10}$`).
- `YYYYMMDD`: scheduled start date in the **clinic's timezone** (`localDay(slot.startsAt, clinic.timezone)`), not UTC or server local time.
- `NNNNNN`: zero-padded to 6 digits; sequences above `999999` are not truncated (e.g., `1000000`).

Allocation inside the booking transaction (`NumberingService.next`):

1. Booking takes `SELECT id, code, timezone FROM clinics WHERE id = $tenantId FOR SHARE`, allowing concurrent bookings while blocking concurrent `clinics.code` updates (which take `FOR UPDATE` in `ClinicsService.update`).
2. `INSERT INTO appointment_sequences (tenant_id, date_key, last_value) VALUES (..., 1) ON CONFLICT (tenant_id, date_key) DO UPDATE SET last_value = appointment_sequences.last_value + 1 RETURNING last_value` allocates the next sequential integer atomically.
3. For `LEGACY` codes starting at `1`, it advances past any existing migration-backfilled `LEGACY-YYYYMMDD-NNNNNN` rows.

Immutability triggers:

- `clinics_protect_code` (`BEFORE UPDATE OF code ON clinics`, `SECURITY DEFINER`): raises `restrict_violation` (SQLSTATE `23001`, mapped to `409 CLINIC_CODE_LOCKED`) if any appointment exists for that clinic.
- `appointments_protect_number` (`BEFORE UPDATE OF appointment_number ON appointments`): rejects any change to `appointment_number`.

## `OutboxService`

`backend/src/modules/notifications/outbox.service.ts` writes `notification_jobs` rows inside the caller's database transaction so events only commit when the state change commits.

- `enqueueAppointmentEvent`: inserts with `channel = 'INTERNAL'`, `dedupeKey = "${appointmentId}:${eventType}:${statusLogId}"`, and `skipDuplicates: true`.
- Event types: `appointment.created`, `appointment.pending_approval`, `appointment.approved`, `appointment.rejected`, `appointment.reschedule_requested`, `appointment.rescheduled`, `appointment.cancelled`, `appointment.expired`, `appointment.completed`, `appointment.no_show`.
- Payloads contain IDs and non-sensitive metadata (`appointmentId`, `statusLogId`, `eventType`, `branchId`, `doctorProfileId`, `appointmentNumber`, `status`, `fromStatus`, `source`, `rescheduleRequestId`, `cancelledByRole`). Raw phone numbers and clinical notes are never included.
- `enqueue`: retained for `WHATSAPP` channel jobs (`NotificationOutbox` port) in a later phase.

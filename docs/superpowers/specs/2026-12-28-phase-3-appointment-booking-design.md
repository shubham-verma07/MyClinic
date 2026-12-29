# DocDin Phase 3 — Appointment Booking & Approval Management Engine Design

**Date:** 2026-12-28  
**Branch:** `feature/phase-3-appointment-booking` (branched from `main` at `8295356`, which includes Phase 1, Phase 2 doctor scheduling, and the DocDin UI redesign)  
**Status:** Final design (builder check completed; 9 calls recorded in §11)

---

## 1. Intent & Why

DocDin currently manages clinics, branches, staff, doctors, working schedules, breaks, leave, holidays, availability calculation, and encrypted patient records with consent/privacy APIs. However, clinics still cannot book, approve, reschedule, cancel, or complete appointments end-to-end.

Phase 3 turns the Phase 2 scheduling engine into a complete, concurrency-safe appointment booking and approval workflow for receptionists, clinic admins, and doctors — while laying secure, reusable API and outbox foundations for future WhatsApp booking (Phase 4) and Google Calendar sync without building those integrations yet.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Complete **Patient Management** on top of existing `patients` / `consent_records` / `patient_access_logs`: extra optional fields, active/inactive status, normalized mobile duplicate prevention via blind index, audited manual merge, and patient appointment history views.
- Reusable **Appointment Booking Engine** calling the Phase 2 `AvailabilityService` inside a PostgreSQL transaction across staff dashboards and internal APIs.
- Transactional, immutable, tenant-unique **appointment numbers** (`CLINICCODE-YYYYMMDD-000001`).
- Explicit **appointment status workflow** (`PENDING_APPROVAL`, `CONFIRMED`, `REJECTED`, `RESCHEDULE_REQUESTED`, `CANCELLED`, `COMPLETED`, `NO_SHOW`, `EXPIRED`) with append-only status history.
- **Approval management** with configurable approval deadline (default `15` minutes) and automatic expiry releasing reserved slots.
- **Double-booking prevention** using PostgreSQL doctor row locks, `btree_gist` exclusion constraints, `appointment_holds` cleanup, and request **idempotency keys**.
- **Rescheduling & cancellation** workflows with full history, configurable clinic policies, and soft state transitions (no hard deletes).
- **Clinic Admin, Receptionist, and Doctor appointment dashboards**, plus **appointment-aware calendar** (day/week/month) respecting privacy rules.
- **Transactional notification outbox** reusing `notification_jobs` with a dedicated PostgreSQL-authoritative worker loop (retry/backoff/failure tracking, idempotent processing, no external delivery yet).
- Full **Vitest + Supertest + Playwright + RLS + concurrency** test coverage and Phase 3 documentation + Swagger.

### Non-Goals
- Meta WhatsApp Cloud API or actual SMS/email delivery for appointment events.
- Google Calendar sync / OAuth workflows.
- Public patient-facing booking website.
- Medical diagnosis, clinical notes, or prescription management.
- Billing, invoicing, or payment collection.

### Anti-Goals (failures even if code runs)
- Duplicating existing tables (`consent_records`, `appointment_holds`, `notification_jobs`, `audit_logs`) or replacing Vitest with Jest.
- Allowing frontend-computed availability to bypass server-side transactional checks.
- Exposing patient names or full phone numbers in calendar views or list endpoints.
- Relying on Redis alone for double-booking prevention or appointment expiry correctness.
- Breaking Phase 1 or Phase 2 regression tests, RLS checks, or existing `/api/v1/clinic/patients/*` APIs.
- Silently overwriting original appointment times or hard-deleting appointments.

---

## 3. Constraints

- **Stack:** Preserve existing dependencies — Node.js 24, NestJS 12, Prisma 7.10.1 (`@prisma/adapter-pg`), PostgreSQL 18 (`btree_gist`), Redis 8, Vitest 5.1.2, Supertest, React 19, Vite 8, Tailwind CSS 4, shadcn/ui, React Router 8, TanStack Query 5, React Hook Form, Zod 4, Playwright + axe-core.
- **Privacy (DPDP Act 2023 posture; legal review still pending):**
  - `patients.phone_encrypted` (AES-256-GCM) and `patients.phone_index` (HMAC-SHA-256 blind index) stay encrypted/keyed; never store plaintext phone.
  - Lists/tables (patients list, appointments table) show **masked phone only** (`••••1234`). Full decrypted phone appears only on authorized detail views and logs to `patient_access_logs`.
  - Calendar endpoints **never** return patient names or phone numbers — only appointment ID, appointment number, status, doctor, branch, and times.
  - Every patient read/write/export/merge writes to `patient_access_logs`.
  - Before future outbound messages, `isConsented()` must be checked (outbox payload carries IDs/event metadata only, not unnecessary medical details or raw phone).
- **Multi-tenancy & RLS:** Every new clinic-owned table includes `tenant_id`, composite `(tenant_id, id)` FKs, `ENABLE` + `FORCE ROW LEVEL SECURITY`, and a `tenant_isolation` policy. `test/rls.spec.ts` enforces this automatically.
- **Auth & Routes:** Every route requires `@Public`, `@Authenticated`, `@SuperAdminOnly`, or `@RequirePermission` (deny-by-default). Every route must be documented in Swagger.
- **Design System:** Match DocDin Modern Healthcare tokens in `frontend/src/index.css` (Deep Teal `#0F4C5C`, Soft Mint `#E0F2F1`, Warm Coral `#E36414` never for small text, Red `#c62828` errors/conflicts only, Manrope/DM Sans, WCAG 2.2 AA goal / axe WCAG 2.1 A/AA automated checks).
- **Git & Secrets:** Work exclusively on `feature/phase-3-appointment-booking` (never push directly to `main`). `.env_old` is now ignored in `.gitignore`.
- **Docker:** `docker-compose.yml`, `docker-compose.dev.yml`, and `docker-compose.test.yml` must remain valid and passing.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
|---|---|---|---|
| **A — Reuse schema + Vitest + PostgreSQL-authoritative worker loop** | Extend existing tables (`patients`, `appointments`, `appointment_holds`, `notification_jobs`, `scheduling_settings`, `audit_logs`); keep Vitest; run expiry & outbox sweeps in a dedicated worker container looping per clinic via `db.platform` (IDs only) + `db.tenant` (exact `runRetention` pattern, `FOR UPDATE SKIP LOCKED`). | Zero new dependencies; no extra Redis persistence risk; smallest diff; preserves all Phase 1/2 tests. No BullMQ web UI / delayed-job DSL (simple DB polling every few seconds handles 15-min expiry cleanly). | **Selected** |
| **B — Reuse schema + add BullMQ on Redis** | Same schema/Vitest reuse, plus install `bullmq` and run a queue worker against Redis for delayed expiry and outbox dispatch. | Matches the original prompt mention of BullMQ, but adds a dependency and queue layer against a Redis instance that intentionally has no password or persistence in `docker-compose.yml`. | Rejected |
| **C — Literal spec table/route names + Jest** | Create duplicate `patient_consents`, `appointment_reservations`, `notification_outbox`, `appointment_audit_logs`, replace Vitest with Jest, and fork `/patients`. | Duplicates existing RLS-tested tables, breaks Phase 1/2 contracts, high regression risk. | Rejected |

---

## 5. Architecture & Database Design

Migration: `backend/prisma/migrations/20261229000000_appointments_and_booking/migration.sql` (forward-only, never deletes Phase 1/2 data).

### 5.1 Clinics (`clinics`)
- Add `code VARCHAR(10) NOT NULL` (`CHECK (code ~ '^[A-Z0-9]{2,10}$')`) with a **global unique index** (`clinics_code_key`).
- Migration backfill derives from `slug` (stripped to uppercase alphanumeric, padded with `X` if < 2 chars, sliced to 10 chars); collisions among existing rows are resolved deterministically by appending a 2-digit counter (`left(base, 8) || lpad(n::text, 2, '0')`).
- Editable by `CLINIC_ADMIN` via `PATCH /clinic/profile` (and settable by Super Admin on clinic creation) only before the clinic has created any appointment; enforce `CLINIC_CODE_LOCKED` both in the service and via a DB trigger rejecting `UPDATE` of `code` when `EXISTS (SELECT 1 FROM appointments WHERE tenant_id = NEW.id)`. Duplicate code returns `409 CLINIC_CODE_TAKEN` without naming the other clinic.

### 5.2 Patients (`patients`) — extend existing table
- Existing: `id`, `tenant_id`, `full_name`, `phone_encrypted`, `phone_index`, `is_minor`, `erased_at`, `created_at`, `updated_at`.
- Add:
  - `email VARCHAR(254) NULL` (plaintext lowercase, CHECK `email = lower(email)`, matching `users.email`)
  - `date_of_birth DATE NULL`
  - `gender VARCHAR(24) NULL` (`'FEMALE' | 'MALE' | 'OTHER' | 'PREFER_NOT_TO_SAY'` or enum `PatientGender`)
  - `address_line VARCHAR(255) NULL`, `city VARCHAR(100) NULL`, `state VARCHAR(100) NULL`, `postal_code VARCHAR(12) NULL`
  - `is_active BOOLEAN NOT NULL DEFAULT true`
  - `merged_into_id UUID NULL` (self-FK composite `(tenant_id, merged_into_id)` → `patients(tenant_id, id)`)
- Duplicate prevention:
  - Partial unique index? **No hard unique constraint on `phone_index`** because families may share a mobile number and existing records must remain valid — instead, on `POST /clinic/patients`, return `409 DUPLICATE_PHONE` with matching patient IDs/masked names **unless** caller passes `allowDuplicatePhone: true` (authorized staff override, logged). Also provide `GET /clinic/patients/search?q=...` and duplicate lookup endpoint for merge workflows.
  - Note: merged (`merged_into_id IS NOT NULL`) and erased (`erased_at IS NOT NULL`) patients are excluded from duplicate warnings and default lists.
- Manual merge (`POST /clinic/patients/:id/merge` with `{ targetPatientId, reason }`):
  - Requires `patient:merge` (`CLINIC_ADMIN` only).
  - Preconditions (409 otherwise): source ≠ target; neither patient is erased (`erased_at IS NOT NULL`), already merged (`merged_into_id IS NOT NULL` — blocks chained merges so all duplicates point directly to one canonical record), or has an open `erasure_requests` row (`status = 'REQUESTED'`).
  - Transactional with both patient rows locked in sorted UUID order (deadlock-free).
  - Reassigns `appointments.patient_id` to `targetPatientId`, marks source `is_active = false`, `merged_into_id = targetPatientId`, records `PATIENT_ACCESS_ACTION.MERGE` on both patients in `patient_access_logs`, and writes `patient.merged` to `audit_logs` with `reason`.
  - **Consent preservation:** Because `consent_records` is append-only (no `UPDATE` on `patient_id`), `currentConsents()` and `isConsented()` in `backend/src/modules/privacy/consent.ts` MUST query `patient_id IN (targetId, ...mergedSourceIds)`; the newest record per purpose wins across the merged set, and on identical timestamp `WITHDRAWN` beats `GRANTED` so a withdrawal on a duplicate is never lost.
  - **Retention preservation:** `expiredPatients()` in `backend/src/modules/privacy/retention.ts` skips patients where `merged_into_id IS NOT NULL` so auto-erasure never wipes source consent history while the canonical target remains active.

### 5.3 Appointment Status Enum (`AppointmentStatus`)
Migrate enum in PostgreSQL cleanly:
- Rename existing value `REQUESTED` → `PENDING_APPROVAL` (`ALTER TYPE "AppointmentStatus" RENAME VALUE 'REQUESTED' TO 'PENDING_APPROVAL';` — preserves all existing rows!).
- Add `RESCHEDULE_REQUESTED` and `EXPIRED`.
- Final values: `PENDING_APPROVAL`, `CONFIRMED`, `REJECTED`, `RESCHEDULE_REQUESTED`, `CANCELLED`, `COMPLETED`, `NO_SHOW`, `EXPIRED`.
- Update `OCCUPYING` in `backend/src/modules/scheduling/rules.ts` to `['PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED']`.
- Update `appointments_no_overlap` exclusion constraint:
  ```sql
  ALTER TABLE appointments DROP CONSTRAINT appointments_no_overlap;
  ALTER TABLE appointments ADD CONSTRAINT appointments_no_overlap EXCLUDE USING gist (
    tenant_id WITH =, doctor_profile_id WITH =, tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (status IN ('PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'));
  ```
- Update `APPOINTMENT_TRANSITIONS` in `appointments.port.ts`:
  - `PENDING_APPROVAL` → `['CONFIRMED', 'REJECTED', 'RESCHEDULE_REQUESTED', 'CANCELLED', 'EXPIRED']`
  - `CONFIRMED` → `['RESCHEDULE_REQUESTED', 'CANCELLED', 'COMPLETED', 'NO_SHOW']`
  - `RESCHEDULE_REQUESTED` → `['PENDING_APPROVAL', 'CONFIRMED', 'REJECTED', 'CANCELLED', 'EXPIRED']`
  - `REJECTED`, `CANCELLED`, `COMPLETED`, `NO_SHOW`, `EXPIRED` → `[]` (terminal)

*(Note: when a `RESCHEDULE_REQUESTED` appointment is approved for a new time, it transitions `RESCHEDULE_REQUESTED -> CONFIRMED` with the new `starts_at`/`ends_at` while the original times remain preserved in `appointment_reschedule_requests` and `appointment_status_logs`. Rejecting or expiring a reschedule restores `previous_status` — so a `CONFIRMED` booking is never killed by a rejected/expired reschedule proposal!)*

### 5.4 Appointments (`appointments`) — extend existing table
- Existing: `id`, `tenant_id`, `branch_id`, `doctor_profile_id`, `patient_id`, `status` (default `PENDING_APPROVAL`), `starts_at`, `ends_at`, `google_event_id`, `created_at`, `updated_at`.
- Add:
  - `appointment_number VARCHAR(32) NOT NULL` — format `CLINICCODE-YYYYMMDD-000001`, unique `(tenant_id, appointment_number)`. Protected by trigger `appointments_protect_number` preventing updates to `appointment_number`. Backfill existing test/seed rows in migration using `'LEGACY-' || to_char(starts_at, 'YYYYMMDD') || '-' || lpad(row_number()::text, 6, '0')` so migration succeeds even if rows exist.
  - `source AppointmentSource NOT NULL DEFAULT 'STAFF'` (`'ADMIN_DASHBOARD' | 'RECEPTIONIST_DASHBOARD' | 'INTERNAL_API' | 'WHATSAPP' | 'ONLINE' | 'STAFF'`) — use clean enum: `ADMIN`, `RECEPTIONIST`, `INTERNAL_API`, `WHATSAPP`, `ONLINE`.
  - `appointment_type VARCHAR(60) NULL`
  - `notes VARCHAR(500) NULL` (non-clinical booking notes; UI warns against medical info)
  - `created_by UUID NULL` (membership ID, null for future external patient booking)
  - `approval_expires_at TIMESTAMPTZ(3) NULL`
  - `decided_by UUID NULL`, `decided_at TIMESTAMPTZ(3) NULL`, `decision_reason VARCHAR(500) NULL`
  - `cancelled_by UUID NULL`, `cancelled_at TIMESTAMPTZ(3) NULL`, `cancellation_reason VARCHAR(500) NULL`
  - `completed_at TIMESTAMPTZ(3) NULL`, `no_show_at TIMESTAMPTZ(3) NULL`
  - `reschedule_count INT NOT NULL DEFAULT 0`
- Indexes: `(tenant_id, status, starts_at)`, `(tenant_id, status, approval_expires_at)` (partial `WHERE status = 'PENDING_APPROVAL'`), `(tenant_id, source, starts_at)`, `(tenant_id, appointment_number)`.
- Grants: `SELECT, INSERT, UPDATE` only (no `DELETE` — hard deletes blocked at DB level!).

### 5.5 Temporary Reservations (`appointment_holds`) — reuse existing table
- Existing: `id`, `tenant_id`, `doctor_profile_id`, `branch_id`, `starts_at`, `ends_at`, `expires_at`, `created_at` with `appointment_holds_no_overlap`.
- Add:
  - `appointment_id UUID NULL` (composite FK `(tenant_id, appointment_id)` → `appointments(tenant_id, id)` `ON DELETE CASCADE`)
  - `kind HoldKind NOT NULL DEFAULT 'CHECKOUT'` (`'CHECKOUT' | 'APPROVAL' | 'RESCHEDULE'`)
- Behavior:
  - When a `PENDING_APPROVAL` appointment is created, the appointment row itself occupies the slot via `appointments_no_overlap` AND an `APPROVAL` hold row mirrors the `approval_expires_at` deadline (Wait: if both occupy the same slot they don't conflict with each other because they are on separate tables, and `loadRules` reads both — harmless, just remember `assertFree` during approval ignores the appointment's OWN `appointment_id` hold and row!).
  - **Cleaner invariant:** On `POST /appointments` (booking creation), do **NOT** keep a redundant second hold row for `PENDING_APPROVAL` once the appointment row exists — `appointments` itself holds the slot until `approval_expires_at` (and `appointment_holds` is used for pre-booking `CHECKOUT` holds and proposed `RESCHEDULE` alternative-slot holds so a suggested new slot is temporarily reserved while awaiting approval!). That way `approve` only releases its own optional `RESCHEDULE` hold and never risks colliding with itself.
  - Because `appointment_holds_no_overlap` has no `expires_at` predicate, every write path (`hold`, `reschedule-request`, `suggest-alternative`, `book`) and the expiry worker delete expired rows (`expires_at <= now()`) under `lockDoctor`.
- Add `DELETE` grant already exists; add `UPDATE`? Not needed (delete + insert).

### 5.6 New Tables (all with `tenant_id`, composite FKs, `ENABLE`+`FORCE RLS`, `tenant_isolation` policy)
1. **`appointment_sequences`**:
   - `(tenant_id UUID, date_key CHAR(8))` PK, `last_value INT NOT NULL DEFAULT 0`.
   - Transactional atomic increment: `INSERT INTO appointment_sequences (tenant_id, date_key, last_value) VALUES ($1, $2, 1) ON CONFLICT (tenant_id, date_key) DO UPDATE SET last_value = appointment_sequences.last_value + 1 RETURNING last_value`.
   - Numbers are never reused even if the appointment is rejected, cancelled, or expired.
   - Grants: `SELECT, INSERT, UPDATE`.
2. **`appointment_status_logs`** (append-only):
   - `id`, `tenant_id`, `appointment_id`, `from_status AppointmentStatus NULL`, `to_status AppointmentStatus NOT NULL`, `actor_type ActorType`, `actor_id UUID NULL`, `actor_name VARCHAR(160) NULL`, `reason VARCHAR(500) NULL`, `metadata JSONB DEFAULT '{}'`, `created_at`.
   - Grants: `SELECT, INSERT` only.
3. **`appointment_reschedule_requests`**:
   - `id`, `tenant_id`, `appointment_id`, `status RequestStatus` (`PENDING`, `APPROVED`, `REJECTED`, `CANCELLED`), `previous_status AppointmentStatus NOT NULL` (stores `PENDING_APPROVAL` or `CONFIRMED` so reject/expiry restores safely), `initiated_by_role VARCHAR(32)` (`PATIENT | RECEPTIONIST | DOCTOR | CLINIC_ADMIN`), `requested_by UUID NULL`, `previous_branch_id UUID`, `previous_starts_at TIMESTAMPTZ(3)`, `previous_ends_at TIMESTAMPTZ(3)`, `proposed_branch_id UUID`, `proposed_starts_at TIMESTAMPTZ(3)`, `proposed_ends_at TIMESTAMPTZ(3)`, `hold_id UUID NULL`, `reason VARCHAR(500) NULL`, `decided_by UUID NULL`, `decided_at TIMESTAMPTZ(3) NULL`, `decision_note VARCHAR(500) NULL`, `expires_at TIMESTAMPTZ(3) NULL`, `created_at`, `updated_at`.
   - Partial unique index: one `PENDING` reschedule request per appointment (`WHERE status = 'PENDING'`).
   - Grants: `SELECT, INSERT, UPDATE`.
4. **`appointment_cancellations`** (append-only):
   - `id`, `tenant_id`, `appointment_id` (unique per tenant), `cancelled_by_role VARCHAR(32)`, `cancelled_by UUID NULL`, `reason VARCHAR(500) NOT NULL`, `created_at`.
   - Grants: `SELECT, INSERT` only.
5. **`idempotency_records`**:
   - `id`, `tenant_id`, `scope VARCHAR(80)` (e.g., `appointments.create`, `appointments.approve`), `idempotency_key VARCHAR(128)`, `request_hash CHAR(64)`, `status_code INT`, `response_body JSONB`, `created_at`, `expires_at`.
   - Unique `(tenant_id, scope, idempotency_key)`.
   - Mismatched `request_hash` for same key returns `409 IDEMPOTENCY_KEY_REUSED`.
   - Expired records (default 24h) purged by the worker.
   - Grants: `SELECT, INSERT, UPDATE, DELETE`.

### 5.7 Scheduling Settings (`scheduling_settings`) — extend existing table
- Add:
  - `approval_expiry_minutes INT NOT NULL DEFAULT 15` (CHECK `BETWEEN 5 AND 1440`)
  - `reschedule_policy VARCHAR(20) NOT NULL DEFAULT 'APPROVAL'` (`'NONE' | 'APPROVAL' | 'DIRECT'` via `DoctorSelfService` enum reuse!)
  - `max_reschedules_per_appointment INT NOT NULL DEFAULT 3` (CHECK `BETWEEN 0 AND 20`)
  - `patient_cancel_cutoff_minutes INT NOT NULL DEFAULT 60` (CHECK `BETWEEN 0 AND 10080`)
  - `require_approval_for_staff BOOLEAN NOT NULL DEFAULT true`
  - `require_approval_for_external BOOLEAN NOT NULL DEFAULT true`
  - `appointment_types JSONB NOT NULL DEFAULT '[]'` (list of `{ code, label, durationMinutes }`)

### 5.8 Notification Outbox (`notification_jobs`) — reuse existing table
- Extend with:
  - `event_type VARCHAR(80) NOT NULL DEFAULT 'legacy'` (stores `appointment.created`, `appointment.pending_approval`, `appointment.approved`, `appointment.rejected`, `appointment.reschedule_requested`, `appointment.rescheduled`, `appointment.cancelled`, `appointment.expired`, `appointment.completed`, `appointment.no_show`)
  - `locked_at TIMESTAMPTZ(3) NULL`
  - `last_error VARCHAR(500) NULL`
  - `max_attempts INT NOT NULL DEFAULT 5`
  - `processed_at TIMESTAMPTZ(3) NULL`
- Expand `NotificationStatus` with `DEAD` (after `attempts >= max_attempts`) and `SKIPPED` (reserved for Phase 4 consent-skipped deliveries).
- In Phase 3, each lifecycle event enqueues **one `'INTERNAL'` event row** (`dedupe_key = '<appointmentId>:<eventType>:<statusLogId>'`, payload carries IDs/event metadata only — no raw phone or clinical notes). Phase 4's dispatcher fans out to `WHATSAPP` / `EMAIL` only after checking `isConsented(APPOINTMENT_MESSAGES)`.
- Phase 3's worker dispatches `'INTERNAL'` rows to a recording no-op adapter that marks them `SENT` (failed attempts retry with exponential backoff `min(30s * 2^attempts, 1h)` up to `max_attempts`, then `DEAD`).
- Worker grants: existing `tenant_isolation` policy suffices — the worker loops clinic IDs via `db.platform` (IDs only, identical to `runRetention`), then executes inside `db.tenant({ tenantId, userId: '' })` using `FOR UPDATE SKIP LOCKED`.

---

## 6. Permissions & Roles

Extend `backend/src/common/permissions.ts`:
- `patient:merge` — `CLINIC_ADMIN` only
- `appointment:read` — `CLINIC_ADMIN`, `DOCTOR` (own only), `RECEPTIONIST` (branch-scoped if branches assigned, else all)
- `appointment:read-all` — `CLINIC_ADMIN`, `RECEPTIONIST`
- `appointment:create` — `CLINIC_ADMIN`, `RECEPTIONIST` (plus internal/service APIs)
- `appointment:approve` — `CLINIC_ADMIN`, `DOCTOR` (own appointments only), `RECEPTIONIST` (only when `memberships.approves_appointments = true`, mirroring `managesSchedules`!)
- `appointment:manage` — `CLINIC_ADMIN`, `RECEPTIONIST` (reschedule, cancel, mark completed/no-show on visible appointments; doctors can also act on their own appointments via ownership check)

Add `approves_appointments BOOLEAN NOT NULL DEFAULT false` on `memberships` (parallel to `manages_schedules`).
Super Admin remains **strictly denied** inside every clinic route.

---

## 7. Core Workflows & Invariants

1. **Booking (`POST /api/v1/appointments`):**
   - Optional `Idempotency-Key` header (recommended; required by UI & docs). Check/lock `idempotency_records` inside transaction.
   - Lock doctor (`lockDoctor`), delete expired `appointment_holds` for doctor.
   - Validate branch is active & assigned to caller (if branch-scoped), doctor is active & belongs to branch, patient exists in tenant & is active & not erased.
   - If `holdId` provided, verify it belongs to same tenant/doctor/branch and delete it (`releaseHold`).
   - Validate `appointmentType` (if provided) against `scheduling_settings.appointment_types` (`400 UNKNOWN_APPOINTMENT_TYPE` when not found, including when list is `[]`). Duration precedence: matched `appointment_type.durationMinutes` → active `doctor_schedule.consultationMinutes` → `doctor_profile.consultationMinutes` (never trusted blindly from frontend).
   - Run `AvailabilityService.assertFree(tx, tenantId, wanted)` (checks schedule, breaks, holidays, leave, occupying appointments, remaining active holds, buffer).
   - Generate `appointmentNumber` atomically via `appointment_sequences` using the **appointment's scheduled date (`startsAt` in clinic timezone, `YYYYMMDD`)** — matching the migration backfill and never changing after creation even if rescheduled.
   - Determine initial status: `PENDING_APPROVAL` (with `approvalExpiresAt = now + approvalExpiryMinutes`) when approval is required for the booking source/policy, else `CONFIRMED`.
   - Insert `appointments`, `appointment_status_logs`, `notification_jobs` (`appointment.created`, plus `appointment.pending_approval` or `appointment.approved`), `audit_logs`, `patient_access_logs`, and `idempotency_records` in **one transaction**.
   - Map PostgreSQL exclusion error `23P01` to `409 SLOT_TAKEN`.

2. **Approve (`POST /api/v1/appointments/:id/approve`):**
   - Idempotency key supported. Lock doctor row, lock appointment row (`FOR UPDATE`).
   - Verify status is `PENDING_APPROVAL` (else `409 INVALID_TRANSITION`) and not past `approvalExpiresAt` (if expired, expire it immediately and return `409 APPOINTMENT_EXPIRED`).
   - Re-verify slot availability under lock **excluding this appointment's own ID** (in case doctor went on leave, holiday was added, or schedule changed after request!). If conflicted, return `409 SLOT_CONFLICT` with reason.
   - Transition to `CONFIRMED`, set `decidedBy`/`decidedAt`, clear `approvalExpiresAt`, write `appointment_status_logs`, `notification_jobs` (`appointment.approved`), `audit_logs`.

3. **Reject (`POST /api/v1/appointments/:id/reject`):**
   - Requires `decisionReason`.
   - On `PENDING_APPROVAL`: marks appointment `REJECTED` (terminal), clears `approvalExpiresAt`, releases any open hold, records `appointment_status_logs`, enqueues `appointment.rejected`, audits.
   - On `RESCHEDULE_REQUESTED`: marks the pending `appointment_reschedule_requests` row `REJECTED`, releases its `RESCHEDULE` hold, and **restores the appointment to `previous_status`** (`CONFIRMED` stays `CONFIRMED`; `PENDING_APPROVAL` restores unless `approval_expires_at <= now`, in which case it moves to `EXPIRED`). Never kills a confirmed booking.

4. **Reschedule (`reschedule-request`, `suggest-alternative`, `approve-reschedule`):**
   - `reschedule_policy` (`NONE | APPROVAL | DIRECT`) governs **doctors and external/patient-initiated requests** (mirroring `doctor_schedule`). `CLINIC_ADMIN` and authorized `RECEPTIONIST` (`appointment:approve` or `appointment:manage`) may always reschedule directly or submit a pending proposal.
   - Enforce `maxReschedulesPerAppointment`.
   - Validate target slot with `assertFree` (excluding current appointment if overlapping itself), create `RESCHEDULE` hold for proposed slot (expires in `approvalExpiryMinutes`), create `appointment_reschedule_requests` row (`PENDING`) capturing `previousStatus`, move appointment to `RESCHEDULE_REQUESTED`, and pause `approval_expires_at` while the reschedule request is open (the request's `expires_at` governs expiry).
   - `suggest-alternative` uses this exact same flow initiated by `DOCTOR`/`CLINIC_ADMIN`/`appointment:approve` staff, including from `PENDING_APPROVAL`.
   - On `approve-reschedule`: single tx locks doctor, releases `RESCHEDULE` hold, validates target slot is still free (excluding self), records previous/new times in `appointment_reschedule_requests` and `appointment_status_logs`, updates `appointments.{branchId, startsAt, endsAt, status: 'CONFIRMED', rescheduleCount + 1}`, clears `approvalExpiresAt`, enqueues `appointment.rescheduled`, audits.
   - Direct reschedule (when policy is `DIRECT` or actor is `CLINIC_ADMIN`/approver): performs request + approve atomically in one transaction.

5. **Cancel (`POST /api/v1/appointments/:id/cancel`):**
   - Allowed from `PENDING_APPROVAL`, `CONFIRMED`, `RESCHEDULE_REQUESTED`.
   - Requires `reason`. Checks cutoff policy when initiated as patient cancellation.
   - Releases any pending `RESCHEDULE` hold, updates status to `CANCELLED`, inserts `appointment_cancellations`, `appointment_status_logs`, `notification_jobs` (`appointment.cancelled`), `audit_logs`. Never deletes appointment row.

6. **Complete / No-show (`POST /api/v1/appointments/:id/complete`, `no-show`):**
   - Allowed only from `CONFIRMED` (and `startsAt <= now` for `no-show` / `complete`? Allow marking `COMPLETED` / `NO_SHOW` once appointment day has started or `startsAt <= now`, returning `409 TOO_EARLY` otherwise — avoids accidental future completions).

7. **Background Worker (`appointment-worker` service in Docker Compose + `npm run appointments:worker`):**
   - Runs every `30s` (configurable via `APPOINTMENT_WORKER_INTERVAL_SECONDS`):
     1. **Expire pending approvals:** for each clinic, lock up to 100 `PENDING_APPROVAL` rows where `approval_expires_at <= now()` (`FOR UPDATE SKIP LOCKED`), transition to `EXPIRED`, write `appointment_status_logs` (`actorType: 'SYSTEM'`), enqueue `appointment.expired`, write `audit_logs`.
     2. **Expire pending reschedule requests & stale holds:** for each `appointment_reschedule_requests` row with `status = 'PENDING' AND expires_at <= now()`, mark it `CANCELLED`, release its `RESCHEDULE` hold, and restore the appointment to `previous_status` (`CONFIRMED` stays `CONFIRMED`; `PENDING_APPROVAL` restores if `approval_expires_at > now()`, else transitions to `EXPIRED` and enqueues `appointment.expired`). Delete expired `appointment_holds` and expired `idempotency_records`.
     3. **Process `notification_jobs`:** claim `PENDING` rows where `run_at <= now()` (`FOR UPDATE SKIP LOCKED`, set `PROCESSING`, `locked_at = now()`), reclaim stale `PROCESSING` rows older than 5 min, dispatch to Phase 3 no-op recording adapter (Phase 4 swaps in WhatsApp/email adapters), mark `SENT` or retry with exponential backoff up to `max_attempts` then `DEAD`.
   - Exposes health/metrics log heartbeat (no PII).

---

## 8. API Endpoints (all under `/api/v1`, Swagger-documented)

### Patients (extending existing `/clinic/patients`)
- `GET /clinic/patients` (`patient:read`) — list with masked phone, status filter (`isActive`), search
- `GET /clinic/patients/search` (`patient:read`) — quick lookup for booking combobox (masked phone, name ≥2 chars or full normalized phone)
- `POST /clinic/patients` (`patient:manage`) — create with optional email, DOB, gender, address; checks duplicate `phone_index` (`409 DUPLICATE_PHONE` unless `allowDuplicatePhone: true`)
- `GET /clinic/patients/:id` (`patient:read`) — full detail with decrypted phone, consents, merged source records, `VIEW` access log
- `PATCH /clinic/patients/:id` (`patient:manage`) — edit profile + `isActive` toggle
- `GET /clinic/patients/:id/appointments` (`patient:read`) — filter by `bucket=upcoming|history|cancelled|all`, paginated (scoped for `DOCTOR` without `appointment:read-all` to their own appointments only; branch-scoped for `RECEPTIONIST` with assigned branches)
- `POST /clinic/patients/:id/merge` (`patient:merge`) — audited manual duplicate merge
- *(All existing `/consents`, `/erasure-requests`, `/export`, `/access-log`, `/privacy/*`, `/public/clinics/:slug/privacy-notice` routes preserved unchanged.)*

### Appointments (`/appointments`)
- `GET /appointments/availability` (`appointment:read`) — wraps `AvailabilityService.find` by `branchId`, `doctorId`, `from`, `to`, `appointmentType` (same visibility scoping as `GET /doctors/:id/availability`: `DOCTOR` sees only own slots, `RECEPTIONIST` branch-scoped, `404` otherwise)
- `POST /appointments/holds` (`appointment:create`) — create pre-booking `CHECKOUT` hold (10m) via `AvailabilityService.hold`
- `DELETE /appointments/holds/:id` (`appointment:create`) — release `CHECKOUT` hold early via `AvailabilityService.releaseHold`
- `POST /appointments` (`appointment:create`) — create booking (`Idempotency-Key` supported, optional `holdId`)
- `GET /appointments` (`appointment:read`) — server-side paginated/filtered list (`from`, `to`, `doctorId`, `branchId`, `status`, `source`, `search` by patient name / appointment number / full phone) — **masked phone in list**
- `GET /appointments/summary` (`appointment:read`) — dashboard KPI counts (today, total, pending approval, confirmed, cancelled, completed, no-show, upcoming)
- `GET /appointments/pending-approval` (`appointment:read`) — ordered soonest `approvalExpiresAt` first
- `GET /appointments/:id` (`appointment:read`) — full detail (authorized decrypted patient phone, logs `VIEW` in `patient_access_logs`, reschedule requests, cancellation)
- `GET /appointments/:id/history` (`appointment:read`) — `appointment_status_logs` + reschedule requests + cancellation
- `POST /appointments/:id/approve` (`appointment:approve`) — approve (`Idempotency-Key`)
- `POST /appointments/:id/reject` (`appointment:approve`) — reject with required reason
- `POST /appointments/:id/reschedule-request` (`appointment:read` with role/ownership check or `appointment:manage`)
- `POST /appointments/:id/suggest-alternative` (`appointment:approve`)
- `POST /appointments/:id/approve-reschedule` (`appointment:approve`)
- `POST /appointments/:id/cancel` (`appointment:read` with role/ownership check or `appointment:manage`)
- `POST /appointments/:id/complete` (`appointment:manage` or owning `DOCTOR`)
- `POST /appointments/:id/no-show` (`appointment:manage` or owning `DOCTOR`)
- `GET /appointments/settings` (`doctor:read`) / `PATCH /appointments/settings` (`clinic:update`) — or keep inside existing `/scheduling-settings` (prefer extending `/scheduling-settings` to avoid duplicating settings endpoints!).

### Calendar (extending existing `/calendar/*`)
- Enhance `GET /calendar/{day,week,month}` to include `appointmentNumber`, `source`, `status` (including `PENDING_APPROVAL`, `RESCHEDULE_REQUESTED`, `CONFIRMED`, `COMPLETED`, `NO_SHOW`, optional `CANCELLED` filter), **never patient name or phone**.

---

## 9. Frontend Screens (DocDin Modern Healthcare Design System)

- **Navigation (`shell.tsx`):** Add `Appointments` (clinic admin, receptionist, doctor) and `Approvals` badge count (only when pending > 0 and user can approve). Fix the existing `Bell` overflow link bug (`ClinicBell` links to clinic page, not `/platform/clinics`).
- **Pages:**
  - `/c/:clinicId/appointments` — Clinic Admin & Receptionist dashboard: KPI summary strip, filter bar (date range, doctor, branch, status, source, search), paginated server-side table (masked phone, status chip, booking source, actions menu), quick `Book appointment` dialog (`book-appointment-dialog.tsx` using real `/appointments/availability` slots + `Idempotency-Key`).
  - `/c/:clinicId/appointments/:id` — Detail view: immutable appointment number, timeline of status logs, reschedule requests & diff (`old → new`), cancellation details, approve/reject/suggest-alternative/reschedule/cancel/complete/no-show actions gated by permissions, patient link (decrypted phone shown only here).
  - `/c/:clinicId/approvals` — Focused pending-approval queue with countdown timer to `approvalExpiresAt`, inline Approve / Reject / Suggest alternative actions.
  - **Doctor dashboard** (`/c/:clinicId/appointments` scoped automatically by role + upgraded `overview.tsx` showing today's appointments, upcoming, and pending approvals).
  - **Patient screens** (extending existing `patients.tsx`, `patient.tsx`, `patient-form.tsx`): optional email/DOB/gender/address fields, active/inactive toggle, duplicate-phone warning with link to existing record, manual Merge dialog (`patient:merge`), and Appointments tabs (`Upcoming`, `History`, `Cancelled`).
  - **Calendar** (`calendar.tsx`): show status-colored appointment blocks with `appointmentNumber` and status chips (never patient PII), status filter incl. `PENDING_APPROVAL` / `RESCHEDULE_REQUESTED` / `CANCELLED`.
  - **Scheduling rules** (`RulesDialog` in `doctors.tsx`): add approval expiry minutes, reschedule policy, max reschedules, cancel cutoff, and appointment types.

---

## 10. Documentation Deliverables

- `docs/PHASE-3-IMPLEMENTATION.md`
- `docs/APPOINTMENT-BOOKING-ENGINE.md`
- `docs/APPOINTMENT-LIFECYCLE.md`
- `docs/APPROVAL-WORKFLOW.md`
- `docs/DOUBLE-BOOKING-PREVENTION.md`
- `docs/APPOINTMENT-API.md`
- `docs/PHASE-3-TEST-REPORT.md`
- Updated `README.md` (and `PRODUCT.md` capability line once complete).

---

## 11. Decisions Settled After Builder Check (Our Calls)

1. **`RESCHEDULE_REQUESTED` reject/expiry safety:** Added `previous_status` on `appointment_reschedule_requests` and `PENDING_APPROVAL` as a valid return transition so rejecting/expiring a reschedule never cancels a `CONFIRMED` booking. `suggest-alternative` uses this same state machine and pauses `approval_expires_at` while the proposal is open.
2. **Merge vs consent & retention:** Blocked merging erased, already-merged (no chains), or erasure-pending patients; `isConsented()` / `currentConsents()` traverse merged source IDs with `WITHDRAWN` winning ties; `expiredPatients()` skips merged source rows.
3. **`clinics.code`:** Globally unique with deterministic collision-safe backfill and DB trigger enforcing `CLINIC_CODE_LOCKED` after the first appointment.
4. **Doctor scoping:** `GET /clinic/patients/:id/appointments` and `GET /appointments/availability` enforce the same doctor/branch visibility rules as Phase 2 (doctors see only their own appointments and slots).
5. **`reschedule_policy`:** Governs doctors and external/patient requests; admins and authorized approvers may always reschedule directly.
6. **`appointment_number` date key:** Scheduled `startsAt` date in clinic timezone (matching migration backfill, immutable after creation).
7. **`CHECKOUT` holds:** Exposed via `POST /appointments/holds` and `DELETE /appointments/holds/:id` so staff UI and future Phase 4 share one contract.
8. **Outbox channel & consent:** One `'INTERNAL'` event row per lifecycle event in Phase 3; `SKIPPED` added to `NotificationStatus` for Phase 4 consent-gated fan-out.
9. **`appointmentType` validation:** Must match an entry in `scheduling_settings.appointment_types` (`400 UNKNOWN_APPOINTMENT_TYPE` otherwise); duration precedence is `appointment_type` → `doctor_schedule` → `doctor_profile`.

## 12. What's Left to the Builder

- Exact Zod/class-validator field error messages (matching existing friendly English style).
- Layout micro-details for dialogs/badges matching existing `frontend/src/index.css` tokens.
- Exact exponential backoff jitter values inside the notification worker.
- Updating existing Phase 2 test helpers (`scheduling-fixture.ts`, `availability.spec.ts`, `rls.spec.ts`, `access-control.spec.ts`, `privacy.spec.ts`) for `REQUESTED` → `PENDING_APPROVAL` and new appointment fields.

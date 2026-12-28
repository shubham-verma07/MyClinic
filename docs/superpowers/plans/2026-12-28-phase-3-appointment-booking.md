# DocDin Phase 3 — Appointment Booking & Approval Management Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver DocDin Phase 3 — enhanced patient management, concurrency-safe appointment booking, immutable appointment numbering, approval/expiry workflows, rescheduling, cancellation, transactional notification outbox worker, Clinic Admin/Receptionist/Doctor dashboards, appointment-aware calendar, tests, and docs.

**Architecture:** Reuse and extend DocDin's existing PostgreSQL/Prisma schema (`patients`, `consent_records`, `appointments`, `appointment_holds`, `notification_jobs`, `scheduling_settings`, `audit_logs`), Vitest test suite, and DocDin Modern Healthcare React design system. Add only five new RLS-protected tables (`appointment_sequences`, `appointment_status_logs`, `appointment_reschedule_requests`, `appointment_cancellations`, `idempotency_records`), enforce double-booking prevention with `lockDoctor` + `btree_gist` exclusion constraints + idempotency keys, and run expiry + outbox sweeps in a dedicated PostgreSQL-authoritative worker loop (`appointment-worker`) matching `runRetention`.

**Tech Stack:** Node.js 24, NestJS 12, Prisma 7.10.1 (`@prisma/adapter-pg`), PostgreSQL 18 (`btree_gist`), Redis 8, Vitest 5.1.2, Supertest, React 19, Vite 8, Tailwind CSS 4, shadcn/ui, React Router 8, TanStack Query 5, React Hook Form, Zod 4, Playwright + axe-core, Docker Compose, Nginx.

**Spec:** [2026-12-28-phase-3-appointment-booking-design.md](file:///home/essence/Documents/clinic_automation/docs/superpowers/specs/2026-12-28-phase-3-appointment-booking-design.md)

## Global Constraints

- Branch: `feature/phase-3-appointment-booking` (branched from `main` at `8295356`). Never push directly to `main`.
- Do not replace Vitest with Jest or add BullMQ; preserve existing dependencies.
- Preserve all Phase 1 and Phase 2 APIs (`/api/v1/clinic/patients/*`, `/doctors/*`, `/calendar/*`, `/scheduling-settings`) and passing regression tests.
- Every new clinic-owned table MUST have `tenant_id`, composite `(tenant_id, id)` FKs, `ENABLE` + `FORCE ROW LEVEL SECURITY`, and a `tenant_isolation` policy (`test/rls.spec.ts` asserts this).
- Every route MUST carry `@Public`, `@Authenticated`, `@SuperAdminOnly`, or `@RequirePermission` and Swagger decorators (`test/access-control.spec.ts` enumerates every route via Swagger).
- `patients.phone_encrypted` (AES-256-GCM) and `phone_index` (HMAC-SHA-256) remain encrypted/keyed; list/table endpoints mask phone to `••••1234`; detail views decrypt and log `VIEW` to `patient_access_logs`.
- Calendar endpoints NEVER return patient name or phone — only `id`, `appointmentNumber`, `source`, `status`, `branchId`, `start`, `end`.
- No hard deletes on `appointments`; no medical diagnosis/prescription fields; no WhatsApp Cloud API, Google Calendar OAuth, or live email delivery in Phase 3.
- UI follows DocDin Modern Healthcare tokens in `frontend/src/index.css` (Deep Teal `#0F4C5C`, Soft Mint `#E0F2F1`, Warm Coral `#E36414` never for small text, Red `#c62828` errors/conflicts only, Manrope/DM Sans, WCAG 2.2 AA target / axe WCAG 2.1 A/AA checks).
- Docker stacks (`docker-compose.yml`, `docker-compose.dev.yml`, `docker-compose.test.yml`) remain valid and passing.

## Review Focus

1. **Rejecting or expiring a reschedule on a `CONFIRMED` appointment** — must restore `CONFIRMED` (never transition to terminal `REJECTED` or `EXPIRED`); pinned in Task 7 (`appointments-workflow.spec.ts`).
2. **Consent withdrawal on a merged duplicate patient** — `isConsented()` and `currentConsents()` must inspect the canonical target plus all rows with `merged_into_id = targetId`, with `WITHDRAWN` winning identical-timestamp ties; pinned in Task 3 (`patients-phase3.spec.ts`).
3. **Clinic code collision during migration backfill & edit lock** — two existing clinics sharing the first 10 slug characters must backfill distinct codes, and updating `clinics.code` after an appointment exists must fail at DB trigger level (`CLINIC_CODE_LOCKED`); pinned in Task 1 (`migration-check.sh` + `rls.spec.ts`).
4. **Doctor requesting another doctor's availability or patient's appointments with another doctor** — `GET /appointments/availability` must return `404` and `GET /clinic/patients/:id/appointments` must return only the doctor's own appointments; pinned in Task 3 & Task 5 (`access-control.spec.ts` / `appointments-security.spec.ts`).
5. **Worker crash/restart during approval expiry or outbox processing** — expired `PENDING_APPROVAL` rows and stale `PROCESSING` outbox rows (`locked_at` > 5 min old) must be reclaimed and transitioned cleanly by PostgreSQL without losing events or double-firing; pinned in Task 8 (`appointments-worker.spec.ts`).

---

## File Map

### Database & Permissions
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20261229000000_appointments_and_booking/migration.sql`
- Modify: `backend/src/common/permissions.ts`, `backend/src/common/permissions.spec.ts`
- Modify: `backend/src/modules/appointments/appointments.port.ts`
- Modify: `backend/src/modules/scheduling/rules.ts`, `backend/src/modules/scheduling/engine.ts`, `backend/src/modules/scheduling/availability.service.ts`

### Sprint 1 — Patient Management & Privacy Updates
- Modify: `backend/src/modules/privacy/consent.ts`
- Modify: `backend/src/modules/privacy/retention.ts`
- Modify: `backend/src/modules/privacy/privacy.dto.ts`
- Modify: `backend/src/modules/privacy/patients.service.ts`
- Modify: `backend/src/modules/privacy/patients.controller.ts`
- Modify: `backend/src/modules/clinics/clinics.dto.ts`, `clinics.service.ts`, `backend/src/modules/clinic-profile/clinic-profile.module.ts`
- Modify: `backend/src/modules/scheduling/holidays.service.ts`, `scheduling.dto.ts` (extend `scheduling_settings` fields)
- Modify: `backend/src/modules/staff/staff.service.ts`, `staff.dto.ts` (support `approvesAppointments`)

### Sprint 2–4 — Appointments Module & Outbox
- Create: `backend/src/modules/notifications/outbox.service.ts`, `outbox.module.ts`
- Create: `backend/src/modules/appointments/appointments.dto.ts`
- Create: `backend/src/modules/appointments/idempotency.service.ts`
- Create: `backend/src/modules/appointments/numbering.service.ts`
- Create: `backend/src/modules/appointments/appointments.service.ts`
- Create: `backend/src/modules/appointments/appointments-lifecycle.service.ts`
- Create: `backend/src/modules/appointments/appointments-worker.ts`
- Create: `backend/src/modules/appointments/appointments.controller.ts`
- Create: `backend/src/modules/appointments/appointments.module.ts`
- Create: `backend/src/scripts/appointment-worker.ts`
- Modify: `backend/src/app.module.ts`, `backend/package.json`, `docker-compose.yml`, `docker-compose.dev.yml`
- Modify: `backend/src/modules/scheduling/calendar.service.ts`

### Sprint 5–6 — Frontend UI (DocDin Modern Healthcare)
- Modify: `frontend/src/lib/types.ts`, `frontend/src/lib/format.ts`, `frontend/src/lib/schedule.ts`
- Create: `frontend/src/lib/appointments.ts`, `frontend/src/lib/appointments.test.ts`
- Create: `frontend/src/components/book-appointment-dialog.tsx`
- Create: `frontend/src/components/appointment-dialogs.tsx` (reject, reschedule, suggest-alternative, cancel, merge patient)
- Create: `frontend/src/pages/clinic/appointments.tsx`
- Create: `frontend/src/pages/clinic/appointment.tsx`
- Create: `frontend/src/pages/clinic/approvals.tsx`
- Modify: `frontend/src/app.tsx`, `frontend/src/components/shell.tsx` (add nav links + approvals badge + fix `Bell` overflow bug)
- Modify: `frontend/src/pages/clinic/patients.tsx`, `frontend/src/pages/clinic/patient.tsx`, `frontend/src/components/patient-form.tsx`
- Modify: `frontend/src/pages/clinic/overview.tsx`, `frontend/src/pages/clinic/calendar.tsx`, `frontend/src/pages/clinic/doctors.tsx` (`RulesDialog`), `frontend/src/pages/clinic/staff.tsx` (`approvesAppointments` + fix dirty-field bug)

### Sprint 7–8 — Tests & Docs
- Modify: `backend/test/scheduling-fixture.ts`, `backend/test/rls.spec.ts`, `backend/test/access-control.spec.ts`, `backend/test/availability.spec.ts`, `backend/test/privacy.spec.ts`, `backend/test/encryption.spec.ts`, `backend/test/clinics-and-staff.spec.ts`
- Create: `backend/test/patients-phase3.spec.ts`
- Create: `backend/test/appointments-booking.spec.ts`
- Create: `backend/test/appointments-workflow.spec.ts`
- Create: `backend/test/appointments-concurrency.spec.ts`
- Create: `backend/test/appointments-worker.spec.ts`
- Create: `frontend/e2e/appointments.spec.ts`
- Modify: `frontend/e2e/patients.spec.ts`, `frontend/e2e/scheduling.spec.ts`, `frontend/e2e/access.spec.ts`
- Create: `docs/PHASE-3-IMPLEMENTATION.md`, `docs/APPOINTMENT-BOOKING-ENGINE.md`, `docs/APPOINTMENT-LIFECYCLE.md`, `docs/APPROVAL-WORKFLOW.md`, `docs/DOUBLE-BOOKING-PREVENTION.md`, `docs/APPOINTMENT-API.md`, `docs/PHASE-3-TEST-REPORT.md`
- Modify: `README.md`, `PRODUCT.md`

---

## Sprint 1: Database Schema, Permissions & Patient Management

### Task 1: Schema, Migration, RLS, Triggers & Enum Update

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20261229000000_appointments_and_booking/migration.sql`
- Modify: `backend/src/modules/appointments/appointments.port.ts`
- Modify: `backend/src/modules/scheduling/rules.ts`
- Modify: `backend/test/rls.spec.ts`
- Modify: `backend/test/scheduling-fixture.ts`

**Interfaces:**
- Produces Prisma enums: `AppointmentStatus` (`PENDING_APPROVAL`, `CONFIRMED`, `REJECTED`, `RESCHEDULE_REQUESTED`, `CANCELLED`, `COMPLETED`, `NO_SHOW`, `EXPIRED`), `AppointmentSource` (`ADMIN`, `RECEPTIONIST`, `INTERNAL_API`, `WHATSAPP`, `ONLINE`), `HoldKind` (`CHECKOUT`, `APPROVAL`, `RESCHEDULE`), `NotificationStatus` (+ `DEAD`, `SKIPPED`), `PatientAccessAction` (+ `MERGE`), `PatientGender` (`FEMALE`, `MALE`, `OTHER`, `PREFER_NOT_TO_SAY`).
- Produces tables: `appointment_sequences`, `appointment_status_logs` (append-only), `appointment_reschedule_requests` (incl. `previous_status AppointmentStatus NOT NULL`), `appointment_cancellations` (append-only), `idempotency_records`.
- Produces columns on `clinics` (`code`), `memberships` (`approves_appointments`), `patients` (`email`, `date_of_birth`, `gender`, `address_line`, `city`, `state`, `postal_code`, `is_active`, `merged_into_id`), `appointments` (`appointment_number`, `source`, `appointment_type`, `notes`, `created_by`, `approval_expires_at`, `decided_by`, `decided_at`, `decision_reason`, `cancelled_by`, `cancelled_at`, `cancellation_reason`, `completed_at`, `no_show_at`, `reschedule_count`), `appointment_holds` (`appointment_id`, `kind`), `scheduling_settings` (`approval_expiry_minutes`, `reschedule_policy`, `max_reschedules_per_appointment`, `patient_cancel_cutoff_minutes`, `require_approval_for_staff`, `require_approval_for_external`, `appointment_types`), `notification_jobs` (`event_type`, `locked_at`, `last_error`, `max_attempts`, `processed_at`).
- Produces DB triggers: `clinics_protect_code` (blocks `code` update once clinic has any appointment), `appointments_protect_number` (blocks `appointment_number` update).

- [ ] **Step 1: Add failing RLS & trigger assertions in `backend/test/rls.spec.ts`**
  Add checks asserting: all 5 new tables are in the `tenant_id` table loop; `appointment_status_logs` and `appointment_cancellations` deny `UPDATE`/`DELETE`; `appointments` denies `DELETE` and updating `appointment_number`; `clinics.code` update fails after an appointment exists; `appointments_no_overlap` rejects overlapping `PENDING_APPROVAL`, `CONFIRMED`, and `RESCHEDULE_REQUESTED` rows.
- [ ] **Step 2: Run `npm run test:integration -- test/rls.spec.ts` (in `backend/`)**
  Expected: FAIL (missing tables/columns/triggers/enum values).
- [ ] **Step 3: Update `backend/prisma/schema.prisma`, write `20261229000000_appointments_and_booking/migration.sql` (incl. collision-safe `clinics.code` backfill, `RENAME VALUE 'REQUESTED' TO 'PENDING_APPROVAL'`, `LEGACY-YYYYMMDD-NNNNNN` backfill for existing `appointments`, grants, composite FKs, `ENABLE`+`FORCE RLS` policies), and update `appointments.port.ts` (`APPOINTMENT_TRANSITIONS`), `rules.ts` (`OCCUPYING`), and `scheduling-fixture.ts` (`PENDING_APPROVAL` + `appointmentNumber`)**
  Key SQL rules:
  - Backfill `clinics.code`: strip non-alnum, uppercase, pad with `X` to min 2, truncate to 10; resolve collisions via `ROW_NUMBER() OVER (PARTITION BY base ORDER BY created_at, id)` appending 2-digit suffix (`left(base, 8) || lpad((rn-1)::text, 2, '0')` for `rn > 1`).
  - `appointments_no_overlap` predicate: `WHERE (status IN ('PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'))`.
- [ ] **Step 4: Regenerate Prisma client and run migration + RLS + Phase 2 scheduling tests**
  Run: `cd backend && npm run generate && ../scripts/migration-check.sh && npm run test:integration -- test/rls.spec.ts test/availability.spec.ts test/scheduling.spec.ts test/privacy.spec.ts`
  Expected: PASS (update any `'REQUESTED'` literal in existing tests to `'PENDING_APPROVAL'`).
- [ ] **Step 5: Commit**
  `git commit -m "feat(db): add phase 3 appointment schema, RLS policies, and triggers"`

### Task 2: Phase 3 Permissions, Clinic Code & Settings Extensions

**Files:**
- Modify: `backend/src/common/permissions.ts`, `backend/src/common/permissions.spec.ts`
- Modify: `backend/src/modules/clinics/clinics.dto.ts`, `clinics.service.ts`
- Modify: `backend/src/modules/clinic-profile/clinic-profile.module.ts`
- Modify: `backend/src/modules/staff/staff.dto.ts`, `staff.service.ts`
- Modify: `backend/src/modules/scheduling/scheduling.dto.ts`, `holidays.service.ts`

**Interfaces:**
- Produces permissions: `'patient:merge'`, `'appointment:read'`, `'appointment:read-all'`, `'appointment:create'`, `'appointment:approve'`, `'appointment:manage'`.
- `permissionsFor(roles, managesSchedules = false, approvesAppointments = false): Permission[]` — `RECEPTIONIST` gets `appointment:approve` only when `approvesAppointments === true`; `CLINIC_ADMIN` gets all; `DOCTOR` gets `appointment:read` and `appointment:approve` (scoped to own appointments in service).
- Extends `PrincipalMembership` in `access.ts` and `PrincipalService` with `approvesAppointments: boolean`.
- Extends `schedulingSettings` DTO/service with `approvalExpiryMinutes` (5..1440, default 15), `reschedulePolicy` (`DoctorSelfService`, default `APPROVAL`), `maxReschedulesPerAppointment` (0..20, default 3), `patientCancelCutoffMinutes` (0..10080, default 60), `requireApprovalForStaff` (default `true`), `requireApprovalForExternal` (default `true`), `appointmentTypes` (`Array<{ code, label, durationMinutes }>`).

- [ ] **Step 1: Update `backend/src/common/permissions.spec.ts` with tests for new permissions and `approvesAppointments` flag**
  Verify `DOCTOR` gets `appointment:read` + `appointment:approve` (not `appointment:read-all`/`appointment:create`/`patient:merge`), `RECEPTIONIST` gets `appointment:approve` only with `approvesAppointments = true`, and `CLINIC_ADMIN` gets all.
- [ ] **Step 2: Run `cd backend && npm test -- src/common/permissions.spec.ts`**
  Expected: FAIL.
- [ ] **Step 3: Implement permissions, `PrincipalMembership.approvesAppointments`, `clinics.code` validation/derivation (`CLINIC_CODE_TAKEN` / `CLINIC_CODE_LOCKED`), `staff` `approvesAppointments` flag, and `scheduling-settings` fields**
- [ ] **Step 4: Run `cd backend && npm test && npm run typecheck && npm run test:integration -- test/clinics-and-staff.spec.ts`**
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(backend): add appointment permissions, clinic code, and booking settings"`

### Task 3: Enhanced Patient Management, Duplicate Prevention & Audited Merge

**Files:**
- Modify: `backend/src/modules/privacy/consent.ts`
- Modify: `backend/src/modules/privacy/retention.ts`
- Modify: `backend/src/modules/privacy/privacy.dto.ts`
- Modify: `backend/src/modules/privacy/patients.service.ts`
- Modify: `backend/src/modules/privacy/patients.controller.ts`
- Create: `backend/test/patients-phase3.spec.ts`

**Interfaces:**
- Produces endpoints (under `/api/v1/clinic/patients`):
  - `GET /search` (`patient:read`, query `q`) — quick lookup returning masked phone (`••••1234`), excludes erased & merged rows
  - `POST /` (`patient:manage`) — accepts optional `email`, `dateOfBirth`, `gender`, `addressLine`, `city`, `state`, `postalCode`, `allowDuplicatePhone`; returns `409 DUPLICATE_PHONE` with matching `{ id, fullName, phone }` when normalized `phoneIndex` already exists on an active non-merged non-erased patient and `!allowDuplicatePhone`
  - `PATCH /:id` (`patient:manage`) — supports extra fields + `isActive`
  - `GET /:id/appointments` (`patient:read`, query `bucket=upcoming|history|cancelled|all`, pagination) — `DOCTOR` without `appointment:read-all` sees **only own appointments**; `RECEPTIONIST` with assigned branches is branch-scoped
  - `POST /:id/merge` (`patient:merge`, body `{ targetPatientId, reason }`) — locks both rows in sorted UUID order; rejects `409` if same ID, erased, already merged, or open erasure request; reassigns `appointments`, marks source `isActive=false, mergedIntoId=targetPatientId`, logs `MERGE` in `patient_access_logs` on both, records `patient.merged` in `audit_logs`
- Updates `currentConsents(tx, tenantId, patientId)` and `isConsented(tx, tenantId, patientId, purpose)` to include all rows with `mergedIntoId = patientId` (`WITHDRAWN` beats `GRANTED` on equal `createdAt`).
- Updates `expiredPatients()` in `retention.ts` to skip `merged_into_id IS NOT NULL`.

- [ ] **Step 1: Write `backend/test/patients-phase3.spec.ts` covering:**
  - Extra profile fields CRUD & `isActive` toggle
  - Normalized mobile duplicate warning (`409 DUPLICATE_PHONE`) and `allowDuplicatePhone: true` override
  - `GET /search` returning masked phone only & excluding merged/erased patients
  - Manual merge (deadlock-free lock, appointment reassignment, blocks erased/already-merged/erasure-pending, cross-tenant `404`, non-admin `403`, `MERGE` access log + audit log)
  - Review Focus #2: target has `GRANTED`, merged source has newer `WITHDRAWN` (and identical-timestamp tie) → `isConsented()` returns `false`
  - Review Focus #2: `retention.ts` skips merged source patient
  - Review Focus #4: `DOCTOR` calling `GET /clinic/patients/:id/appointments` sees only their own appointments
- [ ] **Step 2: Run `cd backend && npm run test:integration -- test/patients-phase3.spec.ts`**
  Expected: FAIL.
- [ ] **Step 3: Implement updates in `consent.ts`, `retention.ts`, `privacy.dto.ts`, `patients.service.ts`, `patients.controller.ts`**
- [ ] **Step 4: Run `cd backend && npm run test:integration -- test/patients-phase3.spec.ts test/privacy.spec.ts`**
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(patients): add profile fields, duplicate checks, merge, and consent preservation"`

---

## Sprint 2: Appointment Numbering, Idempotency & Booking Engine

### Task 4: Transactional Numbering, Idempotency & Notification Outbox Service

**Files:**
- Create: `backend/src/modules/appointments/numbering.service.ts`
- Create: `backend/src/modules/appointments/idempotency.service.ts`
- Create: `backend/src/modules/notifications/outbox.service.ts`
- Create: `backend/src/modules/notifications/outbox.module.ts`
- Create: `backend/src/modules/appointments/numbering.spec.ts`

**Interfaces:**
- `NumberingService.next(tx: Tx, tenantId: string, clinicCode: string, scheduledDateKey: string): Promise<string>` — atomic `INSERT ... ON CONFLICT (tenant_id, date_key) DO UPDATE SET last_value = appointment_sequences.last_value + 1 RETURNING last_value`, formats `${clinicCode}-${scheduledDateKey}-${String(val).padStart(6, '0')}`.
- `IdempotencyService.run<T>(tx: Tx, tenantId: string, scope: string, key: string | undefined, requestBody: unknown, fn: () => Promise<{ statusCode: number; body: T }>): Promise<{ statusCode: number; body: T; replayed: boolean }>` — hashes canonical JSON body (`SHA-256`); returns saved response if matching key+hash; throws `409 IDEMPOTENCY_KEY_REUSED` if same key with different hash; stores record with 24h `expiresAt`.
- `OutboxService.enqueueAppointmentEvent(tx: Tx, event: { tenantId: string; appointmentId: string; statusLogId: string; eventType: AppointmentEventType; metadata?: Record<string, string> }): Promise<void>` — inserts one `'INTERNAL'` row into `notification_jobs` (`dedupeKey = `${appointmentId}:${eventType}:${statusLogId}``, no raw phone or notes).

- [ ] **Step 1: Write unit tests for `numbering.spec.ts` (formatting, padding past 6 digits) and idempotency canonical hash helper**
- [ ] **Step 2: Run `cd backend && npm test -- src/modules/appointments/numbering.spec.ts`**
  Expected: FAIL.
- [ ] **Step 3: Implement `numbering.service.ts`, `idempotency.service.ts`, `outbox.service.ts`, `outbox.module.ts`**
- [ ] **Step 4: Run `cd backend && npm test -- src/modules/appointments/numbering.spec.ts`**
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(appointments): add transactional numbering, idempotency, and outbox services"`

### Task 5: Booking Service, Holds & Availability Endpoints

**Files:**
- Modify: `backend/src/modules/scheduling/availability.service.ts` (add optional `excludeAppointmentId` / `excludeHoldId` on `assertFree`)
- Modify: `backend/src/modules/scheduling/rules.ts` (pass exclusions to `loadRules` / `freeSlots`)
- Create: `backend/src/modules/appointments/appointments.dto.ts`
- Create: `backend/src/modules/appointments/appointments.service.ts`
- Create: `backend/src/modules/appointments/appointments.controller.ts`
- Create: `backend/src/modules/appointments/appointments.module.ts`
- Modify: `backend/src/app.module.ts`
- Create: `backend/test/appointments-booking.spec.ts`

**Interfaces:**
- `AvailabilityService.assertFree(tx, tenantId, wanted: WantedSlot & { excludeAppointmentId?: string; excludeHoldId?: string }): Promise<Slot>`
- Endpoints under `/api/v1/appointments`:
  - `GET /availability` (`appointment:read`) — checks doctor visibility (`404` for unauthorized doctor), resolves `appointmentType` against `scheduling_settings.appointment_types` (`400 UNKNOWN_APPOINTMENT_TYPE`), calls `AvailabilityService.find`
  - `POST /holds` (`appointment:create`) — creates 10m `CHECKOUT` hold via `AvailabilityService.hold`
  - `DELETE /holds/:id` (`appointment:create`) — releases `CHECKOUT` hold
  - `POST /` (`appointment:create`) — supports `Idempotency-Key` header & optional `holdId`; locks doctor, cleans expired holds, validates branch/doctor/patient (active, non-erased, non-merged), releases `holdId`, calls `assertFree`, assigns `appointmentNumber` using scheduled `startsAt` clinic-local date, sets `PENDING_APPROVAL` (with `approvalExpiresAt`) or `CONFIRMED` per policy, writes `appointment_status_logs`, `notification_jobs`, `audit_logs`, `patient_access_logs`, maps `23P01` → `409 SLOT_TAKEN`
  - `GET /` (`appointment:read`) — server-side paginated/filtered (`from`, `to`, `doctorId`, `branchId`, `status`, `source`, `search` by patient name/number/full phone), **masked phone only**
  - `GET /summary` (`appointment:read`) — KPI counts (today, total, pendingApproval, confirmed, cancelled, completed, noShow, upcoming)
  - `GET /pending-approval` (`appointment:read`) — ordered soonest `approvalExpiresAt` first
  - `GET /:id` (`appointment:read`) — full detail with decrypted phone (`VIEW` access log), reschedule requests, cancellation
  - `GET /:id/history` (`appointment:read`) — `appointment_status_logs`, reschedule requests, cancellation

- [ ] **Step 1: Write `backend/test/appointments-booking.spec.ts`** covering valid booking, invalid doctor/patient/branch, outside hours, break, holiday, doctor leave, `UNKNOWN_APPOINTMENT_TYPE`, duration precedence (`appointment_type` → `doctor_schedule` → `doctor_profile`), `CHECKOUT` hold create/consume/release, `Idempotency-Key` replay & mismatched-payload `409 IDEMPOTENCY_KEY_REUSED`, unique immutable `CLINICCODE-YYYYMMDD-000001` format, masked phone in list vs decrypted + logged in detail, and Review Focus #4 (`DOCTOR` calling `GET /appointments/availability` for another doctor → `404`).
- [ ] **Step 2: Run `cd backend && npm run test:integration -- test/appointments-booking.spec.ts`**
  Expected: FAIL.
- [ ] **Step 3: Implement `appointments.dto.ts`, `appointments.service.ts`, `appointments.controller.ts`, `appointments.module.ts`, update `rules.ts`/`availability.service.ts`, register module in `app.module.ts`**
- [ ] **Step 4: Run `cd backend && npm run test:integration -- test/appointments-booking.spec.ts test/availability.spec.ts`**
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(appointments): add booking engine, holds, availability, and read APIs"`

---

## Sprint 3 & 4: Approval, Rescheduling, Cancellation & Expiry Worker

### Task 6: Approval, Rejection, Completion & No-Show Workflows

**Files:**
- Create: `backend/src/modules/appointments/appointments-lifecycle.service.ts`
- Modify: `backend/src/modules/appointments/appointments.controller.ts`, `appointments.dto.ts`, `appointments.module.ts`

**Interfaces:**
- `POST /appointments/:id/approve` (`appointment:approve`, `Idempotency-Key`) — locks doctor + appointment, verifies `PENDING_APPROVAL` and not expired (else expires inline & returns `409 APPOINTMENT_EXPIRED`), re-validates via `assertFree({ excludeAppointmentId })`, transitions → `CONFIRMED`, writes status log + `appointment.approved` outbox + audit.
- `POST /appointments/:id/reject` (`appointment:approve`, required `reason`) — on `PENDING_APPROVAL` → `REJECTED` (terminal); on `RESCHEDULE_REQUESTED` → marks request `REJECTED`, releases `RESCHEDULE` hold, restores `previousStatus` (if `PENDING_APPROVAL` and expired → `EXPIRED`).
- `POST /appointments/:id/complete` (`appointment:manage` or owning `DOCTOR`) — `CONFIRMED` only (and `startsAt <= now`, else `409 TOO_EARLY`) → `COMPLETED`.
- `POST /appointments/:id/no-show` (`appointment:manage` or owning `DOCTOR`) — `CONFIRMED` only (`startsAt <= now`) → `NO_SHOW`.

- [ ] **Step 1: Write workflow assertions in `backend/test/appointments-workflow.spec.ts` for approve, inline-expired approve, conflict-on-approve (`SLOT_CONFLICT`), reject on `PENDING_APPROVAL`, complete/no-show (`TOO_EARLY` check), and invalid terminal transitions**
- [ ] **Step 2: Run `cd backend && npm run test:integration -- test/appointments-workflow.spec.ts`**
  Expected: FAIL.
- [ ] **Step 3: Implement approve/reject/complete/no-show in `appointments-lifecycle.service.ts` and wire controller routes**
- [ ] **Step 4: Run `cd backend && npm run test:integration -- test/appointments-workflow.spec.ts`**
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(appointments): add approval, rejection, complete, and no-show workflows"`

### Task 7: Rescheduling & Cancellation Workflows

**Files:**
- Modify: `backend/src/modules/appointments/appointments-lifecycle.service.ts`, `appointments.controller.ts`, `appointments.dto.ts`
- Modify: `backend/test/appointments-workflow.spec.ts`

**Interfaces:**
- `POST /appointments/:id/reschedule-request` (`appointment:read` + ownership/role check) — honors `reschedulePolicy` for doctors/external requests (`NONE` → `403`, `APPROVAL` → `PENDING` request + `RESCHEDULE` hold + `RESCHEDULE_REQUESTED`, `DIRECT` → atomic swap); admins/approvers may always reschedule directly or propose; enforces `maxReschedulesPerAppointment`.
- `POST /appointments/:id/suggest-alternative` (`appointment:approve`) — creates `PENDING` reschedule request with `previousStatus`, `RESCHEDULE` hold expiring in `approvalExpiryMinutes`, moves appointment to `RESCHEDULE_REQUESTED`, pauses `approval_expires_at`.
- `POST /appointments/:id/approve-reschedule` (`appointment:approve`, `Idempotency-Key`) — releases `RESCHEDULE` hold, re-validates target via `assertFree({ excludeAppointmentId })`, updates appointment times + `rescheduleCount + 1` + status `CONFIRMED`, preserves old times in `appointment_reschedule_requests` & `appointment_status_logs`, emits `appointment.rescheduled`.
- `POST /appointments/:id/cancel` (`appointment:read` + ownership/role check, required `reason`) — allowed from `PENDING_APPROVAL`, `CONFIRMED`, `RESCHEDULE_REQUESTED`; checks `patientCancelCutoffMinutes` for patient cancellations; releases open `RESCHEDULE` hold; inserts `appointment_cancellations` row; emits `appointment.cancelled`; never deletes row.

- [ ] **Step 1: Add reschedule & cancel tests to `backend/test/appointments-workflow.spec.ts`**, including Review Focus #1 (rejecting a reschedule on a `CONFIRMED` appointment restores `CONFIRMED` with original time intact; rejecting on `PENDING_APPROVAL` restores `PENDING_APPROVAL` or expires if past deadline), `maxReschedulesPerAppointment`, `reschedulePolicy` (`NONE`/`APPROVAL`/`DIRECT`), `suggest-alternative`, and patient cancel cutoff.
- [ ] **Step 2: Run `cd backend && npm run test:integration -- test/appointments-workflow.spec.ts`**
  Expected: FAIL.
- [ ] **Step 3: Implement reschedule & cancel methods and controller routes**
- [ ] **Step 4: Run `cd backend && npm run test:integration -- test/appointments-workflow.spec.ts`**
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(appointments): add rescheduling and cancellation workflows"`

### Task 8: Expiry & Notification Outbox Worker + Docker Service

**Files:**
- Create: `backend/src/modules/appointments/appointments-worker.ts`
- Create: `backend/src/scripts/appointment-worker.ts`
- Modify: `backend/package.json` (add `appointments:worker` script)
- Modify: `docker-compose.yml`, `docker-compose.dev.yml` (add `appointment-worker` service looping like `retention`)
- Create: `backend/test/appointments-worker.spec.ts`

**Interfaces:**
- `runAppointmentWorkerTick(db: DbService, audit: AuditService, outbox: OutboxService, opts?: { now?: Date }): Promise<{ expiredApprovals: number; expiredReschedules: number; deletedHolds: number; deletedIdempotency: number; sentEvents: number; failedEvents: number; deadEvents: number }>`
- Loops clinic IDs via `db.platform('', tx => tx.clinic.findMany({ select: { id: true } }))` (matching `runRetention` — zero widening of RLS privileges!), then executes per clinic inside `db.tenant({ tenantId, userId: '' })` with `FOR UPDATE SKIP LOCKED`.
- Reclaims stale `PROCESSING` outbox rows (`locked_at < now - 5m`), retries failures with exponential backoff `min(30s * 2^attempts, 1h)` up to `max_attempts`, then `DEAD`.

- [ ] **Step 1: Write `backend/test/appointments-worker.spec.ts`** covering: expiring `PENDING_APPROVAL` releases slot for new booking + emits `appointment.expired`; expiring reschedule on `CONFIRMED` restores `CONFIRMED` (Review Focus #1); expiring reschedule on expired `PENDING_APPROVAL` moves to `EXPIRED`; purging expired holds & idempotency keys; Review Focus #5 (stale `PROCESSING` outbox row older than 5m reclaimed on restart, failed delivery retries with backoff and hits `DEAD` at `max_attempts`, idempotent replay never duplicates).
- [ ] **Step 2: Run `cd backend && npm run test:integration -- test/appointments-worker.spec.ts`**
  Expected: FAIL.
- [ ] **Step 3: Implement `appointments-worker.ts`, `scripts/appointment-worker.ts`, `package.json` script, and `appointment-worker` container in `docker-compose.yml` / `docker-compose.dev.yml`**
- [ ] **Step 4: Run `cd backend && npm run test:integration -- test/appointments-worker.spec.ts` and `docker compose -f docker-compose.yml -f docker-compose.dev.yml config --quiet`**
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(worker): add postgres-authoritative expiry and outbox worker"`

---

## Sprint 5 & 6: Calendar Integration & Frontend Screens

### Task 9: Calendar Appointment Enrichment

**Files:**
- Modify: `backend/src/modules/scheduling/calendar.service.ts`
- Modify: `backend/src/modules/scheduling/scheduling.dto.ts` (optional `includeCancelled` query)
- Modify: `backend/test/availability.spec.ts`

**Interfaces:**
- Each appointment item in `GET /calendar/{day,week}` includes `{ id, appointmentNumber, status, source, branchId, start, end }` — **never** `patientId`, `fullName`, or `phone`.
- `SHOWN` includes `PENDING_APPROVAL`, `RESCHEDULE_REQUESTED`, `CONFIRMED`, `COMPLETED`, `NO_SHOW` (plus `CANCELLED` only when `includeCancelled=true`).

- [ ] **Step 1: Add calendar tests in `backend/test/availability.spec.ts` asserting `appointmentNumber` & `source` appear, `CANCELLED` respects `includeCancelled`, and response JSON contains zero patient name/phone fields**
- [ ] **Step 2: Run `cd backend && npm run test:integration -- test/availability.spec.ts`**
  Expected: FAIL.
- [ ] **Step 3: Update `calendar.service.ts` and `scheduling.dto.ts`**
- [ ] **Step 4: Run `cd backend && npm run test:integration -- test/availability.spec.ts`**
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(calendar): expose appointment numbers and lifecycle statuses without patient PII"`

### Task 10: Frontend Types, API Helpers, Navigation & Small Bug Fixes

**Files:**
- Modify: `frontend/src/lib/types.ts`, `frontend/src/lib/format.ts`, `frontend/src/lib/schedule.ts`
- Create: `frontend/src/lib/appointments.ts`, `frontend/src/lib/appointments.test.ts`
- Modify: `frontend/src/components/shell.tsx` (add `Appointments` + `Approvals` badge nav items, fix `Bell` overflow link bug)
- Modify: `frontend/src/pages/clinic/staff.tsx` (add `approvesAppointments` checkbox + fix `dirty.x && body.x` bug sending `false` for untouched fields)
- Modify: `frontend/src/pages/clinic/doctors.tsx` (extend `RulesDialog` with approval expiry, reschedule policy, max reschedules, cancel cutoff, appointment types)
- Modify: `frontend/src/app.tsx`

- [ ] **Step 1: Write unit tests in `frontend/src/lib/appointments.test.ts` for status labels/tones, expiry countdown formatting, allowed actions per status & role, and `Idempotency-Key` generation**
- [ ] **Step 2: Run `cd frontend && npm test -- src/lib/appointments.test.ts`**
  Expected: FAIL.
- [ ] **Step 3: Implement `types.ts`, `format.ts`, `appointments.ts`, `shell.tsx`, `staff.tsx`, `doctors.tsx`, and route registration in `app.tsx`**
- [ ] **Step 4: Run `cd frontend && npm test && npm run typecheck && npm run lint`**
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(frontend): add appointment types, navigation, rules dialog, and shell/staff fixes"`

### Task 11: Booking, Approvals, Appointment Dashboards & Detail Views

**Files:**
- Create: `frontend/src/components/book-appointment-dialog.tsx`
- Create: `frontend/src/components/appointment-dialogs.tsx`
- Create: `frontend/src/pages/clinic/appointments.tsx`
- Create: `frontend/src/pages/clinic/appointment.tsx`
- Create: `frontend/src/pages/clinic/approvals.tsx`
- Modify: `frontend/src/pages/clinic/overview.tsx` (add Today's Appointments KPI + Pending Approvals callout for Admin/Receptionist/Doctor)

- [ ] **Step 1: Implement `book-appointment-dialog.tsx` (patient search combobox `/clinic/patients/search`, branch/doctor/date/type selectors, live `/appointments/availability` slots, `Idempotency-Key` header, optional checkout hold release on close, non-clinical notes reminder) and `appointment-dialogs.tsx` (approve, reject, reschedule, suggest-alternative, cancel, merge patient)**
- [ ] **Step 2: Implement `appointments.tsx` (KPI summary strip, server-side filters for date/doctor/branch/status/source/search, paginated table with masked phone + status chips + actions menu; automatically scoped for `DOCTOR`), `appointment.tsx` (detail view with decrypted phone, immutable number, timeline, reschedule diff, gated actions), `approvals.tsx` (countdown timer queue), and update `overview.tsx`**
- [ ] **Step 3: Run `cd frontend && npm run typecheck && npm run lint && npm run build`**
  Expected: PASS with zero errors.
- [ ] **Step 4: Commit**
  `git commit -m "feat(frontend): add appointment booking, dashboards, approvals, and detail views"`

### Task 12: Enhanced Patient Screens & Calendar UI

**Files:**
- Modify: `frontend/src/components/patient-form.tsx` (optional email, DOB, gender, address, `allowDuplicatePhone` override after `409 DUPLICATE_PHONE` warning)
- Modify: `frontend/src/pages/clinic/patients.tsx` (active/inactive filter & status chip)
- Modify: `frontend/src/pages/clinic/patient.tsx` (extra profile fields, active/inactive toggle, `Merge duplicate` dialog gated by `patient:merge`, `Upcoming / History / Cancelled` appointment tabs)
- Modify: `frontend/src/pages/clinic/calendar.tsx` (show `appointmentNumber` + status colors for `PENDING_APPROVAL`, `RESCHEDULE_REQUESTED`, `CONFIRMED`, `COMPLETED`, `NO_SHOW`, optional `Cancelled` toggle; **zero patient details**)

- [ ] **Step 1: Update `patient-form.tsx`, `patients.tsx`, `patient.tsx`, and `calendar.tsx`**
- [ ] **Step 2: Run `cd frontend && npm run typecheck && npm run lint && npm test && npm run build`**
  Expected: PASS.
- [ ] **Step 3: Commit**
  `git commit -m "feat(frontend): enhance patient screens and calendar with appointment data"`

---

## Sprint 7 & 8: Concurrency, Security, E2E, Regression & Documentation

### Task 13: Concurrency, Security & Access-Control Test Suite

**Files:**
- Create: `backend/test/appointments-concurrency.spec.ts`
- Modify: `backend/test/access-control.spec.ts` (update route counts & add all new `/appointments/*` + `/clinic/patients/*` routes to role matrix)
- Modify: `backend/test/rls.spec.ts` (verify `clinics.code` lock trigger — Review Focus #3)
- Modify: `scripts/rls-mutation-check.sh` (include `appointments-booking.spec.ts` in app-layer isolation proof)

- [ ] **Step 1: Write `backend/test/appointments-concurrency.spec.ts`** covering:
  - 12 simultaneous `POST /appointments` for same slot → 1 succeeds, 11 return `409 SLOT_TAKEN`
  - 12 simultaneous bookings for different slots → 12 unique sequential `appointmentNumber`s (zero duplicates, zero gaps reused)
  - Concurrent duplicate `Idempotency-Key` requests → same appointment returned, 1 row in DB
  - Concurrent double-approve → 1 succeeds, 1 returns `409 INVALID_TRANSITION`
  - Simultaneous cancel vs approve → exactly one terminal winner, consistent `appointment_status_logs`
  - Concurrent reschedules to same target slot → 1 succeeds, 1 `409 SLOT_TAKEN`
  - Cross-tenant & IDOR matrix for all appointment & patient endpoints
- [ ] **Step 2: Update `access-control.spec.ts` and `scripts/rls-mutation-check.sh`**
- [ ] **Step 3: Run full backend suite**
  Run: `./scripts/test.sh`
  Expected: PASS (unit + lint + typecheck + audit + migrations + integration + RLS mutation check).
- [ ] **Step 4: Commit**
  `git commit -m "test(backend): add concurrency, security, and access-control tests for phase 3"`

### Task 14: Playwright E2E Tests

**Files:**
- Create: `frontend/e2e/appointments.spec.ts`
- Modify: `frontend/e2e/patients.spec.ts`, `frontend/e2e/scheduling.spec.ts`, `frontend/e2e/access.spec.ts`

- [ ] **Step 1: Write `frontend/e2e/appointments.spec.ts`** covering:
  - Receptionist books appointment for patient (masked phone in table, decrypted on detail)
  - Doctor views own pending approval, suggests alternative time, admin approves reschedule
  - Admin rejects pending request with reason; receptionist cancels confirmed booking with reason
  - Calendar displays appointment numbers & statuses with zero patient names/phones
  - Patient screen duplicate-phone warning & admin merge flow
  - Responsive + axe-core (`wcag2a/2aa/21a/21aa`) + horizontal overflow checks on phone (`360x740`) & desktop (`1280x800`)
- [ ] **Step 2: Run `./scripts/e2e.sh`**
  Expected: PASS (all existing Phase 1/2 E2E specs + new Phase 3 specs).
- [ ] **Step 3: Commit**
  `git commit -m "test(e2e): add playwright coverage for phase 3 appointments and patients"`

### Task 15: Documentation & Final Verification Report

**Files:**
- Create: `docs/PHASE-3-IMPLEMENTATION.md`
- Create: `docs/APPOINTMENT-BOOKING-ENGINE.md`
- Create: `docs/APPOINTMENT-LIFECYCLE.md`
- Create: `docs/APPROVAL-WORKFLOW.md`
- Create: `docs/DOUBLE-BOOKING-PREVENTION.md`
- Create: `docs/APPOINTMENT-API.md`
- Create: `docs/PHASE-3-TEST-REPORT.md`
- Modify: `README.md`, `PRODUCT.md`

- [ ] **Step 1: Write all 7 Phase 3 docs from verified implementation & actual test output; update `README.md` (API table, upgrade notes, worker service) and `PRODUCT.md` (move appointments/booking from planned to available, keeping WhatsApp/Google Calendar/billing planned)**
- [ ] **Step 2: Verify Docker configs and run final regression checks (`docker compose -f docker-compose.yml -f docker-compose.dev.yml config --quiet && docker compose -f docker-compose.test.yml config --quiet && git status -s`)**
- [ ] **Step 3: Commit**
  `git commit -m "docs: add phase 3 implementation, API, lifecycle, and test documentation"`

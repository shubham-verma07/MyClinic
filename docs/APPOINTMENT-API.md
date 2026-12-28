# API reference: appointments and Phase 3 endpoints

Base path `/api/v1`. Send `Authorization: Bearer …` and `X-Clinic-Id` for clinic routes. Full OpenAPI schemas are served at `/api/docs` when `SWAGGER_ENABLED=true`. For Phase 1 routes see `README.md`; for Phase 2 doctor/scheduling routes see `docs/API-REFERENCE.md`.

## Appointments (`appointments.controller.ts`)

| Method and path | Permission | Headers / notes |
|---|---|---|
| `GET /appointments/availability` | `appointment:read` | Query: `doctorId`, `branchId?`, `from?`, `to?`, `appointmentType?`, `duration?` (5–240) |
| `POST /appointments/holds` | `appointment:create` | Creates 10-minute `CHECKOUT` hold |
| `DELETE /appointments/holds/:id` | `appointment:create` | Releases a `CHECKOUT` hold (`204`) |
| `GET /appointments/summary` | `appointment:read` | Query: `doctorId?`, `branchId?`. Returns `today`, `total`, `pendingApproval`, `approvablePendingApproval`, `confirmed`, `cancelled`, `completed`, `noShow`, `upcoming` |
| `GET /appointments/pending-approval` | `appointment:read` | Ordered soonest `approvalExpiresAt` first; masked phone |
| `POST /appointments` | `appointment:create` | Optional `Idempotency-Key` (max 128 chars). Staff `source`: `ADMIN`, `RECEPTIONIST`, `INTERNAL_API`. Masked phone in response |
| `GET /appointments` | `appointment:read` | Query: `from?`, `to?`, `doctorId?`, `branchId?`, `status?`, `source?`, `search?`, pagination. Masked phone |
| `GET /appointments/:id` | `appointment:read` | Decrypted phone; logs `VIEW` in `patient_access_logs` |
| `GET /appointments/:id/history` | `appointment:read` | Returns `statusLogs`, `rescheduleRequests`, `cancellation` |
| `POST /appointments/:id/approve` | `appointment:approve` | Service checks `canApprove`. Optional `Idempotency-Key` |
| `POST /appointments/:id/reject` | `appointment:approve` | Service checks `canApprove`. Body: `{ reason }`. Rejects `PENDING_APPROVAL` or declines `RESCHEDULE_REQUESTED` |
| `POST /appointments/:id/complete` | `appointment:manage` or `appointment:approve` | Service checks `canManage`. Requires `CONFIRMED` and `startsAt <= now` |
| `POST /appointments/:id/no-show` | `appointment:manage` or `appointment:approve` | Service checks `canManage`. Requires `CONFIRMED` and `startsAt <= now` |
| `POST /appointments/:id/reschedule-request` | `appointment:read` | Body: `branchId`, `startsAt`, `appointmentType?`, `reason?`, `asPatient?`, `direct?` |
| `POST /appointments/:id/suggest-alternative` | `appointment:approve` | Service checks `canApprove`. Creates pending `RESCHEDULE_REQUESTED` proposal |
| `POST /appointments/:id/approve-reschedule` | `appointment:approve` | Service checks `canApprove` + target branch. Body: `{ note? }`. Optional `Idempotency-Key` |
| `POST /appointments/:id/cancel` | `appointment:read` | Body: `{ reason, asPatient? }`. Never deletes row |

## Patients (`privacy.module.ts` — `PatientsController`)

| Method and path | Permission | Notes |
|---|---|---|
| `GET /clinic/patients` | `patient:read` | Extended filter `isActive?`; excludes erased and merged rows; masked phone |
| `GET /clinic/patients/search` | `patient:read` | Query: `q` (min 2 chars or full phone), `limit` (1–50, default `10`). Masked phone |
| `POST /clinic/patients` | `patient:manage` | Extended profile fields + `allowDuplicatePhone?` |
| `GET /clinic/patients/:id` | `patient:read` | Decrypted phone, `mergedFromIds`, resolved `consents`; logs `VIEW` |
| `PATCH /clinic/patients/:id` | `patient:manage` | Updates profile fields or `isActive` |
| `GET /clinic/patients/:id/appointments` | `patient:read` | Query: `bucket` (`upcoming`, `history`, `cancelled`, `all`), pagination; scoped to caller visibility |
| `POST /clinic/patients/:id/merge` | `patient:merge` (`CLINIC_ADMIN`) | Body: `{ targetPatientId, reason }`. Moves appointments, logs `MERGE` and audit event |

Existing patient endpoints (`consents`, `erasure-requests`, `export`, `access-log`) remain as documented in `README.md`.

## Calendar (`scheduling.controller.ts`)

| Method and path | Permission | Notes |
|---|---|---|
| `GET /calendar/day` | `doctor:read` | Added `includeCancelled?` query flag. Items include `id`, `appointmentNumber`, `status`, `source`, `branchId`, `start`, `end` |
| `GET /calendar/week` | `doctor:read` | Same zero-PII fields |
| `GET /calendar/month` | `doctor:read` | Counts per day; empty `appointments` list |

**Zero-PII calendar rule:** calendar endpoints never return patient IDs, names, phones, emails, or notes, and do not write patient read entries to `patient_access_logs`.

## Holidays and scheduling settings (`scheduling.controller.ts`)

| Method and path | Permission | Notes |
|---|---|---|
| `GET /holidays`, `POST /holidays`, `PATCH /holidays/:id`, `DELETE /holidays/:id` | `doctor:read` / `holiday:manage` | Unchanged from Phase 2 |
| `GET /scheduling-settings` | `doctor:read` | Includes Phase 3 fields: `approvalExpiryMinutes`, `reschedulePolicy`, `maxReschedulesPerAppointment`, `patientCancelCutoffMinutes`, `requireApprovalForStaff`, `requireApprovalForExternal`, `appointmentTypes` |
| `PATCH /scheduling-settings` | `clinic:update` | Validates `approvalExpiryMinutes` (5–1440), `maxReschedulesPerAppointment` (0–20), `patientCancelCutoffMinutes` (0–10080), unique case-insensitive `appointmentTypes.code` (max 50) |

## Staff (`staff.controller.ts`)

| Method and path | Permission | Phase 3 addition |
|---|---|---|
| `POST /clinic/staff` | `staff:manage` | Optional `approvesAppointments?: boolean` |
| `PATCH /clinic/staff/:id` | `staff:manage` | Optional `approvesAppointments?: boolean` |
| `GET /clinic/staff`, `GET /clinic/staff/:id` | `staff:read` | Returns `approvesAppointments` |

## Clinics (`clinics.controller.ts`, `@SuperAdminOnly()`)

| Method and path | Access | Phase 3 addition |
|---|---|---|
| `POST /platform/clinics` | Super Admin | Optional `code` (2–10 uppercase alphanumeric); auto-derived collision-free from `slug` when omitted |
| `PATCH /platform/clinics/:id` | Super Admin | Optional `code`; locked with `409 CLINIC_CODE_LOCKED` once any appointment exists |
| `GET /platform/clinics`, `GET /platform/clinics/:id` | Super Admin | Returns `code` |

## PII masking and decryption rules

- **Masked (`••••1234`):** `GET /appointments`, `GET /appointments/pending-approval`, `POST /appointments` (and its cached `idempotency_records` copy), `GET /clinic/patients`, `GET /clinic/patients/search`, and `DUPLICATE_PHONE` conflict match previews.
- **Decrypted:** `GET /appointments/:id` and `GET /clinic/patients/:id` (plus `POST`/`PATCH` patient and `GET /clinic/patients/:id/export`). Every read logs `VIEW` (or `LIST` for list/search endpoints) in `patient_access_logs`.
- **Zero-PII:** `GET /calendar/*` and `notification_jobs.payload` never carry patient identity fields or decrypted phone numbers.

## Key error codes

`{ "error": { "code", "message", "details", "requestId" } }`

| Status | Codes |
|---|---|
| 400 | `VALIDATION_FAILED`, `INVALID_DATES`, `RANGE_TOO_LONG`, `UNKNOWN_APPOINTMENT_TYPE`, `EXTERNAL_SOURCE_FORBIDDEN`, `INVALID_IDEMPOTENCY_KEY`, `INVALID_DATE_KEY`, `INVALID_CLINIC_CODE`, `INVALID_SEQUENCE_VALUE` |
| 403 | `CLINIC_ACCESS_DENIED`, `APPROVAL_FORBIDDEN`, `MANAGE_FORBIDDEN`, `RESCHEDULE_DISABLED` |
| 404 | `NOT_FOUND` (missing record, cross-tenant ID, or branch outside caller scope) |
| 409 | `SLOT_TAKEN`, `SLOT_CONFLICT` (with `details.reason`), `HOLD_INVALID`, `HOLD_EXPIRED`, `HOLD_MISMATCH`, `HOLD_NOT_RELEASABLE`, `IDEMPOTENCY_KEY_REUSED`, `INVALID_TRANSITION`, `APPOINTMENT_EXPIRED`, `RESCHEDULE_EXPIRED`, `RESCHEDULE_REQUEST_MISSING`, `MAX_RESCHEDULES_REACHED`, `CANCEL_CUTOFF_PASSED`, `TOO_EARLY`, `BRANCH_INACTIVE`, `PATIENT_ERASED`, `PATIENT_MERGED`, `PATIENT_INACTIVE`, `DUPLICATE_PHONE`, `SAME_PATIENT`, `ERASURE_PENDING`, `CLINIC_CODE_LOCKED`, `CLINIC_CODE_TAKEN`, `SLUG_TAKEN` |

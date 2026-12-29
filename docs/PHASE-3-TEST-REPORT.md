# Phase 3 Test Report

Verified on branch `feature/phase-3-appointment-booking` (base `main` at `8295356`).

## Summary

| Suite | Command | Result |
|---|---|---|
| Backend static (typecheck + oxlint + `npm audit --audit-level=high`) | `./scripts/test.sh` (`backend-static`) | PASS |
| Backend unit tests (Vitest) | `./scripts/test.sh` (`backend-unit`) | `108 passed (108)` |
| Backend integration tests (PostgreSQL 18 + Redis 8 + KMS + Mailpit) | `./scripts/test.sh` (`integration`) | `258 passed (258)` |
| Database migrations & upgrade path | `./scripts/test.sh` (`migrations`) | PASS |
| RLS mutation check (app-layer isolation proof, incl. `appointments-booking.spec.ts`) | `./scripts/test.sh` (`integration`) | PASS |
| Frontend static (`tsc -b` + oxlint + `npm audit --audit-level=high`) | `./scripts/test.sh` (`frontend`) | PASS |
| Frontend unit tests (Vitest) | `./scripts/test.sh` (`frontend`) | `49 passed (49)` |
| Frontend production build | `cd frontend && npm run build` | PASS (`dist/` built in 803ms) |
| Playwright E2E + axe-core WCAG 2.1 A/AA (`360×740` & `1280×800`) | `./scripts/e2e.sh` | `36 passed (2.4m)` |
| Docker Compose validation (`dev` + `test`) | `docker compose -f docker-compose.yml -f docker-compose.dev.yml config --quiet && docker compose -f docker-compose.test.yml config --quiet` | PASS |

## Key Verification Output

### `./scripts/test.sh` (Duration: 1m35s, Exit 0)

```text
ok    backend-unit Tests  108 passed (108)
ok    frontend Tests  49 passed (49)
ok    migrations
ok    backend-static
ok    integration Tests  258 passed (258)
```

### `./scripts/e2e.sh` (Full Docker stack incl. `appointment-worker`, Exit 0)

```text
Running 36 tests using 3 workers
  36 passed (2.4m)
```

## Phase 3 Scenarios Verified

- **Concurrency & double-booking prevention** (`backend/test/appointments-concurrency.spec.ts`, 9 tests):
  - 12 simultaneous `POST /appointments` for the same slot → 1× `201`, 11× `409 SLOT_TAKEN`.
  - 12 simultaneous bookings on distinct slots → 12 unique sequential `appointmentNumber` values (no duplicates, no gap reuse).
  - 8 concurrent duplicate `Idempotency-Key` requests → 1 appointment row, 1 idempotency record, sequence value `1`.
  - Concurrent double-approve → 1× `200`, 1× `409 INVALID_TRANSITION`.
  - Simultaneous cancel vs approve → single terminal winner with consistent `appointment_status_logs` and `appointment_cancellations`.
  - Concurrent reschedules to the same target slot (`DIRECT` and `APPROVAL`) → 1× `200`, 1× `409 SLOT_TAKEN`.
  - Cross-tenant matrix (Clinic B admin/doctor/receptionist → `404` on Clinic A IDs, empty list/search results) and same-clinic IDOR matrix.
  - Dual-role `['DOCTOR', 'RECEPTIONIST']` without `approvesAppointments` `approvablePendingApproval` summary scoping.
- **Approval, rescheduling & cancellation workflows** (`backend/test/appointments-workflow.spec.ts`, 18 tests):
  - Review Focus #1: rejecting or expiring a reschedule on `CONFIRMED` restores `CONFIRMED` with original time/branch intact; on `PENDING_APPROVAL` restores `PENDING_APPROVAL` or expires inline when lapsed.
  - Authorization before idempotency replay on `approve` and `approve-reschedule`.
  - Non-approver (`RECEPTIONIST`, dual-role without `approvesAppointments`, `asPatient: true`) policy enforcement under `NONE`/`APPROVAL`/`DIRECT`, including preventing auto-confirmation of `PENDING_APPROVAL` or expired appointments.
  - Branch-scoped approver receptionist blocked (`404`) from approving a move into an unassigned branch (`assertBranchAllowed(access, req.proposedBranchId)`).
- **Expiry & notification outbox worker** (`backend/test/appointments-worker.spec.ts`, 6 tests):
  - Overdue `PENDING_APPROVAL` expiry, hold release, `appointment.expired` outbox event (PII-free, dispatched in same tick via `runAt: now`), and slot rebooking.
  - Reschedule expiry restoring `CONFIRMED` or expiring lapsed `PENDING_APPROVAL`.
  - Expired hold & idempotency purge preserving unexpired rows.
  - Review Focus #5: stale `PROCESSING` reclamation (`locked_at < now - 5m`), exhausted stale rows → `DEAD` without delivery, backoff `min(30s * 2^attempts, 1h)`, error truncation (≤500 chars), default tick skipping `WHATSAPP` rows.
  - Outbox lease fencing (`lockedAt` + `attempts`) preventing stalled workers from overwriting reclaimed leases.
- **Database, RLS & migration invariants** (`backend/test/rls.spec.ts`, 51 tests; `backend/test/access-control.spec.ts`, 10 tests; `backend/test/availability.spec.ts`, 17 tests):
  - Review Focus #3: `clinics.code` collision-free backfill + edit-lock trigger (`23001`, `clinic code cannot be changed`) verified in both `tenant` and `platform` scopes.
  - Review Focus #4: `DOCTOR` querying another doctor's availability returns `404`; `GET /clinic/patients/:id/appointments` returns only own appointments.
  - Calendar endpoints return `{ id, appointmentNumber, status, source, branchId, start, end }` with zero patient name, phone, or `patientId`, and gate `CANCELLED` behind `includeCancelled=true`.
  - Swagger route inventory locked down (`17` `/appointments` routes with summaries, `12` `/clinic/patients` routes).
- **Browser E2E & accessibility** (`frontend/e2e/appointments.spec.ts` + all existing Phase 1/2 specs, 36 tests total):
  - Receptionist booking (masked `••••XXXX` in list, decrypted on detail).
  - Doctor viewing own pending approval, suggesting alternative time, admin approving reschedule.
  - Admin rejecting pending request with reason; receptionist cancelling confirmed booking with reason.
  - Calendar displaying `appointmentNumber` and statuses (including `Cancelled` toggle) with zero patient PII.
  - Patient `409 DUPLICATE_PHONE` warning + override checkbox + permanent merge flow with merged-into banner and surviving-record link.
  - Zero axe-core (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`) violations and zero horizontal overflow on `360×740` phone and `1280×800` desktop across `/appointments`, `/approvals`, `/appointments/:id`, `/patients`, and `/calendar`.

## Notes & Deferred Follow-Ups

- No WhatsApp Cloud API, Google Calendar OAuth, live email delivery, or patient-facing portal/session role is implemented in Phase 3 (`asPatient` in reschedule/cancel DTOs is caller-declared and must be set server-side in Phase 4).
- Existing Phase 1/2 non-blocking minors tracked in the SDD ledger (e.g., `ApiError.details` widening in `frontend/src/lib/api.ts`, `proposed_appointment_type` column on `appointment_reschedule_requests`, `day-timeline.tsx` popover text, and `parseQueryBool` helper dedup) are documented for future cleanup.
- `oxlint` in `frontend/` reports 29 pre-existing React Compiler / Fast Refresh warnings (0 errors).

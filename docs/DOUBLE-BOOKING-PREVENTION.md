# Double-booking prevention

Booking, holding, rescheduling, and approval rely on layered defenses so concurrent requests cannot double-book a doctor, corrupt status transitions, issue duplicate appointment numbers, or lose outbox events.

## Defense-in-depth layers

1. **Deterministic lock ordering (`lockDoctor` -> row lock):**
   - Every scheduling write, hold, booking, approval, rejection, reschedule, cancellation, and worker expiry locks `doctor_profiles` (`SELECT id FROM doctor_profiles WHERE tenant_id = $1 AND id = $2 FOR UPDATE`) **before** reading availability or locking the `appointments` row (`FOR UPDATE`).
   - Operations for the same doctor serialize cleanly; operations for different doctors run in parallel without waiting.
   - Booking also takes `SELECT id, code, timezone FROM clinics WHERE id = $1 FOR SHARE`, allowing concurrent bookings while blocking concurrent `clinics.code` updates (`FOR UPDATE`).
   - The background worker uses `FOR UPDATE SKIP LOCKED` in the same `doctor_profiles` -> `appointments` -> `appointment_reschedule_requests` order so it never deadlocks with API requests.
   - Patient merge locks both patient rows ordered by UUID (`ORDER BY id FOR UPDATE`) so opposing concurrent merges cannot deadlock.

2. **Re-check on write (`AvailabilityService.assertFree`):**
   - Availability shown earlier is never trusted. Every write transaction purges expired holds for the doctor, loads committed rules/appointments/holds via `loadRules`, and verifies the exact requested slot (including buffer and step interval) before inserting or updating.
   - Approval and reschedule-approval pass `excludeAppointmentId` (and `excludeHoldId` when consuming a reschedule hold) so the appointment does not conflict with itself.

3. **PostgreSQL `btree_gist` exclusion constraints:**
   - Even if application checks were bypassed, PostgreSQL rejects overlapping time ranges with SQLSTATE `23P01` (mapped by `rethrowSlotError` to `409 SLOT_TAKEN`):
     - `appointments_no_overlap` (updated in `20261229000000_appointments_and_booking`):
       ```sql
       EXCLUDE USING gist (
         tenant_id WITH =,
         doctor_profile_id WITH =,
         tstzrange(starts_at, ends_at) WITH &&
       ) WHERE (status IN ('PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'))
       ```
     - `appointment_holds_no_overlap` (from `20261228000000_doctors_and_scheduling`):
       ```sql
       EXCLUDE USING gist (
         tenant_id WITH =,
         doctor_profile_id WITH =,
         tstzrange(starts_at, ends_at) WITH &&
       )
       ```
   - `appointment_reschedule_requests_one_pending` (partial unique index) prevents two concurrent `PENDING` reschedule requests on the same appointment.

4. **Idempotency-Key serialization and replay:**
   - `IdempotencyService.run` acquires `pg_advisory_xact_lock(hashtextextended(tenantId:scope:key, 0))` before querying `idempotency_records`, so simultaneous retries sharing a key execute once even when no row exists yet.
   - Unique constraint `(tenant_id, scope, idempotency_key)` backs this at the table level.

5. **Outbox lease fencing (`locked_at` + `attempts`):**
   - `processOutboxForClinic` claims due jobs atomically with `UPDATE ... FROM (SELECT ... FOR UPDATE SKIP LOCKED)`, setting `status = 'PROCESSING'`, `locked_at = now`, and incrementing `attempts = attempts + 1`.
   - When a worker finishes delivery, it updates using a fenced predicate:
     `WHERE id = job.id AND tenant_id = tenantId AND status = 'PROCESSING' AND locked_at = claimNow AND attempts = job.attempts`.
   - If the worker stalled past `STALE_LOCK_MS` (5 minutes) and another worker reclaimed the job (advancing `locked_at` and `attempts`), the late worker's update affects `0` rows and cannot overwrite the newer attempt's state.
   - Jobs already at `attempts >= max_attempts` whose `PROCESSING` lock goes stale are marked `DEAD`.

## Concurrency test proofs

Verified in `backend/test/appointments-concurrency.spec.ts` and `backend/test/appointments-worker.spec.ts`:

| Suite | Test | What it proves |
|---|---|---|
| `appointments-concurrency.spec.ts` | 12 simultaneous `POST /appointments` for the same slot | Exactly 1 succeeds, 11 receive `409 SLOT_TAKEN` |
| `appointments-concurrency.spec.ts` | 12 simultaneous bookings on different slots | 12 unique sequential `appointmentNumber` values |
| `appointments-concurrency.spec.ts` | Concurrent duplicate `Idempotency-Key` requests | Deduplicated to a single appointment row |
| `appointments-concurrency.spec.ts` | 2 concurrent approvals on the same appointment | Exactly 1 succeeds, other gets `409 INVALID_TRANSITION` |
| `appointments-concurrency.spec.ts` | Simultaneous cancel vs approve | Exactly 1 winner with consistent `appointment_status_logs` |
| `appointments-concurrency.spec.ts` | 2 concurrent direct reschedules to the same slot | Exactly 1 succeeds, other gets `409 SLOT_TAKEN` |
| `appointments-concurrency.spec.ts` | 2 concurrent `APPROVAL` reschedule requests to the same slot | Exactly 1 acquires the reschedule hold |
| `appointments-concurrency.spec.ts` | Cross-tenant and same-clinic IDOR + dual-role matrix | Clinic B blocked on all endpoints; dual-role `approvablePendingApproval` accurate |
| `appointments-worker.spec.ts` | Stale `PROCESSING` lease reclaim and late worker finish | Late stalled worker cannot overwrite reclaimed outbox lease |
| `appointments-worker.spec.ts` | Overdue reschedule expiry on `CONFIRMED` and `PENDING_APPROVAL` | Restores `CONFIRMED` / unexpired `PENDING_APPROVAL`; expires lapsed `PENDING_APPROVAL` |
| `appointments-worker.spec.ts` | Backoff and `DEAD` transition | Reclaims stale locks >5m, backs off exponentially capped at 1h, marks `DEAD` at `max_attempts` |

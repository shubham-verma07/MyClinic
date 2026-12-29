# Appointment lifecycle

All entry points (reception desk, admin, doctor, background worker, and future WhatsApp/online flows) follow the state machine defined in `backend/src/modules/appointments/appointments.port.ts`.

## Statuses

| Status | Occupying? | Terminal? | Meaning |
|---|---|---|---|
| `PENDING_APPROVAL` | Yes | No | Awaiting approval before `approval_expires_at` |
| `CONFIRMED` | Yes | No | Approved or auto-confirmed slot |
| `RESCHEDULE_REQUESTED` | Yes | No | A pending reschedule proposal or suggested alternative is open |
| `REJECTED` | No | Yes | Approval declined with a reason |
| `CANCELLED` | No | Yes | Cancelled with a reason (row kept) |
| `COMPLETED` | No | Yes | Consultation finished (only allowed at or after `startsAt`) |
| `NO_SHOW` | No | Yes | Patient did not attend (only allowed at or after `startsAt`) |
| `EXPIRED` | No | Yes | Approval window lapsed before decision |

Occupying statuses (`PENDING_APPROVAL`, `CONFIRMED`, `RESCHEDULE_REQUESTED`) are enforced both by `OCCUPYING` in `scheduling/rules.ts` and by the PostgreSQL `appointments_no_overlap` exclusion constraint.

## Allowed transitions (`APPOINTMENT_TRANSITIONS`)

| From | Allowed targets |
|---|---|
| `PENDING_APPROVAL` | `CONFIRMED`, `REJECTED`, `RESCHEDULE_REQUESTED`, `CANCELLED`, `EXPIRED` |
| `CONFIRMED` | `RESCHEDULE_REQUESTED`, `CANCELLED`, `COMPLETED`, `NO_SHOW` |
| `RESCHEDULE_REQUESTED` | `PENDING_APPROVAL`, `CONFIRMED`, `REJECTED`, `CANCELLED`, `EXPIRED` |
| `REJECTED` | None |
| `CANCELLED` | None |
| `COMPLETED` | None |
| `NO_SHOW` | None |
| `EXPIRED` | None |

Invalid transitions return `409 INVALID_TRANSITION`. Completion and no-show before `startsAt` return `409 TOO_EARLY`.

## Reschedule rejection and expiry restoration

Each `appointment_reschedule_requests` row stores `previous_status` (`PENDING_APPROVAL` or `CONFIRMED`), the previous slot (`previous_branch_id`, `previous_starts_at`, `previous_ends_at`), the proposed slot (`proposed_branch_id`, `proposed_starts_at`, `proposed_ends_at`), `hold_id` (`appointment_holds.kind = 'RESCHEDULE'`), and `expires_at`.

While a reschedule request is pending, the appointment moves to `RESCHEDULE_REQUESTED`, **keeping its existing `approval_expires_at` intact** (paused) so the system knows whether an underlying pending approval lapsed in the meantime:

- **Reschedule rejected (`POST /appointments/:id/reject` on `RESCHEDULE_REQUESTED`):**
  1. Marks the pending `appointment_reschedule_requests` row `REJECTED` with `decided_by`, `decided_at`, and `decision_note`.
  2. Releases its `RESCHEDULE` hold.
  3. If `previous_status` was `CONFIRMED`, restores `CONFIRMED`.
  4. If `previous_status` was `PENDING_APPROVAL` and `approval_expires_at <= now`, transitions the appointment inline to `EXPIRED` (`SYSTEM` actor) instead of restoring a lapsed approval.
  5. Otherwise restores `PENDING_APPROVAL`.
- **Reschedule expired (inline in `approve-reschedule` or via `appointment-worker`):**
  1. Marks the pending `appointment_reschedule_requests` row `CANCELLED` with `decision_note = 'Reschedule request expired before approval.'` and `decided_by = null`.
  2. Releases its `RESCHEDULE` hold.
  3. If `previous_status` was `CONFIRMED`, restores `CONFIRMED` — a confirmed appointment never becomes `EXPIRED` just because a reschedule request timed out.
  4. If `previous_status` was `PENDING_APPROVAL` and `approval_expires_at <= now`, transitions the appointment to `EXPIRED`.
  5. Otherwise restores `PENDING_APPROVAL`.
- **Reschedule approved (`POST /appointments/:id/approve-reschedule`):**
  1. Releases the `RESCHEDULE` hold and re-checks the proposed slot with `assertFree`.
  2. Marks the request `APPROVED`, swaps `branch_id`/`starts_at`/`ends_at`, increments `reschedule_count`, clears `approval_expires_at`, and sets status to `CONFIRMED`.
- **Direct reschedule (`reschedule-request` applying directly):**
  1. Validates target slot with `assertFree`, deletes any open holds for the appointment, records an immediately `APPROVED` `appointment_reschedule_requests` row, updates the slot, and increments `reschedule_count`.
  2. If the appointment was `PENDING_APPROVAL`, `!dto.asPatient`, and the caller satisfies `canApprove`, it transitions directly to `CONFIRMED` and clears `approval_expires_at`.

A partial unique index (`appointment_reschedule_requests_one_pending`) guarantees at most one `PENDING` reschedule request per appointment at any time.

## Cancellation records and no hard deletes

`POST /appointments/:id/cancel` requires a non-empty `reason` (max 500 chars) and works from `PENDING_APPROVAL`, `CONFIRMED`, or `RESCHEDULE_REQUESTED`.

- When `asPatient: true`, enforces `scheduling_settings.patientCancelCutoffMinutes`: returns `409 CANCEL_CUTOFF_PASSED` if `startsAt - now < patientCancelCutoffMinutes`.
- Deletes any holds tied to the appointment and marks any open `PENDING` reschedule request `CANCELLED`.
- Updates the appointment to `CANCELLED` (setting `cancelled_by`, `cancelled_at`, `cancellation_reason`, clearing `approval_expires_at`).
- Inserts one append-only row into `appointment_cancellations` (`UNIQUE (tenant_id, appointment_id)`) recording `cancelled_by_role`, `cancelled_by`, and `reason`.
- Appointment rows are never hard-deleted.

## Status logs

Every creation and transition appends an immutable row to `appointment_status_logs` (`clinic_app` has `SELECT, INSERT` only):

- `from_status` (`null` on creation), `to_status`
- `actor_type` (`USER` or `SYSTEM`), `actor_id`, `actor_name`
- `reason` and structured `metadata` (for example `action`, `rescheduleRequestId`, `previousBranchId`, `previousStartsAt`, `newStartsAt`, `cancelledByRole`, `trigger`)

`GET /api/v1/appointments/:id/history` returns `statusLogs`, `rescheduleRequests`, and `cancellation` in chronological order.

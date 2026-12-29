# Approval workflow

How appointment permissions, individual receptionist flags, dual-role accounts, expiry countdowns, rescheduling policies, and branch checks work.

## Permissions and `approvesAppointments`

Permissions in `backend/src/common/permissions.ts`:

| Permission | `CLINIC_ADMIN` | `DOCTOR` | `RECEPTIONIST` |
|---|---|---|---|
| `appointment:read` | Yes | Yes | Yes |
| `appointment:read-all` | Yes | No | Yes |
| `appointment:create` | Yes | No | Yes |
| `appointment:approve` | Yes | Yes (own only) | Only if `memberships.approves_appointments = true` |
| `appointment:manage` | Yes | No (complete/no-show own via `appointment:approve`) | Yes |
| `patient:merge` | Yes | No | No |

`approvesAppointments` is an individual flag on `memberships` (set via `POST /clinic/staff` or `PATCH /clinic/staff/:id`), granting `appointment:approve` only when the member has the `RECEPTIONIST` role. Super Admins have no clinic access.

## Dual-role `['DOCTOR', 'RECEPTIONIST']` invariant

`permissionsFor(['DOCTOR', 'RECEPTIONIST'], false, false)` produces the union of role permissions, which includes `appointment:approve` (from `DOCTOR`) and `appointment:read-all` (from `RECEPTIONIST`). A naive permission check would let that person approve **another doctor's** appointments.

To prevent this, `backend/src/modules/appointments/appointment-visibility.ts` loads the caller's membership once per transaction (`actorAccessOf`) and enforces three predicates:

- **`appointmentScopeWhere(access)`** (visibility):
  - `CLINIC_ADMIN`: all clinic appointments.
  - `RECEPTIONIST` without assigned branches: all clinic appointments.
  - `RECEPTIONIST` with assigned branches: assigned branches, plus own appointments if also `DOCTOR`.
  - `DOCTOR`: own appointments only (`doctorProfile.membershipId = access.membershipId`).
- **`canApprove(access, doctorMembershipId)`** (approve, reject, suggest-alternative, approve-reschedule):
  - `CLINIC_ADMIN`, OR
  - `RECEPTIONIST` with `approvesAppointments = true`, OR
  - `DOCTOR` where `doctorMembershipId === access.membershipId`.
- **`canManage(access, doctorMembershipId)`** (complete, no-show):
  - `CLINIC_ADMIN`, `RECEPTIONIST`, or `DOCTOR` where `doctorMembershipId === access.membershipId`.

Every list item, detail response, and queue item includes `canApprove` computed by the server so the UI hides controls accurately, while the server enforces `403 APPROVAL_FORBIDDEN` or `403 MANAGE_FORBIDDEN`.

## `approvablePendingApproval` summary count

`GET /api/v1/appointments/summary` returns both:

- `pendingApproval`: total `PENDING_APPROVAL` appointments visible to the caller.
- `approvablePendingApproval`: how many of those the caller is actually allowed to decide:
  - `CLINIC_ADMIN` or `RECEPTIONIST` with `approvesAppointments`: equals `pendingApproval`.
  - `DOCTOR` (including dual-role `['DOCTOR', 'RECEPTIONIST']` without `approvesAppointments`): counts only `PENDING_APPROVAL` appointments belonging to that doctor.
  - `RECEPTIONIST` without `approvesAppointments`: `0`.

The appointments page uses `approvablePendingApproval` (not `pendingApproval`) to display the Approvals badge.

## Expiry countdown and inline/worker expiry

When approval is required (`requireApprovalForStaff` for staff bookings, `requireApprovalForExternal` for trusted external bookings), `approval_expires_at` is set to `now + approval_expiry_minutes` (default `15`, configurable 5–1440 in `/scheduling-settings`). Pending reschedule requests use the same `approval_expiry_minutes` window for `expires_at`.

- **UI countdown (`frontend/src/lib/appointments.ts`):** `formatExpiryCountdown` renders remaining time and flags `urgent: true` when `<= 5 minutes` remain (`URGENT_WINDOW_MS`) or when expired.
- **Inline expiry:** `approve` and `reschedule-request` check `approval_expires_at <= now` under lock; if lapsed, they commit the transition to `EXPIRED` (`SYSTEM` actor) and return `409 APPOINTMENT_EXPIRED`. `approve-reschedule` checks `req.expiresAt <= now`; if lapsed, it cancels the request, releases the hold, restores `previous_status` (or transitions to `EXPIRED` if `previous_status` was `PENDING_APPROVAL` and `approval_expires_at <= now`), commits, and returns `409 RESCHEDULE_EXPIRED`.
- **Worker expiry:** `appointment-worker` sweeps overdue approvals and reschedule requests every 30 seconds by default (`APPOINTMENT_WORKER_INTERVAL_SECONDS`), using `FOR UPDATE SKIP LOCKED` so concurrent workers and active API requests do not block or double-expire rows.

## Reschedule policy (`NONE` / `APPROVAL` / `DIRECT`)

Configured in `scheduling_settings.reschedulePolicy` (default `APPROVAL`), alongside `maxReschedulesPerAppointment` (default `3`, 0–20):

| Caller | `direct` field | Policy `NONE` | Policy `APPROVAL` | Policy `DIRECT` |
|---|---|---|---|---|
| Privileged (`CLINIC_ADMIN` or `RECEPTIONIST` with `approvesAppointments`), `!asPatient` | `true` | Direct swap | Direct swap | Direct swap |
| Privileged, `!asPatient` | `false` | Creates pending request | Creates pending request | Creates pending request |
| Privileged, `!asPatient` | omitted | Creates pending request | Creates pending request | Direct swap |
| Non-privileged or `asPatient: true` | any | `403 RESCHEDULE_DISABLED` | Creates pending request | Direct swap |

All reschedules enforce `rescheduleCount < maxReschedulesPerAppointment` (`409 MAX_RESCHEDULES_REACHED`).

## `suggest-alternative`

`POST /api/v1/appointments/:id/suggest-alternative` lets an approver (`canApprove`) propose a different slot/branch for a `PENDING_APPROVAL` or `CONFIRMED` appointment. It always creates a `PENDING` `appointment_reschedule_requests` row with a `RESCHEDULE` hold (`action: 'alternative_suggested'` in `appointment_status_logs.metadata`) and moves the appointment to `RESCHEDULE_REQUESTED`, preserving `previous_status` and `approval_expires_at`.

## Target-branch check

Branch-scoped receptionists cannot create, hold, reschedule, suggest an alternative, or approve a reschedule targeting a branch outside their assigned `membership_branches`. `assertBranchAllowed(access, branchId)` returns `404 NOT_FOUND` for disallowed branches on:

- `POST /appointments` (`dto.branchId`)
- `POST /appointments/holds` (`dto.branchId`)
- `DELETE /appointments/holds/:id` (`hold.branchId`)
- `POST /appointments/:id/reschedule-request` (`dto.branchId`)
- `POST /appointments/:id/suggest-alternative` (`dto.branchId`)
- `POST /appointments/:id/approve-reschedule` (`req.proposedBranchId`)

Target branches must also exist and be active (`409 BRANCH_INACTIVE`).

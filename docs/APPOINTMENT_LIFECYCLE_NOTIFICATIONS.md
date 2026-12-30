# Appointment Lifecycle & Notification Automation

## Overview

DocDin triggers patient and staff notifications through the existing transactional outbox (`notification_jobs`, `channel = 'NOTIFY_EVENT'`) and delivery ledger (`notification_deliveries`), processed asynchronously by `AutomationService` / BullMQ `notifications-dispatch` workers.

Appointments are never rolled back if WhatsApp, Email, or SMS delivery temporarily fails.

## Event Mapping

| Meaningful Event | Canonical `event_type` | Default Patient Channels | Reminders Action |
|---|---|---|---|
| Appointment request submitted (`PENDING_APPROVAL`) | `appointment.requested` | WhatsApp (deduped when sent in-band by bot), Email, SMS | None (only `CONFIRMED` gets reminders) |
| Appointment created as `CONFIRMED` / Approved | `appointment.confirmed` | WhatsApp, Email, SMS (+ Doctor In-App) | Schedules H24 and primary reminder (default 2h / 120 min) |
| Appointment rejected | `appointment.rejected` | WhatsApp, Email, SMS (+ Doctor In-App) | Cancels all `SCHEDULED` reminders |
| Appointment rescheduled (multiple fields changed) | `appointment.rescheduled` | WhatsApp, Email, SMS (+ Doctor In-App) | Cancels old, schedules new |
| Only date changed (same local time) | `appointment.date_changed` | WhatsApp, Email, SMS (+ Doctor In-App) | Cancels old, schedules new |
| Only time changed (same local date) | `appointment.time_changed` | WhatsApp, Email, SMS (+ Doctor In-App) | Cancels old, schedules new |
| Only doctor reassigned | `appointment.doctor_changed` | WhatsApp, Email, SMS (+ Doctor In-App) | Preserves reminder schedule for same time |
| Only branch changed | `appointment.branch_changed` | WhatsApp, Email, SMS (+ Doctor In-App) | Preserves reminder schedule for same time |
| General status change | `appointment.status_changed` | WhatsApp, Email | — |
| Cancelled (patient / receptionist / admin / doctor) | `appointment.cancelled` | WhatsApp, Email, SMS (+ Doctor In-App) | Cancels all `SCHEDULED` reminders |
| Approval window expired | `appointment.expired` | Staff In-App | Cancels all `SCHEDULED` reminders |
| Appointment completed | `appointment.completed` | Optional rule (Email feedback disabled by default; EN/HI WhatsApp templates seeded) | Directly cancels any remaining `SCHEDULED` reminders inside tx |
| Appointment marked no-show | `appointment.no_show` | Staff In-App (EN/HI WhatsApp templates seeded) | Directly cancels any remaining `SCHEDULED` reminders inside tx |
| Reminder due (default 2h / 24h) | `appointment.reminder_2h`, `appointment.reminder_24h` | WhatsApp, Email, SMS | Revalidates `CONFIRMED` status & `startsAt` snapshot before send |

## Doctor Reassignment & Reschedule Classification

- `RescheduleRequestDto` and `SuggestAlternativeDto` accept optional `doctorId`.
- Reassigning a doctor requires `CLINIC_ADMIN` or `RECEPTIONIST` with `approvesAppointments` (doctors receive `403 DOCTOR_CHANGE_FORBIDDEN`).
- Both previous and target doctor profiles are locked in deterministic sorted UUID order (`lockAndRead`) to prevent deadlocks under concurrent moves.
- `classifyRescheduleEvent()` selects the single most specific event type so one update emits one clear notification instead of multiple messages.

## Bilingual Templates & Privacy-Safe Variables

Allow-listed non-clinical template variables (`notification-events.ts`, `template-renderer.ts`, supporting both `snake_case` and `camelCase`):

- Existing: `patient_name`, `doctor_name`, `clinic_name`, `branch_name`, `appointment_number`, `appointment_date`, `appointment_time`, `clinic_address`
- Added: `old_date`, `old_time`, `new_date`, `new_time`, `old_doctor_name`, `new_doctor_name`, `old_branch_name`, `new_branch_name`, `reason`, `status`, `cancelled_by`, `reception_phone`

Free-text `reason` values are **never** placed in `notification_jobs.payload` (preserving DocDin's outbox privacy invariant). Instead, `AutomationService.deliverById()` reads `reason` directly from `appointment_status_logs` via `metadata.statusLogId` inside the tenant RLS transaction.

## Reliable Delivery & Status Mapping

`NotificationDelivery.status` preserves DocDin's monotonic delivery ledger:

- `QUEUED` (pending dispatch)
- `locked_at IS NOT NULL` / `NotificationJob.PROCESSING` (in-flight processing)
- `ACCEPTED` (provider HTTP accepted the send; **not** yet delivered)
- `SENT` (provider reported sent)
- `DELIVERED` / `READ` (confirmed by signed webhook ACK)
- `FAILED` (retried with exponential backoff up to `maxAttempts`, plus authorized manual retry via `POST /api/v1/notification-deliveries/:id/retry`)
- `SKIPPED` / `SUPPRESSED` / `CANCELLED` (consent missing, opt-out `STOP`, disabled channel, or appointment no longer eligible)

In-band self-service acknowledgements delivered by `OpenWaWebhookService` write a `notification_deliveries` row with `idempotencyKey = wa-direct:<appointmentId>:<eventType>:<statusLogId>` and status `ACCEPTED` (with `providerMessageId`). `AutomationService.processOutboxEvent()` checks that key and skips creating a duplicate `WHATSAPP` delivery when already accepted/sent/delivered/read. If OpenWA is unavailable during the webhook, no `wa-direct` row is marked accepted, so the outbox retries asynchronously with backoff.

## Reminder Automation

- Default primary reminder: **120 minutes (2 hours)** before `starts_at`, evaluated in the clinic's IANA timezone.
- Clinic-level configurable via `PATCH /api/v1/integrations/whatsapp/automation` (`reminderLeadMinutes`, `15..1440`) or via Automation Rules.
- Appointments booked less than `reminderLeadMinutes` before their start skip stale reminder creation (`scheduledFor <= now`).
- `enqueueDueReminders()` and `deliverById()` revalidate `status === 'CONFIRMED'` and `appointment_starts_at_snapshot` before sending.

## Database Migration

Additive migration `20270106000000_whatsapp_interactive_and_lifecycle_diff`:

- `scheduling_settings.require_cancel_reason BOOLEAN NOT NULL DEFAULT false`
- `appointment_reschedule_requests.previous_doctor_profile_id UUID` (composite FK to `doctor_profiles(tenant_id, id)`)
- `appointment_reschedule_requests.proposed_doctor_profile_id UUID` (composite FK to `doctor_profiles(tenant_id, id)`)

Zero destructive changes; all tables enforce `FORCE ROW LEVEL SECURITY`.

## Dashboard Integration

- **Appointment details (`/c/:clinicId/appointments/:appointmentId`):** displays `Created by`, `Last modified by` + timestamp, previous/proposed doctor diff on reschedules, cancellation/reschedule reason, and a **Notification history** panel (channel, event type, language, status, masked recipient, provider message ID, attempts, timestamps, failure reason, and authorized **Retry** button on `FAILED` deliveries).
- **Reschedule dialog (`SlotProposalDialog`):** authorized admins/approver receptionists can reassign the doctor alongside branch, date, and slot.
- **WhatsApp settings (`/c/:clinicId/integrations/whatsapp`):** replaces inaccurate poll copy with real provider capability description and adds `Reminder lead time (minutes)`.
- **Scheduling rules (`RulesDialog`):** adds `Require a cancellation reason on WhatsApp self-service`.
- **Notifications admin (`/c/:clinicId/settings/notifications`):** includes new event labels and template variable chips.
- **Retry authorization (`POST /api/v1/notification-deliveries/:id/retry`):** permitted for `clinic:update` or `appointment:manage` (non-`clinic:update` callers may only retry appointment deliveries and are restricted to their assigned branches).

## Token Queue Note

A full repository audit (`schema.prisma`, `backend/src`, `frontend/src`) confirmed DocDin currently has **no separate token queue table or module** — only `appointment_sequences` / immutable `appointmentNumber` generation (`CLINICCODE-YYYYMMDD-NNNNNN`). Existing appointment numbering is preserved unchanged; no synthetic or demo token queue was invented.

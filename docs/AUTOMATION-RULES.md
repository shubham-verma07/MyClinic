# Automation Rules Engine

The automation rule engine evaluates declarative JSON event-condition-action records stored in `notification_rules`. **No arbitrary user-supplied code or expression evaluation exists.**

## Supported Event Types (18)
- Appointments: `appointment.requested`, `appointment.pending_approval`, `appointment.confirmed`, `appointment.rejected`, `appointment.rescheduled`, `appointment.cancelled`, `appointment.expired`, `appointment.completed`, `appointment.no_show`
- Reminders: `appointment.reminder_24h`, `appointment.reminder_2h`, `appointment.reminder_custom`
- Scheduling: `doctor.schedule_changed`, `doctor.leave_approved`, `doctor.leave_rejected`
- Google Calendar: `calendar.sync_failed`, `calendar.conflict_detected`
- Security: `clinic.security_alert`

Legacy Phase 3 outbox event names (`appointment.created`, `appointment.approved`) map automatically to `appointment.requested` and `appointment.confirmed`.

## Conditions
Rules optionally narrow matching using allow-listed declarative arrays:
- `sources`: e.g. `["RECEPTIONIST", "WHATSAPP"]`
- `appointmentTypes`: clinic appointment type codes
- `branchIds`: clinic branch UUIDs

## Actions
Supported action types:
1. `notify_patient`: queues `notification_deliveries` for specified channels (`WHATSAPP`, `EMAIL`, `SMS`), honoring quiet hours in the clinic's IANA timezone.
2. `notify_doctor`: creates an in-app notification for the assigned doctor only.
3. `notify_receptionists`: creates in-app notifications for active receptionists (scoped by branch assignment).
4. `notify_admins`: creates in-app notifications (and optional email deliveries) for active clinic admins.
5. `schedule_reminders`: inserts `appointment_reminders` (`H24`, `H2`, `CUSTOM`) only when the appointment is `CONFIRMED` and `scheduledFor > now`.
6. `cancel_reminders`: marks all `SCHEDULED` reminders for the appointment as `CANCELLED` with a reason.

## Default Rules
Seeded idempotently per clinic on first read or event evaluation:
- `appt_confirmed` (enabled): patient confirmation + doctor alert + `H24` & `H2` reminders.
- `appt_pending_approval` (enabled): alerts doctor, receptionists, admins.
- `appt_rejected` (enabled): cancels reminders + notifies patient and doctor.
- `appt_rescheduled` (enabled): cancels previous reminders + notifies patient and doctor + schedules new `H24` & `H2` reminders.
- `appt_cancelled` (enabled): cancels reminders + notifies patient and doctor.
- `appt_expired` (enabled): cancels reminders + alerts doctor and receptionists.
- `appt_completed_feedback` (**disabled** by default): optional post-visit feedback email.
- `appt_no_show`, `doctor_schedule_changed`, `doctor_leave_approved`, `doctor_leave_rejected`, `calendar_conflict_detected`, `calendar_sync_failed`, `clinic_security_alert` (enabled).

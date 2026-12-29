# Reminder Engine

Reminders live in `appointment_reminders` with composite `(tenant_id, appointment_id)` foreign keys and strict deduplication (`UNIQUE (tenant_id, dedupe_key)`).

## Lifecycle
1. **Scheduling**: Triggered by `schedule_reminders` rules on `appointment.confirmed` and `appointment.rescheduled`.
   - `H24`: 24 hours (`1440` minutes) before `starts_at`.
   - `H2`: 2 hours (`120` minutes) before `starts_at`.
   - `CUSTOM`: configurable between `5` and `43200` minutes (30 days), enforced by database `CHECK` constraint.
   - Reminders whose `scheduled_for <= now` are skipped rather than burst-sent immediately.
   - `dedupe_key` includes `appointmentId`, `kind`, `startsAt.getTime()`, and `offsetMinutes` so rescheduling never collides and retries never duplicate.
2. **Cancellation**: On `appointment.cancelled`, `appointment.rejected`, `appointment.expired`, `appointment.no_show`, or `appointment.rescheduled`, existing `SCHEDULED` rows are marked `CANCELLED`.
3. **Timezones & Quiet Hours**:
   - All appointment instants and `scheduled_for` values are stored as UTC `TIMESTAMPTZ`.
   - Quiet hours deferral evaluates local `HH:mm` in the clinic's IANA timezone via `Intl.DateTimeFormat`, stepping forward safely across DST transitions.
4. **Live Pre-Send Revalidation**:
   - Immediately before queuing or dispatching any reminder delivery, `AutomationService` re-queries:
     1. Appointment status is still `CONFIRMED` (never sends for cancelled/rejected/expired/completed/no-show).
     2. `appointment.starts_at` matches `appointment_starts_at_snapshot`.
     3. `appointment.starts_at > now`.
     4. Patient still has active `APPOINTMENT_MESSAGES` consent (`isConsented`, honoring merged duplicates).
     5. Patient `notification_preferences` allow the channel.
     6. Address is not present in `notification_suppressions`.

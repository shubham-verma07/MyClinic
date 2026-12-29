# WhatsApp Appointment Booking Flow

The self-service booking workflow is completely **provider-agnostic**. Both OpenWA (`POST /api/v1/webhooks/openwa`) and future Meta Cloud API (`POST /api/v1/webhooks/whatsapp`) normalize inbound messages and call `WhatsappConversationService.handleInboundMessage`, which delegates to `WhatsappBookingService`.

## End-to-End Patient Journey

```text
Patient sends "Hi"
  -> Welcome menu (1. Book Appointment, 2. My Appointments, 3. Stop Messages)
Patient replies "1" (or "BOOK")
  -> Select branch (auto-skipped if clinic has 1 active branch)
Patient picks branch
  -> Select doctor (active doctors assigned to the branch)
Patient picks doctor
  -> Select date (next 14 days from AvailabilityService, up to 7 open days)
Patient picks date
  -> Select slot (up to 10 free slots respecting breaks, leave, holidays & Google busy periods)
Patient picks slot
  -> New patient: enter full name (existing patients skip directly to CONFIRM)
Patient enters name
  -> Summary with consent notice ("1. CONFIRM / 2. CANCEL")
Patient replies "CONFIRM" (or "1")
  -> Creates encrypted patient (if new) + patient_access_logs CREATE entry
  -> Clears WhatsApp suppression & records APPOINTMENT_MESSAGES GRANTED consent
  -> Calls AppointmentsService.createExternalBooking (source: 'WHATSAPP')
  -> Creates PENDING_APPROVAL (or CONFIRMED per clinic setting) appointment
  -> Enqueues INTERNAL + NOTIFY_EVENT outbox rows in notification_jobs
  -> Replies with appointment reference number & status
```

## Downstream Clinic & Notification Flow

1. **Doctor / Admin Alert:** `notification-worker` / `AutomationService` sweeps `notification_jobs` and creates an in-app notification for `appointment.pending_approval`.
2. **Approval:** Doctor or Clinic Admin approves under **Approvals** (`POST /api/v1/appointments/:id/approve`), transitioning the appointment to `CONFIRMED`.
3. **Patient Notification:** `appointment.confirmed` notification delivery is queued on `WHATSAPP`. Under `WHATSAPP_PROVIDER=openwa`, `WhatsappNotificationAdapter` renders the clinic's message template text and sends via OpenWA **without** Meta's template-approval gate — while still strictly enforcing recipient consent and `STOP` suppressions.
4. **Delivery Status:** OpenWA `message.ack` / `message.failed` webhooks advance `whatsapp_messages` and `notification_deliveries` monotonically (`QUEUED -> SENT -> DELIVERED -> READ` or `FAILED`).

## Preserved Platform Guarantees

- **Conversation TTL:** 15 minutes (`whatsapp_conversations`), auto-resetting expired flows cleanly.
- **Double-Booking Prevention:** Doctor row lock (`FOR UPDATE`), `AvailabilityService.assertFree`, Google Calendar `BLOCK` check, idempotency key `wa-book:<conversationId>:<startsAt>`, and PostgreSQL exclusion constraint `appointments_no_overlap`.
- **Commands Available Anytime:**
  - `STATUS` (or `2` when `IDLE`): shows up to 3 upcoming appointments (consent-checked).
  - `STOP` / `UNSUBSCRIBE` / `OPT OUT` / `DND`: withdraws `APPOINTMENT_MESSAGES` consent across all matching active patients, adds a `notification_suppressions` record, resets conversation to `IDLE`.
  - `START` / `OPT IN`: removes suppression and records `GRANTED` consent.
  - `0` / `CANCEL` / `RESET`: clears active booking session back to `IDLE`.

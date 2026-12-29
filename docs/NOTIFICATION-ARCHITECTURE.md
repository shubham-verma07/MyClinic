# Notification Architecture

```text
Appointment / Scheduling / Google Calendar Domain Events
                │ (same DB transaction)
                ▼
     notification_jobs (channel = 'NOTIFY_EVENT')
                │ (BullMQ wake-up + periodic sweep)
                ▼
       AutomationService (declarative JSON rules)
        ├──► notifications            (In-app center: staff & Super Admin)
        ├──► appointment_reminders    (H24, H2, CUSTOM; cancelled on cancel/reschedule)
        └──► notification_deliveries  (QUEUED -> ACCEPTED -> SENT -> DELIVERED -> READ / FAILED / SKIPPED / SUPPRESSED)
                  │
                  ▼ (live pre-send checks: status + consent + preferences + suppressions + template approval)
        ┌─────────┼──────────────┐
        ▼         ▼              ▼
    WhatsApp    Email           SMS
  (Phase 4)   (SMTP/SES)   (HTTP / DLT)
        │         │              │
        └─────────┴──────────────┘
                  │ (HMAC-SHA256 signed webhooks)
                  ▼
     notification_webhook_events (append-only dedupe)
     notification_suppressions   (bounces / STOP opt-outs)
```

## Durability Guarantees
- PostgreSQL is always the source of truth. BullMQ/Redis is an acceleration layer; if Redis is unavailable during an HTTP commit, the `notification-worker` periodic sweep picks up pending `NOTIFY_EVENT` rows, due `appointment_reminders`, and due `notification_deliveries`.
- Webhook handlers never mutate appointment state; they only update delivery status rows and record suppressions.
- Status progression distinguishes `QUEUED`, `ACCEPTED` (provider accepted request), `SENT`, `DELIVERED`, `READ`, `FAILED`, `SKIPPED`, `SUPPRESSED`, and `CANCELLED`.

## Multi-Channel Provider Adapters
- **WhatsApp**: Reuses `WhatsappService` (`backend/src/modules/whatsapp/`). No duplicate Meta HTTP client.
- **Email**: Reuses `MailTransport` / `SmtpTransport` (`backend/src/modules/mail/`). Supports per-clinic encrypted SMTP credentials and platform fallback.
- **SMS**: Implements `SmsProvider` interface with `HttpSmsProvider` and Indian E.164 normalization plus TRAI DLT metadata fields.
- **In-App**: Scoped strictly by `recipient_user_id` and `tenant_id` (`tenant_id IS NULL` exclusively for Super Admin platform alerts).

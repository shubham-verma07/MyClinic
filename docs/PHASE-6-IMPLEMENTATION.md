# Phase 6 — Implementation Overview

Branch: `feature/phase-6-notification-automation`

## Reused Existing Architecture (Zero Duplication)
- **Transactional Outbox (`notification_jobs`)**: Extended via `channel = 'NOTIFY_EVENT'` alongside legacy `INTERNAL` (Phase 3 appointment worker) and `WHATSAPP` (Phase 4 worker) rows in the same PostgreSQL transaction.
- **WhatsApp Business Cloud API (`backend/src/modules/whatsapp/`)**: Wrapped by `WhatsappNotificationAdapter` using the existing `WhatsappService`, Meta Graph client, `X-Hub-Signature-256` webhook verifier, and `APPOINTMENT_MESSAGES` consent checks.
- **Email (`backend/src/modules/mail/`)**: Extended `MailTransport` / `SmtpTransport` with optional `html` alternative and `sendWithResult` (returning `messageId`). Per-clinic encrypted SMTP credentials override platform `MAIL_PROVIDER` defaults cleanly.
- **Encryption & Key Rotation (`src/crypto/`)**: Added `notification_provider_accounts.credentials_encrypted` to `ENCRYPTED_COLUMNS` and `CryptoService.reencrypt()`.
- **Audit Logging (`src/modules/audit/`)**: Added `NotificationAction` and entity types for templates, rules, providers, deliveries, and preferences.

## Key Additions
### Database Migration
- `backend/prisma/migrations/20270101000000_notifications_automation/migration.sql`
  - Tables: `notifications`, `notification_preferences`, `notification_templates`, `notification_rules`, `notification_deliveries`, `appointment_reminders`, `notification_provider_accounts`, `notification_webhook_events`, `notification_suppressions`.
  - Composite `(tenant_id, id)` foreign keys, partial unique preference indexes, `ENABLE` + `FORCE ROW LEVEL SECURITY`, append-only grants on `notification_webhook_events`, `notifications_platform_self` policy for Super Admin alerts (`tenant_id IS NULL`), and `SECURITY DEFINER` `app.lookup_notification_provider`.
- Also fixed pre-existing drift in `20261231000000_whatsapp_cloud_api/migration.sql` (`whatsapp_messages.id` `DEFAULT uuidv7()` removed to match Prisma `@default(uuid(7))`).

### Backend (`backend/src/modules/notifications/`)
- `notification-events.ts`: 18 canonical event types, default rules, default templates, allow-listed 8 template variables.
- `notification-events.service.ts` / `.module.ts`: `@Global()` lightweight event emitter writing `NOTIFY_EVENT` outbox rows inside transactions and kicking BullMQ post-commit.
- `providers/template-renderer.ts`: Variable allow-list validation, XSS/script/CRLF rejection, HTML escaping, quiet-hours DST-safe deferral, error redaction.
- `providers/email.adapter.ts`: Per-clinic encrypted SMTP + platform fallback, suppression checks, `NO_RECIPIENT_EMAIL` skip.
- `providers/sms.adapter.ts`: Extensible `SmsProvider` interface + `HttpSmsProvider` (Indian E.164 normalization, DLT `entityId`/`templateId`/`senderId`, honest `SMS_NOT_CONFIGURED` failure when unset).
- `providers/whatsapp.adapter.ts`: Wraps `WhatsappService`, enforces `approvalStatus === 'APPROVED'`, records `ACCEPTED` until Meta webhooks confirm `DELIVERED`/`READ`.
- `automation.service.ts`: Declarative event-condition-action evaluator, reminder scheduler/canceller, live pre-send appointment + consent + preference + suppression revalidation, sweep tick.
- `notifications.worker.ts` & `backend/src/scripts/notification-worker.ts`: Long-running BullMQ worker (`notifications-dispatch` + `notifications-dlq`), exponential backoff, rate limiting, graceful shutdown.
- `notifications.controller.ts`, `notification-webhooks.controller.ts`, `notifications.service.ts`, `notifications.dto.ts`: Full REST/Swagger surface.

### Frontend
- `frontend/src/lib/notifications.ts` (+ unit tests)
- `frontend/src/components/shell.tsx`: Live unread notification counter on both clinic and platform bells + direct link to Notification Center.
- `frontend/src/pages/notifications.tsx`: Personal Notification Center (clinic staff & Super Admin) with unread/severity filters, mark read/all read, appointment links, and personal channel/quiet-hours preferences.
- `frontend/src/pages/clinic/notifications-admin.tsx`: Clinic Admin Hub (KPIs, Automation Rules, Templates with safe preview & approval controls, Delivery Logs with retry, Providers config with write-only secret inputs + WhatsApp link).

# WhatsApp Notifications Integration

Phase 6 **reuses** the existing Phase 4 Meta WhatsApp Business Cloud API integration (`backend/src/modules/whatsapp/`) directly without duplicating HTTP clients, token storage, or webhook routes.

## Safeguards
- **Template Approval Gate**: Default WhatsApp templates are created in `DRAFT` status. `WhatsappNotificationAdapter` skips sending (`TEMPLATE_NOT_APPROVED`) until an administrator links the Meta-approved template name and explicitly marks it `APPROVED`.
- **Consent & Opt-Out**: `WhatsappService.sendTemplate` checks `isConsented(tx, tenantId, patientId, 'APPOINTMENT_MESSAGES')`. Inbound `STOP` commands in `WhatsappWebhookService` both record a `WITHDRAWN` `consent_records` entry and insert a blind-indexed `notification_suppressions` row for `WHATSAPP`.
- **Honest Delivery Statuses**: When Meta Graph API returns HTTP 200 with a message ID, `notification_deliveries.status` is set to `ACCEPTED` — never `DELIVERED`. Only signed Meta status webhooks (`POST /api/v1/webhooks/whatsapp`) transition rows to `SENT`, `DELIVERED`, `READ`, or `FAILED`, deduplicated via `notification_webhook_events`.
- **Single Source of Credentials**: WhatsApp credentials are configured exclusively via `/api/v1/integrations/whatsapp` (`/c/:clinicId/integrations/whatsapp`).
- **Status Note**: Without live Meta WABA credentials in the environment, WhatsApp integration is verified via automated mocked tests and webhook HMAC signature tests. Do not claim live Meta delivery until production credentials and Meta-approved templates are connected.

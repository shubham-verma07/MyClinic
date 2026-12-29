# SMS Notification Integration

## Extensible Adapter Design
`backend/src/modules/notifications/providers/sms.adapter.ts` defines the `SmsProvider` interface and provides `HttpSmsProvider` for configurable JSON/HTTPS gateways (MSG91, Twilio-style relays, or custom Indian aggregators) without hardcoding a vendor.

## Configuration
- **Per-Clinic**: `PUT /api/v1/notification-providers/SMS` accepts HTTPS `apiUrl`, write-only `apiKey`, `senderAddress` (Sender ID / Header), optional `authHeader`, and `dltEntityId`. Credentials and webhook signing secrets are encrypted at rest via `TenantCipher`.
- **Platform Fallback**: Optional env vars `SMS_PROVIDER=http`, `SMS_API_URL` (locked to HTTPS in production), `SMS_API_KEY`, `SMS_SENDER_ID`, `SMS_DLT_ENTITY_ID`.
- When neither clinic nor platform SMS credentials are configured, outbound attempts fail honestly with `SMS_NOT_CONFIGURED` (never faked as delivered).

## Phone Normalization & Webhooks
- Indian 10-digit mobile numbers are normalized to E.164 (`+91XXXXXXXXXX`) via `normalizeWhatsappPhone`.
- Signed delivery/opt-out webhooks hit `POST /api/v1/webhooks/sms` (`X-Webhook-Signature: sha256=<hmac>`).
- `STOP` / `OPT_OUT` statuses add a blind-indexed `notification_suppressions` entry (`SMS`).

## India DLT / Regulatory Note
For commercial SMS delivery in India under TRAI TCCCPR regulations, clinics/operators must independently complete:
- Principal Entity (PE) registration on an approved DLT portal (e.g., Jio/Airtel/Vodafone Idea/BSNL/Tata).
- Header (Sender ID) approval and Telemarketer binding.
- Content Template registration and approval matching the exact template text sent (variables mapped to `{#var#}` format on DLT).

This codebase stores `dlt_entity_id`, `sender_address`, and keeps default SMS templates in `DRAFT` status until the clinic verifies approval. **No regulatory approval is claimed or bundled by this software.**

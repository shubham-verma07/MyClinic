# WhatsApp Provider Architecture

DocDin decouples appointment booking, consent management, notification outbox dispatch, and message logging from the underlying WhatsApp transport via a provider abstraction under `backend/src/modules/whatsapp/providers/`.

## Why Dual-Provider Architecture

- **Current active provider (`WHATSAPP_PROVIDER=openwa`):** Self-hosted [OpenWA](https://github.com/rmyndharis/OpenWA) (`ghcr.io/rmyndharis/openwa:0.42.1`, Baileys engine) runs inside Docker on an internal network so clinics can test and operate WhatsApp booking via QR pairing while Meta Business Verification is pending.
- **Future provider (`WHATSAPP_PROVIDER=meta`):** Official Meta WhatsApp Business Cloud API remains isolated in `providers/meta/meta-cloud-api.provider.ts` and on Git branch `feature/meta-cloud-api-provider`. It stays strictly inactive while `WHATSAPP_PROVIDER=openwa` and makes zero outbound Meta API calls.

Switching providers requires only environment configuration, provider credentials, and webhook wiring — no changes to `WhatsappBookingService`, `AppointmentsService`, `AvailabilityService`, or database tables.

## Module Layout

```text
backend/src/modules/whatsapp/
  providers/
    whatsapp-provider.interface.ts    # Shared provider contract & normalized event types
    openwa/
      openwa.client.ts                # OpenWA v0.42.1 REST client (X-API-Key auth)
      openwa.mapper.ts                # Chat ID, status, ACK, signature & payload mappers
      openwa.provider.ts              # Active WhatsappProvider implementation
      openwa.webhook.controller.ts    # POST /api/v1/webhooks/openwa
      openwa.webhook.service.ts       # HMAC verification, dedup, session/ack/inbound handling
    meta/
      meta-cloud-api.provider.ts      # Inactive extension point for future Meta migration
  services/
    whatsapp-conversation.service.ts  # Facade over WhatsappBookingService
    whatsapp-message.service.ts       # Monotonic status updates & outbound logging
    whatsapp-session.service.ts       # OpenWA session creation, QR, webhook & disconnect
  whatsapp-booking.service.ts         # Provider-neutral booking state machine
  whatsapp.service.ts                 # Orchestrates active provider + worker tick
  whatsapp.controller.ts              # Clinic integration routes + session/QR routes
  whatsapp.module.ts                  # Wires WHATSAPP_PROVIDER factory token
```

## Provider Interface (`WhatsappProvider`)

- `initialize(tenantId)` — ensures session exists, registers webhook, starts connection.
- `sendTextMessage(input)` — sends plain-text message to normalized E.164 recipient.
- `sendTemplateMessage(input)` — sends rendered text (OpenWA) or approved template (future Meta).
- `processIncomingMessage(payload)` — maps raw provider webhook into normalized events.
- `getSessionStatus(tenantId)` — returns session state, linked phone, gateway health, and optional QR code.
- `disconnectSession(tenantId, options)` — stops session or unlinks device (`logout: true`).
- `validateWebhook(input)` — verifies provider-specific HMAC signature over raw request bytes.

## Shared Guarantees Across Providers

1. **Tenant Isolation:** Inbound routing uses narrow `SECURITY DEFINER` lookups (`app.lookup_openwa_session` / `app.lookup_whatsapp_account`) with `PUBLIC` revoked; all data access runs under `DbService` RLS scopes.
2. **Encryption at Rest:** Per-clinic webhook secrets (`whatsapp_accounts.webhook_secret_encrypted`) and Meta credentials are envelope-encrypted with `TenantCipher` (AES-256-GCM + AAD).
3. **Privacy:** `patients` stores only `phone_encrypted` and `phone_index` (no `phone_last4` column). `whatsapp_messages` and `whatsapp_conversations` store masked `phone_last4` only.
4. **Consent & Opt-Out:** Every outbound send checks `APPOINTMENT_MESSAGES` consent and `notification_suppressions`; inbound `STOP` withdraws consent and suppresses synchronously.
5. **Booking Integrity:** `WhatsappBookingService` reuses `AvailabilityService` and `AppointmentsService.createExternalBooking` directly.

## Related Docs

- [OPENWA_SETUP.md](./OPENWA_SETUP.md)
- [OPENWA_CONFIGURATION.md](./OPENWA_CONFIGURATION.md)
- [WHATSAPP_BOOKING_FLOW.md](./WHATSAPP_BOOKING_FLOW.md)
- [META_MIGRATION_GUIDE.md](./META_MIGRATION_GUIDE.md)

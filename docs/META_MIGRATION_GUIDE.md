# Future Meta Cloud API Migration Guide

DocDin keeps the official Meta WhatsApp Business Cloud API isolated on Git branch `feature/meta-cloud-api-provider` and behind `providers/meta/meta-cloud-api.provider.ts`.

While `WHATSAPP_PROVIDER=openwa` is active, **zero Meta API calls are made**.

## When to Migrate

Migrate from OpenWA to Meta Cloud API after:
1. Completing business registration (e.g. GST / Incorporation certificate / legal docs).
2. Completing **Meta Business Verification** in Meta Business Suite.
3. Registering your production clinic phone number on Meta WhatsApp Manager.
4. Configuring a **permanent System User access token** (never a 24-hour temporary token).
5. Creating & getting Meta approval for utility message templates (`appointment.confirmed`, reminders, etc.).
6. Setting up a public HTTPS production domain with valid TLS (no ngrok).

## Migration Checklist (No Booking Engine Changes Required)

1. **Prepare Credentials in `.env` (or per-clinic via UI):**
   ```env
   WHATSAPP_PROVIDER=meta
   WHATSAPP_ACCESS_TOKEN=<permanent-system-user-token>
   WHATSAPP_PHONE_NUMBER_ID=<meta-phone-number-id>
   WHATSAPP_BUSINESS_ACCOUNT_ID=<meta-waba-id>
   WHATSAPP_API_VERSION=v25.0
   WHATSAPP_WEBHOOK_VERIFY_TOKEN=<strong-random-token>
   WHATSAPP_APP_SECRET=<meta-app-secret>
   WHATSAPP_WEBHOOK_BASE_URL=https://docdin.example.com
   WHATSAPP_WEBHOOK_PATH=/api/v1/webhooks/whatsapp
   ```
   *(OpenWA variables are no longer required once `WHATSAPP_PROVIDER=meta`.)*
2. **Verify Egress Allow-List:** Ensure `graph.facebook.com` remains in `egress/allowed-domains.txt`.
3. **Restart Backend & Workers:**
   ```bash
   docker compose up -d backend whatsapp-worker notification-worker nginx
   ```
   *(The `openwa-gateway` container can be stopped once existing OpenWA sessions are unlinked and migrated.)*
4. **Configure Meta App Dashboard:**
   - Callback URL: `https://docdin.example.com/api/v1/webhooks/whatsapp` (include `/api/v1`!).
   - Verify token: exact match to `WHATSAPP_WEBHOOK_VERIFY_TOKEN`.
   - Subscribe webhook field **`messages`**.
   - Subscribe the Meta App to the WABA (`POST /v25.0/<WABA_ID>/subscribed_apps`).
   - Publish the Meta App so live user messages are forwarded.
5. **Link Approved Templates:** Under **Settings → Notifications & automation → Templates**, enter each Meta-approved template name and mark status **`APPROVED`**.
6. **Complete Cutover Checks:**
   - Verify `GET /api/v1/webhooks/whatsapp` returns `403` on wrong token and `200` exact challenge on valid token.
   - Verify `POST /api/v1/webhooks/whatsapp` rejects invalid `X-Hub-Signature-256` with `401`.
   - Run one end-to-end synthetic booking (`Hi → Book → CONFIRM`) and confirm doctor approval sends the Meta-approved confirmation template.
   - Unlink and archive the old OpenWA session once cutover is verified.

## What Does NOT Change

- `WhatsappBookingService` and `whatsapp_conversations`
- `AppointmentsService.createExternalBooking` and approval workflow
- `AvailabilityService`, holidays, leave, and Google Calendar blocking
- `patients` encryption (`phone_encrypted` / `phone_index`)
- `consent_records`, `notification_suppressions`, and `notification_jobs` outbox
- `whatsapp_messages` historical logs

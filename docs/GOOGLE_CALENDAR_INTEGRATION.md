# Google Calendar Integration

DocDin provides per-doctor Google OAuth 2.0 (with PKCE) and two-way Google Calendar synchronization under `backend/src/modules/google-calendar/`, backed by PostgreSQL state tables and the BullMQ `calendar-worker`.

## Architecture Overview

- **OAuth 2.0 + PKCE (`google-oauth.service.ts`):** Binds OAuth state in Redis (`OAUTH_STATE_TTL_SECONDS = 600`) and a path-scoped cookie (`gc_oauth_bind`, `OAUTH_COOKIE_PATH = /api/v1/integrations/google/callback`). Tokens are envelope-encrypted per clinic using `TenantCipher` (`google_calendar_accounts.refresh_token_encrypted` and `access_token_encrypted`).
- **Centralized URL Derivation (`backend/src/config/urls.ts`):**
  - Callback URI: `GOOGLE_REDIRECT_URI` or `${APP_PUBLIC_URL}/api/v1/integrations/google/callback`
  - Push Webhook URL: `buildGoogleWebhookUrl(GOOGLE_WEBHOOK_BASE_URL)` → `${GOOGLE_WEBHOOK_BASE_URL}/api/v1/webhooks/google-calendar`
- **Outbound Egress:** Allowed domains in `egress/allowed-domains.txt` include `oauth2.googleapis.com` and `www.googleapis.com`.
- **BullMQ Worker (`google-calendar.worker.ts` / `calendar-worker`):** Processes outbound appointment sync (`EVENT_CREATE`, `EVENT_UPDATE`, `EVENT_CANCEL`), inbound incremental sync (`syncToken` with `410 Gone` full-sync recovery), watch channel renewal, token refresh, and conflict detection.

## API & Webhook Routes

All routes are mounted under `/api/v1`.

| Controller Base | Routes | Purpose |
|---|---|---|
| `/api/v1/doctors/:id/google` | `GET connect`, `GET status`, `DELETE /`, `GET calendars`, `PUT calendar`, `PATCH settings`, `POST sync`, `GET sync-status` | Per-doctor OAuth initiation, calendar selection, privacy/unavailable policy settings, manual sync, disconnect. |
| `/api/v1/integrations/google` | `GET callback`, `GET overview`, `GET sync-logs`, `GET jobs` | OAuth callback handling and Clinic Admin integration monitoring. |
| `/api/v1/webhooks/google-calendar` | `POST /` | Receives Google push notifications (treated strictly as untrusted signals that enqueue `EXTERNAL_SYNC`). |
| `/api/v1/calendar/conflicts` | `GET /`, `GET /:id`, `POST /:id/resolve`, `POST /:id/dismiss` | Lists and resolves external calendar overlap/sync conflicts. |

## Environment Variables

| Variable | Description |
|---|---|
| `GOOGLE_INTEGRATION_ENABLED` | Set to `true` to enable OAuth and sync. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth 2.0 client credentials. |
| `GOOGLE_REDIRECT_URI` | Exact authorized redirect URI (`https://.../api/v1/integrations/google/callback`; loopback `http://localhost` or `127.0.0.1` allowed by RFC 8252 exception). |
| `GOOGLE_WEBHOOK_BASE_URL` | Public HTTPS origin for push watch channels (optional on local dev; periodic reconciliation still runs). |
| `GOOGLE_SYNC_INTERVAL_SECONDS` | Reconciliation interval (default `300`). |
| `GOOGLE_STALE_SYNC_MINUTES` | Staleness threshold before `WARN` or `BLOCK` policy triggers (default `30`). |

In `production`, `validateEnv` blocks overrides of `GOOGLE_OAUTH_BASE_URL`, `GOOGLE_AUTH_URL`, and `GOOGLE_API_BASE_URL`, and enforces HTTPS on `GOOGLE_WEBHOOK_BASE_URL` and non-loopback `GOOGLE_REDIRECT_URI`.

## Privacy & Availability Safety

- Outbound events default to `REFERENCE_ONLY` (no patient name, phone, email, or clinical notes) and include `visibility: 'private'` plus `extendedProperties.private = { docdinAppointmentId, docdinManaged: 'true' }`.
- Inbound external events strip descriptions, attendees, and private titles; DocDin-managed events never produce busy periods.
- `unavailablePolicy: BLOCK` fails closed in both availability queries and `AppointmentsService` (`create` and `createExternalBooking`), returning `409 CALENDAR_UNAVAILABLE` when a doctor's sync is stale or broken.

## Deep-Dive Documentation

- [GOOGLE-OAUTH-ARCHITECTURE.md](./GOOGLE-OAUTH-ARCHITECTURE.md) — PKCE, state binding, account-switch guards, Google Cloud setup
- [GOOGLE-CALENDAR-SYNC.md](./GOOGLE-CALENDAR-SYNC.md) — sync directions, idempotency, RRULE expansion, watch channels, DLQ
- [CALENDAR-CONFLICTS.md](./CALENDAR-CONFLICTS.md) — conflict lifecycle and resolution rules
- [GOOGLE-API-SECURITY.md](./GOOGLE-API-SECURITY.md) — threat model and webhook checks

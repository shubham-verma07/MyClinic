# OpenWA Configuration Reference

All OpenWA settings are validated in [`backend/src/config/env.ts`](../backend/src/config/env.ts) only when `WHATSAPP_PROVIDER=openwa`. Meta variables are ignored and optional while OpenWA is active.

## Environment Variables

| Variable | Required (`openwa`) | Default | Description |
|---|---|---|---|
| `WHATSAPP_PROVIDER` | Yes (`openwa`) | `none` | Active provider: `openwa`, `meta`, or `none`. |
| `OPENWA_BASE_URL` | Yes | `http://openwa-gateway:2785` | Internal URL of the OpenWA gateway. Never exposed to the browser. |
| `OPENWA_API_KEY` | Yes | — | Shared API key (`API_MASTER_KEY` on `openwa-gateway`), sent via `X-API-Key` header. Min 16 chars in DocDin (`>= 32` recommended for OpenWA `NODE_ENV=production`). |
| `OPENWA_SESSION_ID` | No | auto per clinic | Optional default session name/ID override. |
| `OPENWA_WEBHOOK_BASE_URL` | No | `APP_PUBLIC_URL` (`http://backend:3000` in Compose) | Base origin OpenWA calls back for webhooks. Must be allowed by OpenWA `SSRF_ALLOWED_HOSTS`. |
| `OPENWA_WEBHOOK_PATH` | No | `/api/v1/webhooks/openwa` | Registered NestJS webhook path (raw body captured in `app.setup.ts`). |
| `OPENWA_WEBHOOK_SECRET` | Yes | — | HMAC-SHA256 secret (min 16 chars) verifying `X-OpenWA-Signature: sha256=<hex>`. |
| `OPENWA_DEFAULT_CLINIC_ID` | No | earliest `ACTIVE` clinic | Optional UUID for routing fallback platform webhooks without a matching `whatsapp_accounts` row. |
| `WHATSAPP_WORKER_INTERVAL_SECONDS` | No | `30` | Polling interval for `whatsapp-worker`. |
| `NOTIFICATION_WORKER_INTERVAL_SECONDS` | No | `30` | Polling interval for `notification-worker`. |

## OpenWA v0.42.1 REST Contract Used by DocDin

| Operation | Method & Path | Notes |
|---|---|---|
| Readiness | `GET /api/health/ready` | Returns `{ status: 'ok', details: ... }`. |
| List sessions | `GET /api/sessions` | Authenticated with `X-API-Key`. |
| Create session | `POST /api/sessions` | Body `{ name, config? }` (`name`: 3–50 alphanumeric/hyphen chars). |
| Get session | `GET /api/sessions/:sessionId` | Returns `status` (`created`, `initializing`, `qr_ready`, `authenticating`, `ready`, `disconnected`, `action_required`, `failed`). |
| Start session | `POST /api/sessions/:sessionId/start` | Initiates pairing / reconnect. |
| Fetch QR | `GET /api/sessions/:sessionId/qr` | Returns `{ qrCode: 'data:image/png;base64,...', status }`. |
| Stop / Logout | `POST /api/sessions/:sessionId/stop` / `logout` | Stop preserves pairing; logout unlinks device. |
| Send text | `POST /api/sessions/:sessionId/messages/send-text` | Body `{ chatId: '<digits>@c.us', text, linkPreview: false }`. Returns `{ messageId, timestamp }`. |
| Webhooks | `GET/POST/PUT/DELETE /api/sessions/:sessionId/webhooks` | Registers webhook URL, `events[]`, `secret` (min 16 chars), `retryCount`. |

## OpenWA Webhook Contract

- **Header:** `X-OpenWA-Signature: sha256=<64-char hex>` computed over exact UTF-8 raw body with HMAC-SHA256.
- **Additional system headers:** `X-OpenWA-Event`, `X-OpenWA-Idempotency-Key`, `X-OpenWA-Delivery-Id`, `X-OpenWA-Retry-Count`.
- **Envelope:** `{ event, timestamp, sessionId, idempotencyKey, deliveryId, data }`.
- **Subscribed events:** `message.received`, `message.ack`, `message.failed`, `session.status`, `session.qr`, `session.authenticated`, `session.disconnected`.
- **Chat ID filtering:** Individual chats (`@c.us`, `@s.whatsapp.net`) are normalized to E.164. `fromMe: true`, groups (`@g.us`), status broadcasts, newsletters, and unresolvable `@lid` senders are safely ignored.

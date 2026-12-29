# Environment Configuration Reference

DocDin derives all domain-specific URLs and webhook callback addresses from environment variables validated at startup in [`backend/src/config/env.ts`](../backend/src/config/env.ts) and [`backend/src/config/urls.ts`](../backend/src/config/urls.ts).

Switching between **localhost**, **ngrok**, and a **permanent production domain** requires **only `.env` updates and restarting containers** — no source code edits and no frontend rebuild (the React SPA calls relative `/api/v1` paths routed by Nginx).

## Core Application Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `NODE_ENV` | Yes | `development` | `development`, `test`, or `production`. Enables strict HTTPS checks in `production`. |
| `APP_NAME` | No | `DocDin` | Display name metadata. |
| `APP_ENVIRONMENT` | No | unset | Optional deployment tier label (`development`, `staging`, `production`, `test`). |
| `APP_PUBLIC_URL` | Yes | — | Public origin of DocDin (e.g. `http://localhost:8080`, `https://your-ngrok.ngrok-free.dev`, `https://docdin.example.com`). |
| `API_BASE_URL` | No | `${APP_PUBLIC_URL}/api/v1` | Optional explicit public API base URL. |
| `FRONTEND_URL` | No | `${APP_PUBLIC_URL}` | Optional explicit frontend origin. |
| `BACKEND_INTERNAL_URL` | No | `http://backend:3000` | Internal Docker service URL. |
| `HTTP_BIND` | No | `127.0.0.1:8080` | Host bind address/port for Nginx. |
| `COOKIE_SECURE` | No | `true` | Keep `true` in production / HTTPS / localhost Chrome. |

## WhatsApp Cloud API Variables

Per-clinic encrypted credentials configured in UI (`/c/:clinicId/integrations/whatsapp`) take precedence over `.env` fallback variables.

| Variable | Required | Default | Description |
|---|---|---|---|
| `WHATSAPP_PROVIDER` | No | `none` | `none` or `meta` (enables platform-wide `.env` fallback). |
| `WHATSAPP_ACCESS_TOKEN` | When `meta` | — | Meta permanent system user access token (secret — never commit). |
| `WHATSAPP_PHONE_NUMBER_ID` | When `meta` | — | Meta WhatsApp Phone Number ID. |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | When `meta` | — | Meta WhatsApp Business Account (WABA) ID. |
| `WHATSAPP_API_VERSION` | No | `v25.0` | Graph API version (e.g. `v25.0`). |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | When `meta` | — | Secret token matched with `hub.verify_token` on Meta GET verification. |
| `WHATSAPP_APP_SECRET` | When `meta` | — | Meta App Secret used for `X-Hub-Signature-256` HMAC-SHA256 validation. |
| `WHATSAPP_WEBHOOK_BASE_URL` | No | `${APP_PUBLIC_URL}` | Origin **only** (no path). HTTPS required in `production` (except loopback). |
| `WHATSAPP_WEBHOOK_PATH` | No | `/api/v1/webhooks/whatsapp` | Stable registered backend route path. |
| `WHATSAPP_DEFAULT_CLINIC_ID` | No | earliest `ACTIVE` clinic | Clinic UUID receiving platform `.env` webhooks when no `whatsapp_accounts` row matches `phoneNumberId`. |
| `WHATSAPP_WORKER_INTERVAL_SECONDS` | No | `30` | Polling interval for `whatsapp-worker`. |

Derived callback URL: `joinBaseAndPath(WHATSAPP_WEBHOOK_BASE_URL || APP_PUBLIC_URL, WHATSAPP_WEBHOOK_PATH)`.

## Google Calendar, Email & SMS

- **Google Calendar:** `GOOGLE_INTEGRATION_ENABLED`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (`${APP_PUBLIC_URL}/api/v1/integrations/google/callback`), `GOOGLE_WEBHOOK_BASE_URL` (HTTPS origin; appends `/api/v1/webhooks/google-calendar`).
- **Email:** `MAIL_PROVIDER` (`none` | `smtp`), `MAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USER`, `SMTP_PASSWORD`.
- **SMS:** `SMS_PROVIDER` (`none` | `http`), `SMS_API_URL` (HTTPS in prod), `SMS_API_KEY`, `SMS_SENDER_ID`, `SMS_DLT_ENTITY_ID`.

## Environment Migration Checklist (localhost → ngrok → production)

1. Update `APP_PUBLIC_URL`, `WHATSAPP_WEBHOOK_BASE_URL`, `GOOGLE_REDIRECT_URI`, and `GOOGLE_WEBHOOK_BASE_URL` in `.env` (no trailing path in `*_BASE_URL`).
2. Confirm `WHATSAPP_WEBHOOK_PATH=/api/v1/webhooks/whatsapp` remains unchanged.
3. Add any new custom SMTP/SMS provider hostnames to `egress/allowed-domains.txt` and rebuild `egress` if changed.
4. Recreate containers: `docker compose up -d backend whatsapp-worker notification-worker calendar-worker nginx`.
5. Update callback URLs in Meta App Dashboard and Google Cloud Console to match the new origin.
6. Verify GET challenge (`200` exact challenge on valid token, `403` on invalid token) and POST webhook delivery.

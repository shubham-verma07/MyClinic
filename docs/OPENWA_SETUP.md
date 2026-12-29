# OpenWA Setup Guide

DocDin runs the official self-hosted [OpenWA](https://github.com/rmyndharis/OpenWA) Docker image (`ghcr.io/rmyndharis/openwa:0.42.1`) as an independent gateway container — no OpenWA source code is copied into DocDin, and no OpenWA API/dashboard port is exposed publicly.

## Architecture & Security Defaults

- **Pinned Image:** `ghcr.io/rmyndharis/openwa:0.42.1`
- **Engine:** `ENGINE_TYPE=baileys` (single-process, no Chromium required, lightweight memory footprint).
- **Persistence:** Named volume `openwa-data:/app/data` stores SQLite state (`/app/data/openwa.sqlite`), session keys (`/app/data/sessions`), and media (`/app/data/media`).
- **Networks:**
  - `openwa` (internal Docker network): reachable only by `backend`, `whatsapp-worker`, `notification-worker`, and `openwa-gateway`.
  - `public`: attached to `openwa-gateway` solely so Baileys can connect outbound to WhatsApp WebSocket servers.
  - `openwa-gateway` has **no access** to `postgres`, `redis`, or internal `data`/`web` networks, and exposes **zero host ports**.
- **SSRF Protection:** `WEBHOOK_SSRF_PROTECT=true` with `SSRF_ALLOWED_HOSTS=backend,nginx` allows OpenWA to POST webhooks solely to DocDin's internal backend while blocking other internal hosts.
- **Hardening:** `read_only: true`, `cap_drop: [ALL]` (minimal `cap_add` for entrypoint chown + `gosu`), `no-new-privileges:true`, `tmpfs` at `/tmp`, `pids_limit: 512`, `mem_limit: 1g`, `stop_grace_period: 90s`.
- **Authentication:** `API_MASTER_KEY` is supplied from `.env` (`OPENWA_API_KEY`, minimum 32 chars in production mode) and sent by DocDin via the `X-API-Key` header.

## 1. Configure Environment Variables

Add to `.env` (generate strong random values — never commit secrets):

```bash
openssl rand -hex 24  # use for OPENWA_API_KEY
openssl rand -hex 24  # use for OPENWA_WEBHOOK_SECRET
```

```env
WHATSAPP_PROVIDER=openwa
OPENWA_BASE_URL=http://openwa-gateway:2785
OPENWA_API_KEY=<48-char-hex-secret>
OPENWA_SESSION_ID=
OPENWA_WEBHOOK_BASE_URL=http://backend:3000
OPENWA_WEBHOOK_PATH=/api/v1/webhooks/openwa
OPENWA_WEBHOOK_SECRET=<48-char-hex-secret>
WHATSAPP_WORKER_INTERVAL_SECONDS=30
```

## 2. Start Services & Apply Migration

```bash
docker compose config --quiet
docker compose up -d --build openwa-gateway migrate backend whatsapp-worker notification-worker nginx
docker compose ps
```

Verify OpenWA readiness internally:

```bash
docker compose exec backend wget -qO- http://openwa-gateway:2785/api/health/ready
```

Expected: `{"status":"ok","details":{"mainDatabase":{"status":"up"},"dataDatabase":{"status":"up"}}}`.

## 3. Pair a Dedicated WhatsApp Test Number via QR

1. Open DocDin → **Settings → WhatsApp integration** (`/c/<clinicId>/integrations/whatsapp`), or **Settings → Notifications & automation → Providers → Manage WhatsApp**.
2. Confirm **Active provider: OpenWA (Self-Hosted)** and **Gateway health: Healthy**.
3. Optionally enter a session name (3–50 alphanumeric/hyphen characters, e.g. `docdin-sunrise`).
4. Click **Start session / Get QR**. DocDin automatically:
   - Creates the OpenWA session (`POST /api/sessions`).
   - Registers the HMAC-signed webhook (`POST /api/sessions/{sessionId}/webhooks`) pointing to `http://backend:3000/api/v1/webhooks/openwa` for events `message.received`, `message.ack`, `message.failed`, `session.status`, `session.qr`, `session.authenticated`, and `session.disconnected`.
   - Starts the session (`POST /api/sessions/{sessionId}/start`).
   - Displays the live QR code (`GET /api/sessions/{sessionId}/qr`, polled automatically every 4 seconds).
5. On a **dedicated test WhatsApp phone**, open **WhatsApp → Linked devices → Link a device** and scan the QR code.
6. Status updates to **`CONNECTED`** once OpenWA emits `session.authenticated`.

## 4. Disconnecting or Resetting

- **Stop session:** Temporarily pauses the session without unlinking (`POST /api/sessions/{sessionId}/stop`).
- **Unlink device:** Logs out of WhatsApp and removes the webhook (`POST /api/sessions/{sessionId}/logout`). Existing DocDin message logs stay intact.
- **Session persistence:** `AUTO_START_SESSIONS=true` reconnects previously linked sessions automatically after container restarts (session keys live on the `openwa-data` volume).

## 5. Logs & Troubleshooting

```bash
docker compose logs --tail=100 openwa-gateway backend whatsapp-worker
```

- **Gateway Unreachable:** Check `docker compose ps openwa-gateway` and confirm `NO_PROXY=openwa-gateway,localhost,127.0.0.1` is set on backend services.
- **No Webhook Received:** Verify `SSRF_ALLOWED_HOSTS=backend,nginx` on `openwa-gateway` and `OPENWA_WEBHOOK_BASE_URL=http://backend:3000`.
- **401 INVALID_SIGNATURE:** Confirm the webhook registered in OpenWA uses the same secret stored encrypted in `whatsapp_accounts.webhook_secret_encrypted` (or `OPENWA_WEBHOOK_SECRET`). Restarting the session via **Start / resume session** refreshes the webhook secret.

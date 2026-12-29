# ngrok Local Webhook Setup

Use ngrok to expose local DocDin (`http://localhost:8080`) over HTTPS for Meta WhatsApp webhook testing.

## 1. Start DocDin and ngrok

```bash
docker compose up -d --build
ngrok http 8080
```

Copy the HTTPS forwarding URL printed by ngrok (example: `https://example-tunnel.ngrok-free.dev`).

## 2. Configure `.env`

Do **not** include the webhook path in `WHATSAPP_WEBHOOK_BASE_URL`:

```env
APP_PUBLIC_URL=https://example-tunnel.ngrok-free.dev
WHATSAPP_WEBHOOK_BASE_URL=https://example-tunnel.ngrok-free.dev
WHATSAPP_WEBHOOK_PATH=/api/v1/webhooks/whatsapp
WHATSAPP_PROVIDER=meta
```

Apply without rebuilding frontend assets:

```bash
docker compose up -d backend whatsapp-worker notification-worker nginx
```

## 3. Meta App Dashboard Setup

1. Open your **DocDin Meta App** → **WhatsApp → Configuration**.
2. Set **Callback URL** to:
   ```
   https://<your-ngrok-domain>/api/v1/webhooks/whatsapp
   ```
   *(Important: omitting `/api/v1` hits the frontend SPA and returns HTML instead of verifying.)*
3. Set **Verify token** to the exact value of `WHATSAPP_WEBHOOK_VERIFY_TOKEN` in your `.env` (or the per-clinic verify token generated in DocDin UI).
4. Click **Verify and Save**.
5. Under **Webhook fields**, subscribe to **`messages`**.
6. Send a test message (`Hi`) to your WhatsApp test number and verify it appears in `whatsapp_messages` and backend logs (`docker compose logs -f backend`).

## 4. Quick Local Verification

```bash
# Missing or wrong token MUST return HTTP 403 JSON (never HTML)
curl -i "https://<your-ngrok-domain>/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=test"

# Valid token returns HTTP 200 text/plain with exact challenge
# (replace with your local shell variable — never paste secrets into chat or git)
curl -i "https://<your-ngrok-domain>/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${WHATSAPP_WEBHOOK_VERIFY_TOKEN}&hub.challenge=hello-meta"
```

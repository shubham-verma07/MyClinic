# Switching from ngrok to a Permanent Production Domain

DocDin contains no hardcoded ngrok or production domains in application code or built frontend assets.

## Migration Steps

1. **Provision DNS & TLS** pointing your domain (e.g. `https://docdin.example.com`) to the server running Nginx (`docker-compose.yml` + `docker-compose.tls.yml`).
2. **Update `.env` (origin changes only):**
   ```env
   NODE_ENV=production
   APP_ENVIRONMENT=production
   APP_PUBLIC_URL=https://docdin.example.com
   WHATSAPP_WEBHOOK_BASE_URL=https://docdin.example.com
   WHATSAPP_WEBHOOK_PATH=/api/v1/webhooks/whatsapp
   GOOGLE_REDIRECT_URI=https://docdin.example.com/api/v1/integrations/google/callback
   GOOGLE_WEBHOOK_BASE_URL=https://docdin.example.com
   COOKIE_SECURE=true
   KMS_PROVIDER=aws
   ALLOW_LOCAL_KMS=false
   ```
3. **Verify outbound egress allow-list** in `egress/allowed-domains.txt` includes `graph.facebook.com`, `oauth2.googleapis.com`, `www.googleapis.com`, and any custom SMTP/SMS provider hostname.
4. **Restart services** (no frontend rebuild needed):
   ```bash
   docker compose config --quiet
   docker compose up -d backend whatsapp-worker notification-worker calendar-worker nginx
   docker compose ps
   ```
5. **Update Meta App Dashboard → WhatsApp → Configuration:**
   - Callback URL: `https://docdin.example.com/api/v1/webhooks/whatsapp`
   - Verify token: your production `WHATSAPP_WEBHOOK_VERIFY_TOKEN`
   - Click **Verify and Save** and confirm `messages` subscription is active.
6. **Update Google Cloud Console OAuth 2.0:**
   - Authorized redirect URI: `https://docdin.example.com/api/v1/integrations/google/callback`
7. **Smoke test:** Confirm `GET /api/v1/health/ready` returns `200`, invalid webhook token returns `403`, valid webhook token echoes `hub.challenge`, and end-to-end WhatsApp `Hi` → booking → doctor approval succeeds.

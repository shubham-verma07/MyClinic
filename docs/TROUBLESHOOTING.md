# Troubleshooting

## Meta Webhook: "The callback URL or verify token couldn't be validated"

1. **Missing `/api/v1` prefix (returns DocDin HTML `200 text/html`):**
   - Wrong: `https://<domain>/webhooks/whatsapp`
   - Right: `https://<domain>/api/v1/webhooks/whatsapp`
2. **Verify token mismatch (returns HTTP `403`):**
   - Ensure `WHATSAPP_WEBHOOK_VERIFY_TOKEN` in `.env` matches Meta Dashboard exactly, with no extra whitespace.
   - Restart `backend` after editing `.env`: `docker compose up -d backend`.
3. **Stale container environment:**
   - Confirm `docker compose exec backend printenv WHATSAPP_PROVIDER` outputs `meta` (never print tokens).
4. **Invalid POST signature (`401 INVALID_SIGNATURE`):**
   - Confirm `WHATSAPP_APP_SECRET` matches Meta App Dashboard → Settings → Basic → App Secret.
   - Ensure reverse proxies forward the unmodified raw request body.

## WhatsApp Messages Not Sending / No Replies

- Check `docker compose logs --tail=100 backend whatsapp-worker notification-worker`.
- Check Meta temporary access token expiry (HTTP `401` / error code `190`) — generate a **permanent System User token** in Meta Business Settings.
- For template confirmations after doctor approval, ensure WhatsApp templates in **Settings → Notifications → Templates** have their Meta template name linked and approval status set to `APPROVED`.
- Remember `graph.facebook.com` must stay allowed in `egress/allowed-domains.txt`.

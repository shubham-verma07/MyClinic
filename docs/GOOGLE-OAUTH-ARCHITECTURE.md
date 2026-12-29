# Google OAuth 2.0 Architecture & Cloud Console Setup

## Overview

Each doctor connects their **own independent Google account** per clinic profile (`google_calendar_accounts` has `UNIQUE (tenant_id, doctor_profile_id)`). A doctor who works at Clinic A and Clinic B has two separate `doctor_profiles` rows and may connect different Google accounts or calendars in each clinic.

Credentials are never shared across doctors or clinics, and Clinic Admins can never connect onto another doctor's profile, list a doctor's secondary calendars, or read OAuth tokens.

## Authorization Flow (Authorization Code + PKCE S256)

1. Doctor clicks **Connect Google Account** → SPA sends authenticated `GET /api/v1/doctors/:id/google/connect` with `Authorization: Bearer <jwt>` and `X-Clinic-Id`.
2. Backend verifies doctor ownership (`doctor.membershipId === ctx.membershipId`), generates:
   - `state` (32 random bytes, base64url)
   - `code_verifier` (32 random bytes, base64url) + `code_challenge = SHA-256(code_verifier)` (`S256`)
   - `bindNonce` (32 random bytes, base64url)
3. Backend stores `{ tenantId, userId, membershipId, doctorProfileId, codeVerifier, nonceHash }` in Redis under `google:oauth_state:<sha256(state)>` with a 600-second TTL, sets an `HttpOnly; SameSite=Lax; Secure; Path=/api/v1/integrations/google/callback` cookie (`gc_oauth_bind=<bindNonce>`), and returns `{ authorizationUrl, expiresAt }`.
4. Browser navigates to Google's authorization endpoint requesting:
   - `access_type=offline`
   - `prompt=consent`
   - `include_granted_scopes=false`
   - Scopes: `openid`, `email`, `https://www.googleapis.com/auth/calendar.calendarlist.readonly`, `https://www.googleapis.com/auth/calendar.events`
5. Google redirects back to `GET /api/v1/integrations/google/callback?state=...&code=...`.
6. Backend atomically consumes the state via Redis `GETDEL` (single-use), clears the `gc_oauth_bind` cookie, verifies `timingSafeEqual(sha256(cookie), stored.nonceHash)` to prevent Login CSRF / state fixation, exchanges the code with `code_verifier` and `GOOGLE_CLIENT_SECRET`, confirms `calendar.events` was granted (revoking tokens immediately if withheld), fetches `sub` + `email`, encrypts both `access_token` and `refresh_token` with the clinic's `TenantCipher`, populates `google_calendar_selections`, queues `FULL_RECONCILE` and `WATCH_RENEW`, and redirects strictly to `${APP_PUBLIC_URL}/c/${tenantId}/settings/calendar?google=connected` (never an attacker-controlled redirect URL).

## Token Encryption & Key Rotation

DocDin reuses its **existing** envelope encryption service (`CryptoService` + `TenantCipher` + `AwsKeyManager`/`LocalKeyManager`) — no second encryption mechanism was added.

- Encrypted columns in `ENCRYPTED_COLUMNS` (`backend/src/crypto/tenant-cipher.ts`):
  - `google_calendar_accounts.refresh_token_encrypted`
  - `google_calendar_accounts.access_token_encrypted`
- Additional metadata: `google_calendar_accounts.encryption_key_version` tracks the active clinic data key version and is updated automatically during `rotate-keys data`.
- AAD binds `format | version | tenantId | column | rowId` so ciphertext copied across rows or clinics fails GCM authentication.
- Refresh and access tokens are decrypted solely in memory when calling Google APIs and are never serialized to JSON, stored in frontend storage, or logged.

## Token Lifecycle

- **Auto-refresh**: `GoogleOAuthService.getValidAccessToken()` refreshes access tokens proactively when within 2 minutes of expiry (and the scheduler queues `TOKEN_REFRESH` jobs within 10 minutes of expiry). Rotated refresh tokens returned by Google are re-encrypted and persisted.
- **Expired authorization (`401` / missing refresh token)**: transitions status to `AUTH_EXPIRED`, clears dead access token, logs error, surfaces warning in availability and dashboard UI, and offers **Reconnect Google Account**.
- **Revoked permission (`invalid_grant` / `insufficientPermissions`)**: transitions status to `PERMISSION_REVOKED`, clears encrypted access & refresh tokens, sets `revoked_at`, pauses `auto_sync_enabled`, stops retrying unrecoverable jobs (BullMQ `UnrecoverableError`), and notifies via dashboard status.
- **Disconnect (`DELETE /api/v1/doctors/:id/google`)**: best-effort stops active watch channels, revokes the refresh (or access) token at `https://oauth2.googleapis.com/revoke`, clears encrypted tokens, marks `DISCONNECTED`, deactivates watch channels, wipes future `external_calendar_busy_periods` and marks synced external events deleted, clears `sync_token`, and preserves `calendar_events` and `calendar_sync_logs` audit history.

## Google Cloud Console Setup Guide

Never commit real OAuth credentials to git or documentation.

1. **Create or select a Google Cloud project** for DocDin (separate projects recommended for staging vs production).
2. **Enable Google Calendar API**: APIs & Services → Library → enable **Google Calendar API**.
3. **Configure OAuth consent screen**:
   - User Type: **External** (or Internal if Workspace-only).
   - App name: `DocDin` (with clinic support email and authorized domains).
   - Add only the 4 required scopes: `openid`, `email`, `.../auth/calendar.calendarlist.readonly`, `.../auth/calendar.events`.
   - Note: `calendar.events` is classified by Google as a **sensitive scope**. Production apps serving external users must complete Google OAuth verification before lifting the 100 test-user cap.
4. **Create OAuth 2.0 Client ID**:
   - Application type: **Web application**.
   - Authorized redirect URIs:
     - Local development: `http://localhost:8080/api/v1/integrations/google/callback`
     - Production: `https://<your-domain>/api/v1/integrations/google/callback`
5. **Configure environment variables** (in `.env` or secret manager, never committed):
   ```bash
   GOOGLE_INTEGRATION_ENABLED=true
   GOOGLE_CLIENT_ID=<your-oauth-client-id>
   GOOGLE_CLIENT_SECRET=<your-oauth-client-secret>
   GOOGLE_REDIRECT_URI=https://<your-domain>/api/v1/integrations/google/callback
   # Optional public HTTPS origin for push webhooks (requires valid TLS certificate):
   GOOGLE_WEBHOOK_BASE_URL=https://<your-domain>
   GOOGLE_SYNC_INTERVAL_SECONDS=300
   GOOGLE_STALE_SYNC_MINUTES=30
   ```
6. **Production guards**: `backend/src/config/env.ts` refuses startup in `NODE_ENV=production` if `GOOGLE_REDIRECT_URI` or `GOOGLE_WEBHOOK_BASE_URL` is not `https://`, or if `GOOGLE_OAUTH_BASE_URL` / `GOOGLE_AUTH_URL` / `GOOGLE_API_BASE_URL` are overridden away from Google's official endpoints.
7. **Egress allow-list**: `egress/allowed-domains.txt` already permits `oauth2.googleapis.com` and `www.googleapis.com` on port 443. No additional egress hosts are required.

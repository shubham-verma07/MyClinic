# Google API Security & Privacy Controls

## Threat Model & Mitigations

| Threat | Control Implemented |
|---|---|
| OAuth CSRF / Login CSRF / state fixation | 32-byte CSPRNG `state` stored hashed in Redis (`GETDEL` single-use, 600s TTL) + `HttpOnly; SameSite=Lax; Secure` browser-binding nonce cookie compared with `timingSafeEqual` |
| Authorization code interception | PKCE `S256` (`code_challenge` + `code_verifier`) on every authorization request |
| Open redirect on callback | Callback ignores query redirect targets and redirects strictly to `${APP_PUBLIC_URL}/c/${tenantId}/settings/calendar` |
| Over-broad Google account permissions | Minimal scopes only (`openid`, `email`, `calendar.calendarlist.readonly`, `calendar.events`); grants without `calendar.events` are revoked and rejected |
| Token theft from database backup | AES-256-GCM envelope encryption via existing `CryptoService` + `TenantCipher` with AAD binding `(tenantId, column, rowId)` and key rotation (`encryption_key_version`) |
| Token / secret leakage in logs or UI | `access_token`, `refresh_token`, and `GOOGLE_CLIENT_SECRET` are never returned by any endpoint; `sanitizeErrorMessage()` scrubs `Bearer` and query secrets before DB/log storage |
| Spoofed Google push webhooks | `SECURITY DEFINER` single-row lookup `app.lookup_google_watch_channel(channel_id)` + constant-time SHA-256 `X-Goog-Channel-Token` check + `resourceId` match + expiry/active check + 120 req/min/IP rate limit; webhook payload is never trusted for event data |
| Cross-tenant access | Two independent layers: `AccessGuard` + service ownership checks AND PostgreSQL `ENABLE` + `FORCE ROW LEVEL SECURITY` with composite `(tenant_id, id)` foreign keys across all 9 new tables |
| Clinic Admin reading private doctor calendars | `connect`, `disconnect`, `calendars`, `calendar`, and `settings` enforce `doctor.membershipId === ctx.membershipId` (`403` for admins acting on another doctor); non-private `title_summary` is returned solely to the owning doctor |
| Patient PII leakage to Google Calendar | Default `event_privacy_mode = 'REFERENCE_ONLY'` omits patient name, phone, email, and clinical notes; outbound events set `visibility: 'private'` |
| Tampering with sync audit logs | `calendar_sync_logs` is append-only (`SELECT, INSERT` only for `clinic_app`) |
| Unauthenticated test-endpoint overrides in prod | `validateEnv` refuses non-Google `GOOGLE_OAUTH_BASE_URL`, `GOOGLE_AUTH_URL`, `GOOGLE_API_BASE_URL` and non-HTTPS redirect/webhook URLs when `NODE_ENV=production` |
| SSRF / unexpected outbound hosts | Backend and `calendar-worker` route all outbound HTTPS through the `egress` allow-list proxy permitting only `oauth2.googleapis.com` and `www.googleapis.com` (plus pre-existing AWS/SES/Meta hosts) |

## Operational Security Checklist for Production

1. Use `KMS_PROVIDER=aws` with IAM least privilege (never `ALLOW_LOCAL_KMS=true` in production).
2. Complete Google OAuth sensitive-scope verification for `https://www.googleapis.com/auth/calendar.events`.
3. Configure `GOOGLE_WEBHOOK_BASE_URL` with a valid public HTTPS endpoint terminated by Caddy/TLS proxy.
4. Store `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in your production secret manager and rotate immediately on suspected compromise (re-issuing doctor consents if needed).
5. Monitor `google_calendar.job_dead` structured logs and Clinic Admin **Failed / dead jobs** metrics.
6. Run `docker compose run --rm rotate-keys data` periodically; `CryptoService.reencrypt()` rotates both `google_calendar_accounts.refresh_token_encrypted` and `access_token_encrypted` and updates `encryption_key_version`.

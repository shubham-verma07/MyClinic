# Security Architecture & Controls

This document summarizes the implemented security controls in DocDin across authentication, tenant isolation, cryptography, webhook verification, network boundaries, and logging.

## 1. Authentication & Authorization

- **Passwords:** Argon2id hashing (minimum 12 characters, max 128).
- **Access & Refresh Tokens:** Short-lived HS256 JWT access tokens (`ACCESS_TOKEN_TTL_SECONDS`, default `900s`) kept in frontend memory only. Rotating `HttpOnly; SameSite=Strict` refresh cookie (`clinic_refresh`) scoped to `/api/v1/auth` with replay revocation.
- **MFA:** TOTP (RFC 6238) with KEK-wrapped secrets and SHA-256 recovery codes; `SUPER_ADMIN_MFA=required` by default blocks platform routes without a verified second factor.
- **Deny-by-Default Guard:** Global `AccessGuard` requires every controller route to declare `@Public`, `@Authenticated`, `@SuperAdminOnly`, or `@RequirePermission(...)`. Roles are resolved server-side (cached in Redis per session, never trusted from JWT claims).
- **Rate Limiting:** Redis-backed `RateLimiter` protects auth, scheduling, WhatsApp verification (`60/min/IP`), WhatsApp webhook delivery (`300/min/IP`), and WhatsApp test sending (`10/min/clinic`), as well as email/SMS webhooks.

## 2. Multi-Tenant Isolation (Defense in Depth)

- Every tenant-owned PostgreSQL table enforces `ENABLE` + `FORCE ROW LEVEL SECURITY` with explicit scope checks (`app.scope() = 'tenant' AND tenant_id = app.tenant_id()`).
- Runtime containers connect exclusively as `clinic_app` (`NOSUPERUSER`, `NOBYPASSRLS`).
- Composite `(tenant_id, id)` foreign keys block cross-tenant references at the schema layer.
- `SECURITY DEFINER` lookup functions (such as `app.lookup_whatsapp_account` and `app.lookup_whatsapp_verify_token`) return only routing identifiers and have `PUBLIC` privileges revoked.
- Automated verification includes `backend/test/rls.spec.ts` (53 assertions) and `scripts/rls-mutation-check.sh`.

## 3. Encryption & Secret Management

- **Two-tier Envelope Encryption (`backend/src/crypto/`):** AWS KMS (or `LocalKeyManager` in dev only) wraps per-clinic `ENCRYPTION` (AES-256-GCM) and `LOOKUP` (HMAC-SHA-256) data keys stored in `tenant_data_keys`.
- **AAD Binding:** Every ciphertext authenticates `format + keyVersion + tenantId|column|rowId`, preventing ciphertext relocation across rows, columns, or clinics.
- **Encrypted Columns (`ENCRYPTED_COLUMNS`):**
  - `patients.phone_encrypted` (+ blind index `patients.phone_index`; no `phone_last4` column on `patients`)
  - `whatsapp_accounts.access_token_encrypted`
  - `whatsapp_accounts.app_secret_encrypted`
  - `google_calendar_accounts.refresh_token_encrypted`
  - `google_calendar_accounts.access_token_encrypted`
  - `notification_provider_accounts.credentials_encrypted`
  - `integration_secrets.value_encrypted`
- **Production Guardrails:** `validateEnv` refuses `KMS_PROVIDER=local` in `production` unless `ALLOW_LOCAL_KMS=true`, rejects default `JWT_ACCESS_SECRET`, forbids test endpoint overrides for Google/Meta APIs, enforces HTTPS for non-loopback OAuth/webhook/SMS endpoints, and never echoes secret values in error messages.
- **Key Rotation:** `docker compose run --rm rotate-keys data|master` supports zero-downtime rotation across all columns in `ENCRYPTED_COLUMNS`.

## 4. Webhook Verification & Input Validation

- Global `ValidationPipe` enforces `whitelist: true`, `forbidNonWhitelisted: true`, and `transform: true`.
- `backend/src/app.setup.ts` captures exact raw request bytes (`req.rawBody`, 100 KB limit) only on webhook routes (`/api/v1/webhooks/whatsapp` or configured `WHATSAPP_WEBHOOK_PATH`, `/api/v1/webhooks/email`, `/api/v1/webhooks/sms`).
- **Meta WhatsApp Webhooks:** `GET` validates `hub.mode === 'subscribe'` and verify token (SHA-256 + `timingSafeEqual` for env fallback); `POST` validates `X-Hub-Signature-256` HMAC-SHA-256 over `rawBody` **before** accessing tenant data. Events are deduplicated via `notification_webhook_events` and status updates are strictly monotonic.
- **Google Calendar Webhooks:** Push notifications act solely as untrusted signals; channel tokens are stored as SHA-256 hashes only.
- **Photo Uploads:** Magic-byte validation, 300 KB size limit, served with sandbox CSP headers.

## 5. Network Isolation, Headers & Logging

- Internal Docker networks separate `data` (PostgreSQL + passwordless Redis) and `web` from the `public` network.
- Outbound HTTPS traffic passes through Squid (`egress/allowed-domains.txt`), preventing arbitrary SSRF/exfiltration from backend workers.
- Nginx applies `Cache-Control: no-store` on `/api/`, strict CSP (`default-src 'self'`, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, overwrites `X-Forwarded-For` with `$remote_addr`, and logs `$uri` without query strings so patient identifiers never enter access logs.
- NestJS (`nestjs-pino` + `helmet`) logs only allow-listed request fields (`id`, `method`, `path` without query string, `statusCode`) — never authorization headers, cookies, tokens, or request bodies.
- Upstream integration errors are sanitized (for example, `sanitizeWhatsappError` redacts bearer tokens and phone numbers).

## 6. Operational Security Gaps Before Production Go-Live

See [PRODUCTION-READINESS.md](./PRODUCTION-READINESS.md) for current non-code prerequisites (real AWS KMS key, off-server encrypted backups, SMTP SPF/DKIM/DMARC, TLS domain, external alert webhook, DPDP legal review, external pentest, and rotation of any historically committed `.env_old` secrets).

## Related Documentation

- [ENCRYPTION-ARCHITECTURE.md](./ENCRYPTION-ARCHITECTURE.md)
- [PATIENT-PRIVACY.md](./PATIENT-PRIVACY.md)
- [GOOGLE-API-SECURITY.md](./GOOGLE-API-SECURITY.md)
- [NOTIFICATION-SECURITY.md](./NOTIFICATION-SECURITY.md)
- [PHASE-1-FINAL-SECURITY-REPORT.md](./PHASE-1-FINAL-SECURITY-REPORT.md)

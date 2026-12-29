# Notification Security & Privacy

## Authentication, Tenant Isolation & RBAC
- Every tenant table enforces PostgreSQL `ENABLE` + `FORCE ROW LEVEL SECURITY` with `tenant_isolation` policies and composite `(tenant_id, id)` foreign keys.
- `notifications` allows `tenant_id IS NULL` exclusively for Super Admin alerts, enforced by `notifications_platform_self` (`app.scope() = 'platform' AND tenant_id IS NULL AND recipient_user_id = app.user_id()`).
- Doctors only read/mark their own in-app notifications (`recipient_user_id = principal.userId`); they cannot view other doctors' patient notifications or access `/automation-rules`, `/notification-templates`, `/notification-deliveries`, or `/notification-providers` (`403`).
- Cross-tenant API access is blocked at both `AccessGuard` and PostgreSQL RLS layers.

## Secret & PII Protection
- Email SMTP passwords, SMS API keys, and webhook signing secrets are encrypted at rest with `TenantCipher` (`AES-256-GCM`) in `notification_provider_accounts.credentials_encrypted` (registered in `ENCRYPTED_COLUMNS` for key rotation).
- `GET /notification-providers` returns boolean flags (`hasCredentials`, `hasWebhookSecret`) only — never plaintext secrets.
- `notification_deliveries` stores masked recipients (`••••3210`, `a•••@example.com`) and sanitized error messages (tokens, emails, and phone numbers redacted).
- `notification_suppressions` stores blind HMAC-SHA256 indexes keyed by each clinic's data lookup key rather than raw email/phone numbers.
- No diagnosis, prescription, or clinical notes are included in default templates or automated event payloads.

## Template & Webhook Hardening
- Template validation allows only 8 explicit variables (`patient_name`, `doctor_name`, `clinic_name`, `branch_name`, `appointment_number`, `appointment_date`, `appointment_time`, `clinic_address`).
- Rejects `<script>`, `<iframe>`, `<object>`, `<embed>`, `<style>`, `javascript:`, `vbscript:`, `data:text/html`, inline `on*=` handlers, and CR/LF subject injection.
- Preview and HTML email rendering always HTML-escape interpolated values.
- Webhooks (`/api/v1/webhooks/email`, `/api/v1/webhooks/sms`, `/api/v1/webhooks/whatsapp`) capture raw bytes in `app.setup.ts`, verify HMAC-SHA256 using `timingSafeEqual`, deduplicate via append-only `notification_webhook_events`, and never mutate appointment state.

## Regulatory Compliance Disclaimer
This implementation includes technical controls aligned with privacy minimization and consent tracking (e.g., opt-out suppression, live consent checks). It does not constitute legal certification or regulatory approval under India's DPDP Act or TRAI DLT rules.

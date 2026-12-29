# Email Notification Integration

## Provider Configuration
- **Platform Default**: Uses existing `MAIL_PROVIDER=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`, and `SMTP_PROXY`.
- **Per-Clinic Override**: Clinic Admins can configure dedicated SMTP credentials via `PUT /api/v1/notification-providers/EMAIL`. Passwords and webhook signing secrets are encrypted at rest inside `notification_provider_accounts.credentials_encrypted` using `TenantCipher` (`AES-256-GCM`) with key rotation support.

## Message Formatting & Safety
- Sends both plain-text (`text`) and HTML (`html`) alternatives via `MailTransport.sendWithResult()`.
- Variables are strictly allow-listed (`patient_name`, `doctor_name`, `clinic_name`, `branch_name`, `appointment_number`, `appointment_date`, `appointment_time`, `clinic_address`).
- Template values are HTML-escaped when rendering HTML bodies, and subjects strip CR/LF characters to prevent header injection.
- Never fabricates patient email addresses; when `patient.email` is empty, delivery is recorded as `SKIPPED` (`NO_RECIPIENT_EMAIL`).

## Bounce & Suppression Handling
- Signed webhooks hit `POST /api/v1/webhooks/email` with `X-Clinic-Id` and `X-Webhook-Signature: sha256=<hmac>`.
- Verified against the clinic's decrypted `webhookSecret` using `timingSafeEqual` over raw request bytes.
- Duplicate webhook events are ignored via `notification_webhook_events` unique constraint.
- `BOUNCED` and `COMPLAINED` events insert a blind HMAC index into `notification_suppressions` (`EMAIL`) so future messages are marked `SUPPRESSED`.
- Webhooks never alter appointment state.

# MyClinic / DocDin Development Progress

Branch: `feature/phase-6-notification-automation`
Updated: `2026-12-29`

## Completed

- **Phase 1–3**: Auth, MFA, RBAC, RLS, envelope encryption, clinics/branches/staff, doctors, scheduling engine, availability, appointments, approvals, rescheduling, cancellations, patient merge, `appointment-worker`.
- **Phase 4 (present in workspace)**: WhatsApp Cloud API (`backend/src/modules/whatsapp/`, `20261231000000_whatsapp_cloud_api`), Billing plans (`backend/src/modules/billing/`, `20261231000100_billing_plans`), Privacy UI (`frontend/src/pages/clinic/privacy.tsx`).
- **Phase 5 (Google Calendar Integration)**: Implemented on `feature/phase-5-google-calendar`, audited in `docs/PHASE-5-VERIFICATION-REPORT.md`. Fixed 3 important audit findings:
  1. Account-switch stale data cleanup in `google-oauth.service.ts`.
  2. Strict `X-Goog-Resource-ID` header enforcement in `google-calendar-sync.service.ts`.
  3. Concurrent conflict `P2002` idempotency guard in `google-calendar-sync.service.ts`.
  - Live Google Cloud OAuth verification remains `BLOCKED` (awaiting real Google OAuth credentials and public HTTPS webhook domain).

## Completed — Phase 6 (Notification, Reminder & Automation Engine)

- [x] Sprint 1a: Phase 5 audit, defect fixes, `docs/PHASE-5-VERIFICATION-REPORT.md`.
- [x] Sprint 1b: Phase 6 schema + forced-RLS migration (`20270101000000_notifications_automation`), encryption column registration, drift fix in `20261231000000_whatsapp_cloud_api/migration.sql`.
- [x] Sprint 2: Transactional notification outbox reuse (`notification_jobs` `channel = 'NOTIFY_EVENT'`), BullMQ queues/worker (`notification-worker`), in-app notification center.
- [x] Sprint 3: Appointment confirmation/rejection/cancellation/rescheduling/completion notifications + doctor/admin/calendar/security alerts.
- [x] Sprint 4: Configurable reminder engine (24h, 2h, custom), cancellation/reschedule sync, DST/timezone safety, pre-send status revalidation.
- [x] Sprint 5: WhatsApp adapter (reusing Phase 4 `WhatsappService`), Email adapter (SMTP HTML + text), SMS adapter (configurable HTTP + Indian E.164/DLT fields).
- [x] Sprint 6: Template management (variable validation, XSS escaping, approval status), non-executable automation rule engine, preferences & suppressions.
- [x] Sprint 7: Notification bell + center UI, Clinic Admin Notifications Hub (KPIs, rules, templates, delivery logs, provider config).
- [x] Sprint 8: Email/SMS/WhatsApp delivery webhooks, security hardening, full backend/unit/integration/RLS/E2E verification, browser screenshots, documentation, and `docs/PHASE-6-FINAL-REPORT.md`.

## Pending Production Prerequisites (External Credentials)

- Google Cloud OAuth 2.0 credentials + public HTTPS webhook origin (live Phase 5 sync).
- Meta WhatsApp Business Cloud API credentials + Meta-approved templates (live WhatsApp delivery).
- Production SMTP / Amazon SES credentials (live email delivery).
- SMS gateway HTTPS credentials + India TRAI DLT registrations + `egress/allowed-domains.txt` entry (live SMS delivery).
- Legal review of DPDP Act consent notices and retention policies.

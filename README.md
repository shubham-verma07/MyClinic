# DocDin

Multi-tenant platform for clinics. Phase 1 covers sign-in, roles, clinics, branches, staff and
the audit log, plus patient records with consent. Phase 2 adds doctors, working hours, breaks,
leave, holidays, a calendar and the calculation of free times. Phase 3 adds appointment booking, approval workflows, rescheduling, cancellations, patient merge
and the `appointment-worker` background service. Phase 5 adds per-doctor Google OAuth 2.0 and
Google Calendar two-way synchronization, BullMQ workers (`calendar-worker`), external busy-period
availability blocking, conflict detection, and Clinic Admin integration monitoring. Phase 6 adds a
multi-channel Notification, Reminder & Automation Engine (`notification-worker`, in-app center,
template management, declarative automation rules, 24h/2h/custom reminders, SMTP email adapter,
extensible SMS adapter with India DLT metadata, WhatsApp adapter reusing Phase 4, and HMAC-signed
delivery webhooks). Phase 4 WhatsApp Cloud API (`whatsapp-worker`) and Billing plan foundations
also live in the workspace; live external provider credentials are required before production sending.

| Folder | Contents |
|---|---|
| `backend` | NestJS API, Prisma schema, migrations, seeds, tests |
| `frontend` | React, Tailwind CSS and shadcn/ui web app, unit and browser tests |
| `nginx` | Public reverse proxy |
| `egress`, `caddy`, `backup`, `monitoring` | Outbound allow-list, HTTPS, backups, alerts |
| `docs/PRODUCTION-READINESS.md` | What is ready, what is missing, go-live checklist |
| `docs/DEPLOYMENT.md` | Production setup, HTTPS, e-mail, upgrades, monitoring |
| `docs/BACKUP-RESTORE.md` | Backups and how to restore them |
| `docs/ENCRYPTION-ARCHITECTURE.md` | Keys, encrypted data, rotation |
| `docs/PATIENT-PRIVACY.md` | Consent, erasure, retention, open legal questions |
| `docs/PHASE-1-FINAL-SECURITY-REPORT.md` | Findings, RLS report, test results |
| `docs/PHASE-1-SIGN-OFF.md` | The earlier review, kept for reference |
| `docs/PHASE-2-IMPLEMENTATION.md` | What Phase 2 contains, status, decisions |
| `docs/DOCTOR-MANAGEMENT.md`, `docs/LEAVE-MANAGEMENT.md` | Rules for doctors and leave |
| `docs/SCHEDULING-ENGINE.md`, `docs/AVAILABILITY-LOGIC.md` | How hours and free times work |
| `docs/API-REFERENCE.md` | Doctor and scheduling routes, error codes |
| `docs/PHASE-2-TEST-REPORT.md` | Test, security and performance results |
| `docs/PHASE-3-IMPLEMENTATION.md` | What Phase 3 contains, schema, worker, screens |
| `docs/APPOINTMENT-BOOKING-ENGINE.md` | Availability, holds, idempotency, numbering, outbox |
| `docs/APPOINTMENT-LIFECYCLE.md` | Statuses, transitions, reschedule restore, cancellations |
| `docs/APPROVAL-WORKFLOW.md` | RBAC, dual-role rules, expiry, reschedule policy |
| `docs/DOUBLE-BOOKING-PREVENTION.md` | Locking, exclusion constraints, outbox lease fencing |
| `docs/APPOINTMENT-API.md` | Appointment and Phase 3 routes, masking, error codes |
| `docs/PHASE-3-TEST-REPORT.md` | Phase 3 test, concurrency, RLS, and E2E results |
| `docs/PHASE-5-IMPLEMENTATION.md` | Phase 5 scope, schema, API endpoints, and worker design |
| `docs/GOOGLE-OAUTH-ARCHITECTURE.md` | OAuth 2.0 + PKCE security, encryption, and Google Cloud setup |
| `docs/GOOGLE-CALENDAR-SYNC.md` | Two-way sync, `syncToken` recovery, webhooks, recurrence, availability |
| `docs/CALENDAR-CONFLICTS.md` | Conflict lifecycle, privacy guarantees, and resolution permissions |
| `docs/GOOGLE-API-SECURITY.md` | Threat model, webhook verification, and production checklist |
| `docs/PHASE-5-TEST-REPORT.md` | Phase 5 test, encryption, RLS, and E2E results |
| `docs/PHASE-5-FINAL-REPORT.md` | Phase 5 summary, screenshots, and remaining production prerequisites |
| `docs/PHASE-5-VERIFICATION-REPORT.md` | Phase 5 audit findings, fixes, and live-credential limits |
| `docs/PHASE-6-IMPLEMENTATION.md` | Phase 6 scope, reused boundaries, schema, and API overview |
| `docs/NOTIFICATION-ARCHITECTURE.md` | Outbox, BullMQ workers, provider adapters, and durability |
| `docs/AUTOMATION-RULES.md` | Declarative event-condition-action model and 18 events |
| `docs/REMINDER-ENGINE.md` | 24h/2h/custom scheduling, cancellation, DST/quiet-hours safety |
| `docs/WHATSAPP-NOTIFICATIONS.md` | Phase 4 reuse, template approval gate, `STOP` suppression |
| `docs/EMAIL-INTEGRATION.md` | SMTP/SES adapter, HTML escaping, bounce webhooks |
| `docs/SMS-INTEGRATION.md` | Extensible HTTP SMS adapter, E.164, India DLT notes |
| `docs/NOTIFICATION-SECURITY.md` | RLS, write-only secrets, XSS prevention, privacy notes |
| `docs/PHASE-6-TEST-REPORT.md` | Phase 6 static, migration, RLS, unit, integration, and E2E results |
| `docs/PHASE-6-FINAL-REPORT.md` | Phase 6 summary, provider status, and production prerequisites |
| `docs/PREVIOUS-PHASES-VERIFICATION-REPORT.md` | Pre-Phase 7 baseline audit of Phases 1–6 |
| `docs/PHASE-7-IMPLEMENTATION.md` | Phase 7 annual contracts, licensing, invoicing, and payment architecture |
| `docs/CONTRACT-MANAGEMENT.md` | Contract lifecycle, immutable numbering, documents, and endpoints |
| `docs/ANNUAL-SERVICE-PRICING.md` | Dynamic service packages, pricing tiers, and quotations |
| `docs/PAYMENT-MANAGEMENT.md` | Manual payments, proof submissions, verification, refunds, and balances |
| `docs/RAZORPAY-INTEGRATION.md` | One-time Razorpay Orders, signature verification, and raw-body webhooks |
| `docs/INVOICE-AND-GST.md` | Integer-paise GST calculation, immutable invoices/receipts, credit notes, PDFs |
| `docs/LICENSE-MANAGEMENT.md` | Clinic licenses, `BillingService.limitsFor`, manual suspension policy |
| `docs/CONTRACT-RENEWAL.md` | Expiry monitoring worker, deduplicated reminders, manual renewals |
| `docs/FINANCIAL-REPORTING.md` | Revenue vs invoiced vs collected vs outstanding metrics and CSV export |

## Run it

Needs Docker with Compose.

    cp .env.example .env        # then fill in the first three secrets and the Super Admin
    docker compose up -d --build --wait
    docker compose run --rm seed-admin

On a development machine without AWS, set `KMS_PROVIDER=local`, `ALLOW_LOCAL_KMS=true` and
`ENCRYPTION_LOCAL_KEYS=k1:<output of openssl rand -hex 32>`.

Open http://localhost:8080 and sign in as the Super Admin from `.env`. You need an authenticator app: platform pages
open after two-step sign-in is set up. For two sample clinics, set
`ALLOW_DEMO_SEED=true` and a `DEMO_PASSWORD`, then run `docker compose run --rm seed-demo`.
Sunrise Family Clinic comes with working hours, both clinics with public holidays. Clinics that already exist are skipped.
Sample accounts, all with that password:

| Account | Access |
|---|---|
| `asha@sunrise.example` | Clinic admin and doctor at Sunrise Family Clinic |
| `neha@sunrise.example` | Receptionist at Sunrise Family Clinic |
| `imran@lakeside.example` | Clinic admin at Lakeside Dental |
| `vikram@doctors.example` | Doctor at both |

### Background worker

`docker-compose.yml` starts `appointment-worker` using the restricted `clinic_app` role. Every
`APPOINTMENT_WORKER_INTERVAL_SECONDS` (default `30`), it runs `npm run -s appointments:worker` to expire overdue
approvals and reschedule requests, purge stale holds and idempotency records, and dispatch due `INTERNAL` outbox events.

It also starts `calendar-worker` (`npm run calendar:worker`), a long-running BullMQ worker connected to Redis
(`noeviction`) and the outbound `egress` allow-list proxy for Google Calendar two-way sync, watch channel renewal,
token refresh, and periodic reconciliation. Configure `GOOGLE_INTEGRATION_ENABLED=true` and OAuth credentials in `.env`
(see `docs/GOOGLE-OAUTH-ARCHITECTURE.md`).

It also starts `notification-worker` (`npm run notifications:worker`) for Phase 6 multi-channel event dispatch,
reminder scheduling, delivery retries, and dead-letter handling (`notifications-dispatch` / `notifications-dlq`).

### Development with hot reload

    docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build

Changes under `backend/src` and `frontend/src` reload on their own. PostgreSQL is on port 5433 and
Redis on 6380. Set `SWAGGER_ENABLED=true` for API documentation at http://localhost:8080/api/docs.

## Test it

Needs Node.js 24 or later. Run `npm ci` in both folders, and `npm run generate` in `backend`.

    ./scripts/test.sh           # everything without a browser, about 2 minutes
    ./scripts/e2e.sh            # browser tests, own stack on port 8090, Google Chrome
    ./scripts/infra-check.sh    # HTTPS, outbound rules, backup and restore, alerts; about 4 minutes

To run single suites, start `docker compose -f docker-compose.test.yml up -d --wait` and use `npm test` or
`npm run test:integration`. `scripts/rls-mutation-check.sh` switches RLS off in a throwaway database: its listed test
failures are expected. GitHub Actions runs all of this (`.github/workflows/ci.yml`).

`KEEP=1 ./scripts/e2e.sh` leaves the end-to-end stack running. Set `E2E_BROWSER_CHANNEL=chromium`
after `npx playwright install chromium` if Chrome is not installed.

## Tenant isolation

A clinic is the tenant, and every clinic-owned row has a `tenant_id`. Two layers check it, and each
one holds without the other:

1. **Application.** `X-Clinic-Id` only selects among the caller's own active memberships.
   `AccessGuard` checks it on every request, and services filter by the verified ID.
2. **Database.** The API connects as `clinic_app`, which cannot bypass Row-Level Security.
   `DbService` is the only way to the database and declares a scope for each transaction; with no
   scope, no rows are visible. Composite foreign keys stop references across clinics.

Super Admins (shown as “DocDin Admin” in the app) manage the clinic registry. They have no access inside a clinic unless it invites them.

When you add a clinic-owned table: include `tenant_id`, use composite `(tenant_id, id)` keys, and
enable, force and write a policy in the same migration. `test/rls.spec.ts` fails if a table has none.
When you add a route: give it `@Public`, `@Authenticated`, `@SuperAdminOnly` or `@RequirePermission`.
A route without one answers 403.

## API

All paths start with `/api/v1`.

| Path | Access | Methods |
|---|---|---|
| `/auth/login`, `/refresh`, `/logout`, `/password/reset` | Public | POST |
| `/auth/invitations/preview`, `/accept` | Public, with link token | POST |
| `/auth/me` | Signed in | GET, PATCH |
| `/auth/password/change` | Signed in | POST |
| `/auth/mfa/login`, `/auth/password/forgot`, `/auth/email/verify` | Public | POST |
| `/auth/mfa/setup`, `/confirm`, `/disable`, `/auth/email/verification` | Signed in | POST |
| `/auth/sessions`, `/auth/sessions/:id`, `/auth/sessions/revoke-others` | Signed in | GET / DELETE / POST |
| `/platform/dashboard`, `/platform/audit-logs` | Super Admin | GET |
| `/platform/clinics` | Super Admin | GET, POST |
| `/platform/clinics/:id` | Super Admin | GET, PATCH |
| `/platform/clinics/:id/suspend`, `/reactivate`, `/admins` | Super Admin | POST |
| `/platform/clinics/:id/admins/:membershipId/invitation`, `/password-reset` | Super Admin | POST |
| `/clinic/dashboard` | All clinic roles | GET |
| `/clinic/profile` | Read: all clinic roles. Write: Clinic Admin | GET, PATCH |
| `/clinic/branches`, `/clinic/branches/:id` | Read: all clinic roles. Write: Clinic Admin | GET, POST / PATCH |
| `/clinic/staff`, `/clinic/staff/:id` | Read: all clinic roles. Write: Clinic Admin | GET, POST / GET, PATCH |
| `/clinic/staff/:id/disable`, `/enable`, `/invitation` | Clinic Admin | POST |
| `/clinic/audit-logs` | Clinic Admin | GET |
| `/doctors`, `/leaves`, `/holidays`, `/calendar`, `/schedule-…`, `/scheduling-settings` | See `docs/API-REFERENCE.md` | |
| `/appointments`, `/appointments/availability`, `/holds`, `/summary`, `/pending-approval`, `/:id`, `/:id/history`, `/:id/approve`, `/reject`, `/complete`, `/no-show`, `/reschedule-request`, `/suggest-alternative`, `/approve-reschedule`, `/cancel` | See `docs/APPOINTMENT-API.md` | |
| `/doctors/:id/google/*`, `/integrations/google/*`, `/webhooks/google-calendar`, `/calendar/conflicts*` | See `docs/PHASE-5-IMPLEMENTATION.md` | |
| `/notifications*`, `/notification-preferences`, `/notification-templates*`, `/automation-rules*`, `/notification-deliveries*`, `/notification-providers`, `/webhooks/email`, `/webhooks/sms` | See `docs/PHASE-6-IMPLEMENTATION.md` | |
| `/clinic/patients`, `/clinic/patients/search`, `/clinic/patients/:id` | Read: all clinic roles. Write: Clinic Admin, Receptionist | GET, POST / GET, PATCH |
| `/clinic/patients/:id/appointments`, `/clinic/patients/:id/merge` | Read: all clinic roles. Merge: Clinic Admin | GET / POST |
| `/clinic/patients/:id/consents`, `/erasure-requests` | Same | GET, POST / POST |
| `/clinic/patients/:id/export`, `/access-log` | Clinic Admin | GET |
| `/clinic/privacy/notices` | Read: all clinic roles. Write: Clinic Admin | GET, POST |
| `/clinic/privacy/retention`, `/erasure-requests` | Clinic Admin | GET, PUT / GET |
| `/clinic/privacy/erasure-requests/:id/complete`, `/reject` | Clinic Admin | POST |
| `/public/clinics/:slug/privacy-notice` | Public | GET |
| `/health/live`, `/health/ready` | Public | GET |

Errors look like `{ "error": { "code", "message", "details", "requestId" } }`.

## Upgrade from Phase 1

    docker compose up -d --build --wait

The migration `20261228000000_doctors_and_scheduling` runs by itself. It adds tables and columns, deletes nothing, and
needs the PostgreSQL extension `btree_gist`, which the official image includes. Existing doctors stay active; set
their weekly hours before booking starts.

## Upgrade from Phase 2

    docker compose up -d --build --wait

The migration `20261229000000_appointments_and_booking` runs automatically and adds five forced-RLS tables
(`appointment_sequences`, `appointment_status_logs`, `appointment_reschedule_requests`, `appointment_cancellations`,
`idempotency_records`). Existing data is preserved:

- Existing `clinics` receive a collision-free uppercase alphanumeric `code` (2–10 chars) backfilled from `slug`; once a
  clinic has any appointment, the `clinics_protect_code` trigger locks `code`.
- Existing `appointments` with status `REQUESTED` migrate to `PENDING_APPROVAL`, and receive immutable
  `LEGACY-YYYYMMDD-NNNNNN` numbers protected by `appointments_protect_number`.
- Compose starts the new `appointment-worker` service automatically (interval configurable via
  `APPOINTMENT_WORKER_INTERVAL_SECONDS`, default `30`).

## Upgrade from Phase 3

    docker compose up -d --build --wait

The migration `20261230000000_google_calendar_integration` runs automatically, extending `google_calendar_accounts`
and `IntegrationStatus` and adding nine forced-RLS tables plus `app.lookup_google_watch_channel(text)`. Existing data
is preserved. Compose switches Redis to `noeviction` (256 MB) for BullMQ safety and starts `calendar-worker`.
Leave `GOOGLE_INTEGRATION_ENABLED=false` until Google Cloud OAuth credentials are provisioned.

## Known limits

- External channels require live operator credentials before production sending: Google Cloud OAuth 2.0 (and public HTTPS webhook origin), Meta WhatsApp Business Cloud API (and approved templates), SMTP/Amazon SES, and an HTTPS SMS gateway with India TRAI DLT registration.
- WhatsApp inbound self-service currently implements `STOP` opt-out and `STATUS` lookup; automated `BOOK`, `CANCEL`, `RESCHEDULE`, and `START` opt-in flows are not yet built.
- Without an e-mail provider, one-time links are shown to the person who creates them, and doctors and receptionists cannot recover a forgotten password.
- Legal review of DPDP Act consent notices, retention schedules, and opt-out wording is still outstanding.
- Prisma stays on 7.10.1: the version 8 CLI had no matching client package when this was built.

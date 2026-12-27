# DocDin

Multi-tenant platform for clinics. Phase 1 covers sign-in, roles, clinics, branches, staff and
the audit log, plus patient records with consent as an API without screens. Phase 2 adds doctors, working hours, breaks,
leave, holidays, a calendar and the calculation of free times. Appointment booking, WhatsApp, Google Calendar and billing
come later; their tables and module boundaries exist, their workflows do not.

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
| `/clinic/patients`, `/clinic/patients/:id` | Read: all clinic roles. Write: Clinic Admin, Receptionist | GET, POST / GET, PATCH |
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

## Known limits

- Appointments can be seen but not made or moved yet: that is Phase 3.
- Without an e-mail provider, one-time links are shown to the person who creates them, and doctors and receptionists
  cannot recover a forgotten password.
- Patient records, consent and privacy settings have an API but no screens yet.
- Prisma stays on 7.10.1: the version 8 CLI had no matching client package when this was built.

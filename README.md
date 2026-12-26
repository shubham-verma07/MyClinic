# Clinic Automation SaaS

Multi-tenant platform for clinics. Phase 1 covers sign-in, roles, clinics, branches, staff and
the audit log. Appointment booking, WhatsApp, Google Calendar and billing come later; their
tables and module boundaries exist, their workflows do not.

| Folder | Contents |
|---|---|
| `backend` | NestJS API, Prisma schema, migrations, seeds, tests |
| `frontend` | React, Tailwind CSS and shadcn/ui web app, unit and browser tests |
| `nginx` | Public reverse proxy |
| `docs/DEPLOYMENT.md` | Production setup, HTTPS, backups, upgrades |
| `docs/PHASE-1-SIGN-OFF.md` | Security review, remaining risks, Phase 2 prerequisites |

## Run it

Needs Docker with Compose.

    cp .env.example .env        # then fill in the empty values
    docker compose up -d --build --wait
    docker compose run --rm seed-admin

Open http://localhost:8080 and sign in as the Super Admin from `.env`. For two sample clinics, set
`ALLOW_DEMO_SEED=true` and a `DEMO_PASSWORD`, then run `docker compose run --rm seed-demo`.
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

    docker compose -f docker-compose.test.yml up -d --wait      # throwaway database, in memory
    cd backend  && npm test && npm run test:integration
    cd frontend && npm test
    ./scripts/e2e.sh                                            # own stack on port 8090, Google Chrome
    ./scripts/rls-mutation-check.sh                             # do the isolation tests notice missing RLS?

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

Super Admins manage the clinic registry. They have no access inside a clinic unless it invites them.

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
| `/health/live`, `/health/ready` | Public | GET |

Errors look like `{ "error": { "code", "message", "details", "requestId" } }`.

## Known limits

- No e-mail is sent. Invitations and password resets are one-time links that the person who creates
  them must pass on.
- Super Admins can reset passwords of clinic admins only. Doctors and receptionists who forget their
  password have no self-service way back until e-mail delivery exists.
- Prisma stays on 7.10.1: the version 8 CLI had no matching client package when this was built.

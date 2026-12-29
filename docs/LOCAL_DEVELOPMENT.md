# Local Development Guide

This guide describes how to run, develop, and test DocDin locally using the actual repository scripts and Docker Compose definitions.

## Prerequisites

- Docker with Docker Compose plugin
- Node.js `>= 24` and npm
- Optional: Google Chrome (or Playwright Chromium) for browser E2E tests
- Optional: `ngrok` for testing Meta WhatsApp webhooks over HTTPS

## 1. Environment Setup

Copy `.env.example` to `.env` and populate the required values:

```bash
cp .env.example .env
```

For local development without AWS KMS, use a local master key (refused in `production` unless `ALLOW_LOCAL_KMS=true`):

```env
KMS_PROVIDER=local
ALLOW_LOCAL_KMS=true
ENCRYPTION_LOCAL_KEYS=k1:<output of openssl rand -hex 32>
JWT_ACCESS_SECRET=<at least 32 random characters>
POSTGRES_PASSWORD=<strong local password>
APP_DB_PASSWORD=<strong local password>
APP_PUBLIC_URL=http://localhost:8080
SUPER_ADMIN_EMAIL=admin@example.com
SUPER_ADMIN_PASSWORD=<at least 12 characters>
```

Keep `.env` out of git (`chmod 600 .env`). Never paste tokens or secrets into documentation, chat, or source code.

## 2. Running the Full Stack

```bash
docker compose config --quiet
docker compose up -d --build --wait
docker compose run --rm seed-admin
```

Optional sample data (two demo clinics with working hours and holidays):

```env
ALLOW_DEMO_SEED=true
DEMO_PASSWORD=<at least 12 characters>
```

```bash
docker compose run --rm seed-demo
```

Open `http://localhost:8080` and sign in as the Super Admin. Platform routes require TOTP MFA setup.

Demo accounts (all share `DEMO_PASSWORD`):

| Email | Role |
|---|---|
| `asha@sunrise.example` | Clinic Admin & Doctor (Sunrise Family Clinic) |
| `neha@sunrise.example` | Receptionist (Sunrise Family Clinic) |
| `imran@lakeside.example` | Clinic Admin (Lakeside Dental) |
| `vikram@doctors.example` | Doctor (both clinics) |

## 3. Hot-Reload Development Mode

Overlay `docker-compose.dev.yml` to mount `backend/src` and `frontend/src` with live reload and expose PostgreSQL (`127.0.0.1:5433`) and Redis (`127.0.0.1:6380`):

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build
```

Set `SWAGGER_ENABLED=true` in `.env` to browse OpenAPI docs at `http://localhost:8080/api/docs`.

To rebuild only backend/worker/proxy services after backend or `.env` changes:

```bash
docker compose up -d --build backend whatsapp-worker notification-worker calendar-worker nginx
```

## 4. Installing Host Tooling & Running Tests

Install dependencies for host-side typechecks, lint, and Vitest runs:

```bash
cd backend && npm ci && npm run generate && cd ..
cd frontend && npm ci && cd ..
```

### Run All Non-Browser Checks

```bash
./scripts/test.sh
```

Runs backend typecheck/lint/audit, backend unit tests, frontend typecheck/lint/unit/audit, `scripts/migration-check.sh`, integration tests against `docker-compose.test.yml`, and `scripts/rls-mutation-check.sh`.

### Run Targeted Backend Tests

Start the throwaway in-memory test stack (`postgres` on `:55432`, `redis` on `:56379`, `local-kms` on `:58080`, `mailpit` on `:51025`/`:58025`):

```bash
docker compose -f docker-compose.test.yml up -d --wait
cd backend
npm run typecheck
npm run lint
npx vitest run --project unit src/modules/whatsapp/whatsapp.security.spec.ts src/config/env.spec.ts
npx vitest run --project integration test/whatsapp.spec.ts
npx vitest run --project integration test/rls.spec.ts
```

### Browser & Infrastructure Checks

```bash
./scripts/e2e.sh          # Playwright E2E on port 8090
./scripts/infra-check.sh  # TLS, egress blocks, backup/restore, key rotation, alerts
```

## 5. Useful Inspection Commands

```bash
docker compose ps
docker compose logs --tail=100 backend whatsapp-worker notification-worker calendar-worker nginx
curl -sf http://localhost:8080/api/v1/health/live
curl -sf http://localhost:8080/api/v1/health/ready
```

## Related Documentation

- [NGROK_SETUP.md](./NGROK_SETUP.md)
- [ENVIRONMENT_CONFIGURATION.md](./ENVIRONMENT_CONFIGURATION.md)
- [TROUBLESHOOTING.md](./TROUBLESHOOTING.md)

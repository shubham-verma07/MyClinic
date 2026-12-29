# DocDin System Architecture

DocDin is a multi-tenant clinic scheduling and patient communication platform built around strict PostgreSQL Row-Level Security (RLS), envelope encryption, centralized URL derivation, and asynchronous background workers.

## High-Level Topology

```mermaid
flowchart LR
    Visitor["Browser / Webhook Caller"] --> Edge["Nginx Reverse Proxy (:8080)"]
    Edge -->|"/api/*"| Backend["NestJS API (backend:3000)"]
    Edge -->|"/"| Frontend["React SPA (frontend:8080)"]
    Backend --> PG[("PostgreSQL 18 (clinic_app, RLS)")]
    Backend --> Redis[("Redis 8 (noeviction, cache + BullMQ)")]
    Backend --> Egress["Squid Egress Proxy (egress:3128)"]
    CalWorker["calendar-worker (BullMQ)"] --> PG
    CalWorker --> Redis
    CalWorker --> Egress
    NotifWorker["notification-worker (BullMQ)"] --> PG
    NotifWorker --> Redis
    NotifWorker --> Egress
    WaWorker["whatsapp-worker (poll loop)"] --> PG
    WaWorker --> Egress
    ApptWorker["appointment-worker (poll loop)"] --> PG
    Retention["retention (daily job)"] --> PG
    Egress --> Meta["graph.facebook.com"]
    Egress --> Google["oauth2/www.googleapis.com"]
    Egress --> AWS["KMS / SES / S3"]
```

## Technology Stack

| Layer | Technology | Notes |
|---|---|---|
| Backend API | Node.js >=24 (ESM), NestJS 12 (`@nestjs/platform-express`), TypeScript 6 (strict, `nodenext`) | Global route prefix `/api/v1`; optional Swagger at `/api/docs` when `SWAGGER_ENABLED=true`. |
| ORM & Database | Prisma 7 (`@prisma/adapter-pg`, `pg`), PostgreSQL 18 Alpine | Generated client in `backend/src/generated/prisma`. Migrations under `backend/prisma/migrations/`. |
| Cache & Queues | Redis 8 Alpine (`--maxmemory-policy noeviction`), BullMQ 6 | Principal session cache, rate limits, OAuth state, and BullMQ queues for Calendar & Notifications. |
| Frontend | React 19, Vite 8, TypeScript, Tailwind CSS 4, shadcn/ui, Radix UI, React Router 8, TanStack Query | Calls relative `/api/v1` paths proxied by Nginx — no domain baked into built assets. |
| Reverse Proxy | `nginxinc/nginx-unprivileged:1.29-alpine` | Single public entrypoint (`HTTP_BIND`, default `127.0.0.1:8080`). Optional Caddy TLS overlay in `docker-compose.tls.yml`. |
| Egress Control | Squid proxy (`egress/allowed-domains.txt`) | All outbound HTTPS from Node services uses `HTTPS_PROXY=http://egress:3128` + `NODE_USE_ENV_PROXY=1`. |

## Network Segmentation (`docker-compose.yml`)

| Network | Internal | Services | Purpose |
|---|---|---|---|
| `data` | Yes | `postgres`, `redis`, `migrate`, `seed-*`, `retention`, `appointment-worker`, `rotate-keys`, `backend`, `calendar-worker`, `whatsapp-worker`, `notification-worker` | Isolates PostgreSQL and passwordless Redis from web-facing containers. |
| `web` | Yes | `backend`, `frontend`, `nginx` | Internal HTTP traffic between proxy, API, and SPA. |
| `egress` | Yes | `egress`, `backend`, `rotate-keys`, `calendar-worker`, `whatsapp-worker`, `notification-worker` | Forces external API traffic through the domain allow-list proxy. |
| `public` | No | `nginx`, `egress` | Only containers with external network connectivity. |

## Backend Module Layout (`backend/src/modules/`)

- **Platform & Auth:** `identity`, `auth`, `clinics`, `clinic-profile`, `branches`, `staff`, `audit`, `health`, `dashboard`, `mail`, `billing` (plan foundation)
- **Privacy & Compliance:** `privacy` (patients, encrypted phones, blind indexes, privacy notices, consent records, retention policies, erasure requests, `patient_access_logs`)
- **Scheduling & Booking:** `doctors`, `scheduling` (DST-safe availability engine, working hours, breaks, leave, holidays, holds), `appointments` (booking, approval workflow, rescheduling, cancellation, numbering, idempotency, `createExternalBooking` for trusted external channels)
- **Integrations:**
  - `whatsapp` (Meta Cloud API client, encrypted credentials, webhook challenge & HMAC verification, durable self-service booking state machine in `whatsapp-booking.service.ts`, outbound worker tick)
  - `google-calendar` (OAuth 2.0 + PKCE, two-way sync, RRULE expansion, watch channels, conflict detection, BullMQ worker)
  - `notifications` (transactional outbox `notification_jobs`, automation rules, reminders, email/SMS/WhatsApp adapters, signed delivery webhooks, BullMQ worker)
  - `integrations/{whatsapp,google-calendar}` (port interfaces)

## Multi-Tenancy & Data Gateway

- A clinic **is** a tenant (`tenant_id` references `clinics.id`).
- Child relations use composite `(tenant_id, id)` foreign keys to prevent cross-tenant linking even on application bugs.
- Every database call goes through `DbService`, which wraps work in a PostgreSQL transaction and sets transaction-local scope variables (`set_config(..., is_local=true)`).
- Runtime services connect as the restricted `clinic_app` role (`NOSUPERUSER`, `NOBYPASSRLS`). Only `migrate` and `seed-admin` receive schema-owner credentials.
- Public tables enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` with explicit scope policies (`tenant`, `platform`, `user`, `auth`).

## Centralized URL & Environment Configuration

`backend/src/config/env.ts` validates all environment variables at startup (without echoing secret values), and `backend/src/config/urls.ts` centralizes callback and webhook URL derivation:

- `DEFAULT_WHATSAPP_WEBHOOK_PATH = '/api/v1/webhooks/whatsapp'`
- `DEFAULT_GOOGLE_WEBHOOK_PATH = '/api/v1/webhooks/google-calendar'`
- `DEFAULT_GOOGLE_CALLBACK_PATH = '/api/v1/integrations/google/callback'`

Switching between `localhost`, ngrok, and a permanent production domain requires changing only `.env` values and restarting backend/worker/nginx containers.

## Related Documentation

- [ENVIRONMENT_CONFIGURATION.md](./ENVIRONMENT_CONFIGURATION.md)
- [ENCRYPTION-ARCHITECTURE.md](./ENCRYPTION-ARCHITECTURE.md)
- [PATIENT-PRIVACY.md](./PATIENT-PRIVACY.md)
- [NOTIFICATION-ARCHITECTURE.md](./NOTIFICATION-ARCHITECTURE.md)
- [WHATSAPP_INTEGRATION.md](./WHATSAPP_INTEGRATION.md)
- [GOOGLE_CALENDAR_INTEGRATION.md](./GOOGLE_CALENDAR_INTEGRATION.md)
- [SECURITY.md](./SECURITY.md)

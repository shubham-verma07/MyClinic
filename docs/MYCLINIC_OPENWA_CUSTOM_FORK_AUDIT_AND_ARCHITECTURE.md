# MyClinic / DocDin — Custom OpenWA Fork Audit, Architecture & API Guide

Date: 2026-12-30  
Fork path: `myclinic-openwa/` (branch `myclinic/interactive-messaging`, version `0.42.1-myclinic.1`)  
Parent repo branch: `feature/docdin-frontend-transformation`

## 1. Phase 1 — Existing System Audit & Upstream Discrepancy

### 1.1 Upstream repository discrepancy (CRITICAL)
The running gateway in DocDin is **`ghcr.io/rmyndharis/openwa:0.42.1`** (`https://github.com/rmyndharis/OpenWA`, tag `v0.42.1`, commit `3128cdf9a150fbd8fdc9b46453fee3d535b569b0`, NestJS 11 + TypeORM + SQLite/Postgres + **`@whiskeysockets/baileys@7.2.4`**).

It is **not** `https://github.com/open-wa/wa-automate-nodejs` (a separate Puppeteer/Playwright-based project). The custom fork `myclinic-openwa/` is cleanly branched from the actual running upstream (`rmyndharis/OpenWA@v0.42.1`).

### 1.2 Baseline system inventory (read-only audit, production untouched)
- **Backend**: NestJS + Prisma + PostgreSQL 18 (`FORCE ROW LEVEL SECURITY`) + Redis 8 + BullMQ/outbox workers + AES-256-GCM field encryption (`TenantCipher`).
- **Frontend**: React 19 + Vite + Tailwind v4 + shadcn/ui.
- **WhatsApp layer (`backend/src/modules/whatsapp/`)**:
  - Provider interface: `whatsapp-provider.interface.ts` (`sendTextMessage`, `sendInteractiveButtons`, `sendInteractiveList`, `sendPollMessage`, `sendTemplateMessage`).
  - Active OpenWA client/provider: `openwa.client.ts`, `openwa.provider.ts`, `openwa.mapper.ts`, `openwa.webhook.controller.ts`, `openwa.webhook.service.ts`.
  - Future Meta provider: `meta-cloud-api.provider.ts` (inactive unless `WHATSAPP_PROVIDER=meta`).
  - Booking state machine: `whatsapp-booking.service.ts`, `whatsapp-copy.ts`, `services/whatsapp-conversation.service.ts`, `services/whatsapp-message.service.ts`, `services/whatsapp-session.service.ts`.
- **Notifications & reminders**: `notification-events.ts`, `automation.service.ts`, `notifications.service.ts`, `outbox.service.ts`, `template-renderer.ts` (2-hour reminder default, clinic timezone, retry/backoff, idempotency).
- **Privacy & consent baseline** (`privacy_notices` live DB check, 2026-12-30):
  - `sunrise-family`: **1** published notice (`en-IN`, version `1`, `2026-12-30T07:01:46.692Z`).
  - `lakeside-dental`: **0** published notices.
  - No dummy notices or fake `GRANTED` consent rows were created; `consent_granted_needs_notice` remains enforced.
- **Existing production container (`clinic-openwa-gateway-1`)**: Left running and completely untouched (`ENGINE_TYPE=baileys`, `DATABASE_TYPE=sqlite`, `SESSION_DATA_PATH=/app/data/sessions`, volume `openwa-data`).

### 1.3 Key Baileys 7.2.4 discovery
Direct inspection of `node_modules/@whiskeysockets/baileys@7.2.4` inside `clinic-openwa-gateway-1` revealed:
1. Baileys 7.2.4 **already exports**:
   - `replyButtonsToInteractive()` (maps quick replies → `interactiveMessage.nativeFlowMessage`, `messageVersion: 1`, `name: "quick_reply"`)
   - `buildInteractiveMessage()`
   - `buildListMessage()` (note: expects `body` → proto `description` and `footer` → proto `footerText`, `listType: 1 SINGLE_SELECT`)
   - `buildNativeFlowResponse()`
   - `getBizNodeForMessage()` (automatically invoked by `Socket/messages-send.js:2342` to attach `<biz><interactive type="native_flow" v="1"><native_flow name="mixed"/></interactive></biz>` or `<biz><list type="single_select" v="2"/></biz>`)
   - `getInteractiveResponse()` (decodes `buttonsResponseMessage`, `templateButtonReplyMessage`, `listResponseMessage`, `interactiveResponseMessage`)
2. **Legacy `buttonsMessage` is retired** inside Baileys 7.2.4 and explicitly throws (`"buttonsMessage is no longer sent; use replyButtons or interactive (native flow) instead"`).
3. OpenWA v0.42.1's `baileys-message-mapper.ts` **already** parses inbound replies via `extractBaileysButtonReply()` and emits `incoming.button = { id, text }`, which DocDin's `openwa.mapper.ts` consumes (`data.button.id`).
4. Upstream OpenWA v0.42.1 simply lacked outbound REST routes and engine adapter hooks for `replyButtons` and `list`.
5. **Critical honesty rule**: Protocol serialization in Baileys 7.2.4 does **not** prove that WhatsApp servers accept or physical handsets render `nativeFlowMessage` / `listMessage` from non-Business-API linked sessions. Therefore outbound native buttons and lists default to **disabled** (`protocol_serialized_only`), returning structured HTTP `501 UNSUPPORTED_CAPABILITY` until explicitly tested on physical devices.

## 2. Custom Fork Architecture (`myclinic-openwa/`)

Adapted to OpenWA's existing NestJS module layout with minimal upstream diff (**+49 lines** across 3 files, captured in `myclinic-openwa/patches/0001-myclinic-openwa-hooks.patch`):

- `myclinic-openwa/FORK_VERSION`: `0.42.1-myclinic.1`
- `myclinic-openwa/src/modules/interactive/`:
  - `interactive.types.ts` — canonical payloads, capability report, `UNSUPPORTED_CAPABILITY`, normalized response shape.
  - `protocol-capabilities.ts` — env-driven capability detection (never hardcoded `true`).
  - `message-validator.ts` — strict limits (1–3 buttons, 1–10 list rows total, unique stable IDs, Unicode code-point counting for Hindi Devanagari, direct-chat-only JID normalization).
  - `interactive-builder.ts` — Baileys 7.2.4 `replyButtons` / `list` builders + `buildAndVerifyBaileysProtocol()` verifier (never emits retired `buttonsMessage`).
  - `response-parser.service.ts` — normalizes OpenWA `data.button`, `buttonsResponseMessage`, `templateButtonReplyMessage`, `listResponseMessage`, and `interactiveResponseMessage` (`paramsJson.id`), with bounded duplicate-ID dedupe, `expiresAt` checks, and `allowedActionIds` checks.
  - `interactive.dto.ts`, `interactive.service.ts`, `interactive.controller.ts`, `capabilities.controller.ts`, `interactive.module.ts`.
- `myclinic-openwa/src/engine/adapters/baileys-interactive.ts` — isolated adapter helper (kept off `IWhatsAppEngine` so upstream `engine-parity.spec.ts` remains intact).
- Minimal upstream hooks:
  1. `src/engine/adapters/baileys-messaging.ts` (+36 lines)
  2. `src/engine/adapters/baileys.adapter.ts` (+11 lines)
  3. `src/app.module.ts` (+2 lines)
- `myclinic-openwa/scripts/verify-baileys-interactive-protocol.mjs` — real `@whiskeysockets/baileys@7.2.4` protocol serialization check.
- `myclinic-openwa/Dockerfile.myclinic` — lightweight overlay image reusing `ghcr.io/rmyndharis/openwa:0.42.1` as runtime base.
- `myclinic-openwa/UPSTREAM_SYNC.md` — rebase/merge guide for future `rmyndharis/OpenWA` tags.

## 3. REST API Endpoints (`myclinic-openwa`)

All routes use OpenWA's existing `ApiKeyGuard` (`X-API-Key`), `@RequireRole`, `@Capability`, `@ChatScoped`, global `Throttler`, `ValidationPipe`, and optional `x-correlation-id`:

| Method | Route | Auth / Scope | Behavior |
|---|---|---|---|
| `GET` | `/api/capabilities` | `VIEWER`, `sessions:read` | Returns verified runtime protocol capabilities |
| `GET` | `/api/sessions/:sessionId/capabilities` | `VIEWER`, `sessions:read`, session allowlist | Same, scoped to session load state |
| `POST` | `/api/messages/interactive/buttons` | `USER`, `messages:send`, `chatScoped` + session allowlist | Sends reply buttons if enabled; else `501 UNSUPPORTED_CAPABILITY` |
| `POST` | `/api/messages/interactive/list` | `USER`, `messages:send`, `chatScoped` + session allowlist | Sends interactive list if enabled; else `501 UNSUPPORTED_CAPABILITY` |
| `POST` | `/api/messages/interactive/send` | `USER`, `messages:send`, `chatScoped` + session allowlist | Polymorphic `reply_buttons` / `interactive_list` |
| `POST` | `/api/messages/interactive/response` | `USER`, `messages:read` | Normalizes & validates inbound button/list/native-flow replies |
| `POST` | `/api/sessions/:sessionId/messages/send-buttons` | `USER`, `messages:send`, `chatScoped` | OpenWA-conventional session-scoped reply buttons |
| `POST` | `/api/sessions/:sessionId/messages/send-list` | `USER`, `messages:send`, `chatScoped` | OpenWA-conventional session-scoped interactive list |

Existing upstream routes (`/api/sessions/:sessionId/messages/send-text`, media, webhooks, sessions, health) remain byte-compatible.

## 4. Environment Variables

### `myclinic-openwa-custom`
| Variable | Default | Purpose |
|---|---|---|
| `MYCLINIC_NATIVE_BUTTONS_VERIFIED` | `false` | Set `true` **only** after real handset button rendering & reply tests pass |
| `MYCLINIC_NATIVE_LISTS_VERIFIED` | `false` | Set `true` **only** after real handset list rendering & reply tests pass |
| `MYCLINIC_ENABLE_EXPERIMENTAL_INTERACTIVE` | `false` | Staging-only opt-in to send Baileys 7.2.4 native payloads tagged `experimental_unverified` |
| `OPENWA_CUSTOM_API_KEY` | required in staging Compose | API master key for isolated staging instance |

### DocDin (`backend/src/config/env.ts`)
| Variable | Default | Purpose |
|---|---|---|
| `OPENWA_INTERACTIVE_MODE` | `fallback` | `fallback` (stock v0.42.1 numbered text), `auto` (probes `/api/capabilities`, explicitly records fallback on `501`), `native` (fails loudly on `501`, never downgrades) |

## 5. DocDin Integration Changes

- [env.ts](file:///home/essence/Documents/clinic_automation/backend/src/config/env.ts): added `OPENWA_INTERACTIVE_MODE` (default `'fallback'`).
- [whatsapp-provider.interface.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/whatsapp/providers/whatsapp-provider.interface.ts): added optional `fallbackReason` and `verificationStatus` on `SendMessageResult`.
- [openwa.client.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/whatsapp/providers/openwa/openwa.client.ts): added `getCapabilities()`, `sendInteractiveButtons()`, and `sendInteractiveList()` (preserving `501 UNSUPPORTED_CAPABILITY`).
- [openwa.provider.ts](file:///home/essence/Documents/clinic_automation/backend/src/modules/whatsapp/providers/openwa/openwa.provider.ts): capability-aware dispatch with 60s cache, explicit fallback metadata in `auto` mode, and loud `UNSUPPORTED_CAPABILITY` refusal in `native` mode.
- Existing booking state machine (`whatsapp-booking.service.ts`), bilingual copy (`whatsapp-copy.ts`), conditional branch/doctor auto-skip, family booking, duplicate prevention, notifications, 2-hour reminders, and consent/privacy logic are **preserved unchanged**.

## 6. Isolated Staging Deployment & Rollback

Use [docker-compose.custom-openwa.yml](file:///home/essence/Documents/clinic_automation/docker-compose.custom-openwa.yml) (separate project name `myclinic-openwa-staging`, separate volume `openwa-custom-data`, separate internal network `openwa-custom`, zero public ports, production `openwa-gateway` & `openwa-data` untouched):

```bash
# Start staging with a dedicated test WhatsApp number ONLY
export OPENWA_CUSTOM_API_KEY="$(openssl rand -hex 24)"
export MYCLINIC_ENABLE_EXPERIMENTAL_INTERACTIVE=true
docker compose -f docker-compose.custom-openwa.yml up -d --build

# Rollback / stop staging (production gateway is never affected)
docker compose -f docker-compose.custom-openwa.yml down
```

Backup/restore follows OpenWA's existing `scripts/backup.sh` and `scripts/restore.sh` against `/app/data/openwa-custom.sqlite` and `/app/data/sessions` inside `openwa-custom-data`.

**Do not switch production `OPENWA_BASE_URL` or `OPENWA_INTERACTIVE_MODE` until real handset verification passes.**

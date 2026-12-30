# MyClinic / DocDin — Custom OpenWA Staging Deployment & Handset Verification Report

Date: 2026-12-30  
Staging container: `myclinic-openwa-staging-myclinic-openwa-custom-1` (`myclinic-openwa-custom:0.42.1-myclinic.1`)  
Production container: `clinic-openwa-gateway-1` (`ghcr.io/rmyndharis/openwa:0.42.1`) — **untouched**  
Fork branch: `myclinic/interactive-messaging` (base `rmyndharis/OpenWA@v0.42.1` / `3128cdf9a150fbd8fdc9b46453fee3d535b569b0`, `@whiskeysockets/baileys@7.2.4`)

## 1. Test Execution Report & Missing-Test Resolution

### Missing test resolution (`engine-parity.spec.ts`)
- **Why it did not run previously**: OpenWA's main `jest.config.cjs` excludes `engine-parity.spec.ts` (and 41 other architectural/governance specs) via `testPathIgnorePatterns`. They belong to **`jest.docs.config.cjs`** (`npm run test:docs`).
- **Result**: Running `npx jest --config jest.docs.config.cjs --runInBand` executed **42/42 suites (1,031/1,031 tests)** — `engine-parity.spec.ts` **PASSED**!
- **Real security & drift issues caught and fixed during this phase**:
  1. `global-route-fence-coverage.spec.ts`: Split `SessionInteractiveController` into `src/modules/interactive/session-interactive.controller.ts` and added `@RequireUnscopedKey()` to global routes in `interactive.controller.ts` and `capabilities.controller.ts`.
  2. `chat-scope-coverage.spec.ts`: Removed `@ChatScoped('agnostic')` from the 3 non-chat handlers so chat-restricted keys fail closed without altering upstream allowlists.
  3. `chat-jid.dto.spec.ts`: Added `@Matches(CHAT_JID_PATTERN, { message: CHAT_JID_MESSAGE })` on every `chatId` property in `interactive.dto.ts`.
  4. `dto-strict-coercion.spec.ts`: Added `@IsObject()` on `header` and `@ToStrictString()` / `@ToStrictArray()` on all string/array fields in `interactive.dto.ts`.
  5. `swagger-error-code-list.spec.ts`: Documented `UNSUPPORTED_CAPABILITY` in `src/config/swagger.config.ts` (included in `patches/0001-myclinic-openwa-hooks.patch`).

### Full suite summary

| Suite | Result | Notes |
|---|---|---|
| OpenWA `jest.docs.config.cjs` (initial) | 41/42 suites, 1,030/1,031 tests | Caught `global-route-fence-coverage.spec.ts` |
| OpenWA `jest.docs.config.cjs` (after fix) | **42/42 suites, 1,031/1,031 tests PASS** (`18.1s`) | Includes `engine-parity.spec.ts` & `global-route-fence-coverage.spec.ts` |
| OpenWA full main Jest suite (`npm test --maxWorkers=4`) | 997 passed, 17 skipped, 4 failed (1,001/1,018 run; **30,204 passed tests**, `604.6s`) | Failures were DTO/Swagger/route-scope drift gates on our new files (listed above) |
| Targeted re-run after all fixes | **9/9 suites, 1,182/1,182 tests PASS** (`3.6s`) + **2/2 docs/parity suites, 134/134 tests PASS** (`2.3s`) | `dto-strict-coercion`, `chat-scope-coverage`, `chat-jid`, `swagger-error-code-list`, `body-width`, `global-route-fence-coverage`, `engine-parity`, + 4 `interactive/*.spec.ts` |
| OpenWA `nest build` | **PASS** (0 errors) | Also verified inside Docker image build |
| Baileys 7.2.4 protocol serialization script | **7/7 PASS** | `protocol_serialization_only`, `handsetVerified: false` |
| DocDin backend WhatsApp integration regressions | **6/6 files, 17/17 tests PASS** (`14.4s`) | `openwa.spec.ts`, `whatsapp.spec.ts`, `patient-whatsapp-crm.spec.ts`, `whatsapp-automation-bilingual.spec.ts`, `whatsapp-family-booking.spec.ts`, `phase1-smart-booking.spec.ts` (`clinic-test` torn down cleanly) |

## 2. Disk Utilization & Safe Cache Cleanup Recommendation

- **Before staging build**: `/` at `209G / 231G` (**96% used**, `11G` available).
- **After staging build**: `/` at `212G / 231G` (**97% used**, `7.4G` available).
- **Largest repository folders**: `myclinic-openwa/` `1006M`, `backend/` `618M`, `frontend/` `437M`, `node_modules/` `238M`.
- **Docker usage (before staging build)**:
  - Images: `7.051 GB` (`3.107 GB` reclaimable — includes active production images; **do not delete**).
  - Local Volumes: `2.77 GB` (`2.595 GB` reclaimable — **do not delete** any DB/session volumes).
  - Build Cache: **`24.87 GB` total (`22.28 GB` private unused, `0` active layers)**.
- **Changes actually performed**: **None** (zero images, volumes, containers, or caches deleted).
- **Recommended safe cleanup (requires your approval before running)**:
  ```bash
  # Reclaims unused Docker BuildKit cache layers only; zero impact on running containers, images, or volumes.
  docker builder prune --filter "until=24h"
  # Or reclaim all unused BuildKit cache (~22.28 GB private):
  docker builder prune
  ```

## 3. Staging Deployment Report

- **Env file**: `.env.openwa-custom` (gitignored via `.gitignore:12:.env.*`, mode `0600`, CSPRNG 64-hex `OPENWA_CUSTOM_API_KEY`, `MYCLINIC_NATIVE_BUTTONS_VERIFIED=false`, `MYCLINIC_NATIVE_LISTS_VERIFIED=false`, `MYCLINIC_ENABLE_EXPERIMENTAL_INTERACTIVE=true`). Secret value never logged or printed.
- **Image built**: `myclinic-openwa-custom:0.42.1-myclinic.1` (45.80 MB build context, built cleanly via `Dockerfile.myclinic` reusing `ghcr.io/rmyndharis/openwa:0.42.1`).
- **Running container**: `myclinic-openwa-staging-myclinic-openwa-custom-1` — **`healthy`**, internal port `2785/tcp` only (no host port published).
- **Isolation verified**:
  - Volume: `myclinic-openwa-staging_openwa-custom-data` (separate from `clinic_openwa-data`).
  - Networks: `myclinic-openwa-staging_openwa-custom` (internal) & `myclinic-openwa-staging_public` (separate from `clinic_openwa`).
  - Security: `read_only: true`, `/tmp` tmpfs, `no-new-privileges:true`, `cap_drop: ALL`, `mem_limit: 1g`, `pids_limit: 512`, `AUTO_START_SESSIONS: "false"`.
- **Production gateway verified untouched**: `clinic-openwa-gateway-1` (`ghcr.io/rmyndharis/openwa:0.42.1`) remains **`Up 6 hours (healthy)`**, `GET /api/health/ready` → `{"status":"ok","details":{"mainDatabase":{"status":"up"},"dataDatabase":{"status":"up"}}}`.

### Live staging HTTP smoke tests (sanitized)

| Check | Result |
|---|---|
| `GET /api/health/ready` | `{"status":"ok","details":{"mainDatabase":{"status":"up"},"dataDatabase":{"status":"up"}}}` |
| `GET /api/capabilities` (no API key) | `HTTP 401` |
| `GET /api/capabilities` (with `X-API-Key`) | `forkVersion: "0.42.1-myclinic.1"`, `baileysVersion: "7.2.4"`, `experimentalEnabled: true`, `verification.replyButtons: "experimental_unverified"`, `verification.interactiveLists: "experimental_unverified"` |
| `POST /api/messages/interactive/response` (valid button) | `event: "interactive_response"`, `selectedId: "CONFIRM_APPOINTMENT"`, `allowed: true` |
| `POST /api/messages/interactive/response` (`allowedActionIds: {}`) | `HTTP 400` (strict array check active) |
| `GET /api/sessions` | `[]` (no session paired yet) |
| `POST /api/sessions/missing/messages/send-buttons` (no key) | `HTTP 401` |
| `POST /api/sessions/missing/messages/send-buttons` (with key) | `HTTP 404` |
| `POST /api/sessions/missing/messages/send-buttons` (bad JID) | `HTTP 400` |

## 4. Real Handset Verification Matrix (STOPPED AT PAIRING GATE)

A dedicated test WhatsApp sender number and separate physical test patient handset are **not connected in this environment**. No session was started and no messages were sent to any phone.

| Test | Native Buttons / List Status | Handset Verification |
|---|---|---|
| QR pairing of dedicated test WhatsApp number | Ready (API live, `sessions: []`) | **NOT VERIFIED** |
| Plain text (EN/HI) on staging fork | Implemented & unit/mock tested | **NOT VERIFIED** |
| **Native reply buttons** (`replyButtons` → `nativeFlowMessage`) | `experimental_unverified` (`MYCLINIC_NATIVE_BUTTONS_VERIFIED=false`) | **NOT VERIFIED** |
| **Native interactive list** (`listMessage`) | `experimental_unverified` (`MYCLINIC_NATIVE_LISTS_VERIFIED=false`) | **NOT VERIFIED** |
| Incoming button tap / list selection webhook → DocDin | Protocol/unit verified | **NOT VERIFIED** |
| Full booking lifecycle (create, approve, 2h reminder, reschedule, cancel) | Integration tested (`17/17` mocked OpenWA) | **NOT VERIFIED** (on physical handset) |
| Bilingual EN/HI handset rendering | Protocol/integration verified | **NOT VERIFIED** |
| Consent & privacy notice live check | `sunrise-family`: 1 real notice (`en-IN` v1); `lakeside-dental`: 0; zero fake consent created | Verified in DB & mocked tests |
| Delivery status webhooks on staging fork | Code preserved from upstream v0.42.1 | **NOT VERIFIED** |

### Exact steps when ready with dedicated test handsets
1. Create a staging test session inside `myclinic-openwa-staging-myclinic-openwa-custom-1` (`POST /api/sessions` with `name: "myclinic-staging-test"`, then `POST /api/sessions/<id>/start`) and scan its QR (`GET /api/sessions/<id>/qr`) using a **dedicated test WhatsApp number** (never the clinic's live number).
2. Send one `send-buttons` and one `send-list` call strictly to your **own separate test patient handset**.
3. Record device model/OS, WhatsApp version, message IDs, screenshots, and webhook deliveries.
4. Only after physical rendering and reply callbacks succeed on Android & iOS should `MYCLINIC_NATIVE_BUTTONS_VERIFIED=true` / `MYCLINIC_NATIVE_LISTS_VERIFIED=true` be considered.

## 5. Known Limitations & Production Readiness Decision

- **Disk pressure**: `/` is at **97% used (`7.4G` available)** — prune unused Docker BuildKit cache (`docker builder prune`) after approving.
- **No full re-run of 1,018-suite `npm test` after the final 4 DTO/scope edits**: Targeted re-run proved all failing suites + all `interactive/` + `engine-parity` pass (`9/9` + `2/2`).
- **Native buttons/lists handset status**: **`NOT VERIFIED`** (flagged `experimental_unverified` in staging only).
- **Production readiness decision**: **HOLD — DO NOT CUT OVER PRODUCTION.** Keep production on `clinic-openwa-gateway-1` (`ghcr.io/rmyndharis/openwa:0.42.1`) with `OPENWA_INTERACTIVE_MODE=fallback` until physical handset verification passes and disk headroom is restored.

### Rollback / Stop Staging
```bash
docker compose -f docker-compose.custom-openwa.yml --env-file .env.openwa-custom down
```
(Leaves `clinic-openwa-gateway-1` and `clinic_openwa-data` completely untouched.)

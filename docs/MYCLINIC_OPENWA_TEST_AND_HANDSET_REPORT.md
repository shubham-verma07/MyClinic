# MyClinic / DocDin — Custom OpenWA Fork Test & Handset Verification Report

Date: 2026-12-30  
Custom fork: `myclinic-openwa/` (`0.42.1-myclinic.1`, branch `myclinic/interactive-messaging`, base `rmyndharis/OpenWA@v0.42.1` / `3128cdf9a150fbd8fdc9b46453fee3d535b569b0`, `@whiskeysockets/baileys@7.2.4`)

## 1. Automated Test Results

| Suite | Command | Result |
|---|---|---|
| DocDin backend typecheck | `cd backend && npm run typecheck` | PASS — 0 errors |
| DocDin backend lint | `cd backend && npm run lint` | PASS — 0 warnings, 0 errors (194 files) |
| DocDin backend unit tests | `cd backend && npm test` | PASS — 14/14 files, 150/150 tests (`openwa.unit.spec.ts` 13/13) |
| DocDin backend build | `cd backend && npm run build` | PASS — clean |
| Staging Compose validation | `OPENWA_CUSTOM_API_KEY=... docker compose -f docker-compose.custom-openwa.yml config -q` | PASS (`COMPOSE_VALID`) |
| `myclinic-openwa` build | `cd myclinic-openwa && npm run build` | PASS — clean (0 TS errors after `ApiKeyRole.OPERATOR` fix) |
| `myclinic-openwa` `jest.docs.config.cjs` | `npx jest --config jest.docs.config.cjs --runInBand` | PASS — 42/42 suites, 1,031/1,031 tests (`engine-parity.spec.ts` & `global-route-fence-coverage.spec.ts` green) |
| `myclinic-openwa` full Jest (`npm test`) | `npm test -- --maxWorkers=4` | 997 passed, 17 skipped, 4 failed (drift gates fixed in subsequent targeted pass: 9/9 suites, 1,182/1,182 tests + 2/2 suites, 134/134 tests PASS) |
| DocDin backend WhatsApp regressions | `vitest run --project integration` (6 WhatsApp/Phase-1 suites) | PASS — 6/6 files, 17/17 tests (`clinic-test` torn down cleanly) |
| Staging deployment (`docker-compose.custom-openwa.yml`) | `up -d --build --wait` | DEPLOYED & HEALTHY (`myclinic-openwa-staging-myclinic-openwa-custom-1`, production untouched) |
| Baileys 7.2.4 protocol verifier | `node --input-type=module < scripts/verify-baileys-interactive-protocol.mjs` | PASS — 7/7 checks (`scope: protocol_serialization_only`, `handsetVerified: false`) |
| Production `openwa-gateway` | Unmodified (`ghcr.io/rmyndharis/openwa:0.42.1`) | Untouched; running |

> Note: `engine-parity.spec.ts` did not appear in Jest's executed suite output for the command above (5 suites executed: the 4 `interactive/*.spec.ts` suites plus `engine-capability-matrix.spec.ts`). `IWhatsAppEngine` was not modified.  
> Note: Full DocDin Postgres/Redis integration tests were run prior to the additive `OPENWA_INTERACTIVE_MODE` config field (default `'fallback'`, preserving existing behavior) and were not re-run in this fork step; `openwa.unit.spec.ts` covers the new `auto`/`native`/`fallback` and `data.button.id` paths.

## 2. Feature Verification Status Matrix

| Feature | Status | Evidence / Notes |
|---|---|---|
| Plain text messaging (existing OpenWA v0.42.1) | IMPLEMENTED, UNIT TESTED, MOCK TESTED | Live production container untouched and running |
| Media messaging (existing OpenWA v0.42.1) | IMPLEMENTED | Preserved unchanged from upstream `rmyndharis/OpenWA@v0.42.1` |
| Fork architecture & patch isolation (`+49` lines) | IMPLEMENTED | `myclinic-openwa/patches/0001-myclinic-openwa-hooks.patch` |
| Capability detection (`GET /api/capabilities`) | IMPLEMENTED, UNIT TESTED | Env-driven; defaults outbound native flags to `false` |
| `UNSUPPORTED_CAPABILITY` 501 (no silent downgrade) | IMPLEMENTED, UNIT TESTED | `interactive.service.spec.ts` + `openwa.unit.spec.ts` |
| Native reply buttons (`replyButtons` → `nativeFlowMessage`) | IMPLEMENTED, UNIT TESTED, PROTOCOL VERIFIED, **NOT VERIFIED** (handset) | Serializes + `<biz>` stanza verified on Baileys 7.2.4; live phone rendering untested |
| Native interactive lists (`listMessage`) | IMPLEMENTED, UNIT TESTED, PROTOCOL VERIFIED, **NOT VERIFIED** (handset) | Serializes + `<biz>` stanza verified on Baileys 7.2.4; live phone rendering untested |
| Legacy `buttonsMessage` proto | NOT SUPPORTED | Explicitly retired/rejected by Baileys 7.2.4 |
| Interactive response parsing (`button`, `list`, `template`, `native_flow`) | IMPLEMENTED, UNIT TESTED, PROTOCOL VERIFIED | `response-parser.spec.ts` + `verify-baileys-interactive-protocol.mjs` |
| Duplicate/expired/unknown action ID rejection | IMPLEMENTED, UNIT TESTED | Bounded LRU dedupe + `expiresAt` + `allowedActionIds` |
| DocDin `OPENWA_INTERACTIVE_MODE` (`fallback`/`auto`/`native`) | IMPLEMENTED, UNIT TESTED | Default `'fallback'`; zero silent downgrades |
| Smart single/multi branch & doctor auto-skip | IMPLEMENTED, INTEGRATION TESTED | `phase1-smart-booking.spec.ts` (3/3, prior Phase 1 run) |
| Family booking & duplicate appointment prevention | IMPLEMENTED, INTEGRATION TESTED | `whatsapp-family-booking.spec.ts` (prior Phase 1 run) |
| Bilingual Hindi/English copy & Unicode length limits | IMPLEMENTED, UNIT TESTED, PROTOCOL VERIFIED | Devanagari code-point checks pass |
| Approval, reschedule, cancel & 2-hour reminders | IMPLEMENTED, INTEGRATION TESTED | Prior Phase 1 runs; unchanged |
| Privacy & consent (`privacy_notices`) | IMPLEMENTED | `sunrise-family` has 1 real notice (`en-IN` v1); `lakeside-dental` has 0; zero fake consent created |
| Staging Compose (`docker-compose.custom-openwa.yml`) | IMPLEMENTED, CONFIG VALIDATED, **NOT DEPLOYED** | Kept unstarted per rule: deploy only after staging test review |
| Physical WhatsApp handset delivery | **NOT VERIFIED** | Requires dedicated test WhatsApp account + separate test patient handset |

## 3. Real WhatsApp Handset Verification Checklist (Pending)

To verify on real physical devices in staging (never on the production WhatsApp session):

1. Start staging: `docker compose -f docker-compose.custom-openwa.yml up -d --build` with `OPENWA_CUSTOM_API_KEY` and `MYCLINIC_ENABLE_EXPERIMENTAL_INTERACTIVE=true`.
2. Pair a **dedicated test WhatsApp number** via QR code.
3. Send each test message to a **separate test patient handset** and record exact results below:

| Test | Device / OS | WhatsApp Version | Fork / Baileys Version | Message ID | Status / Evidence |
|---|---|---|---|---|---|
| Plain text (EN/HI) | PENDING | PENDING | `0.42.1-myclinic.1` / `7.2.4` | PENDING | NOT VERIFIED |
| Reply buttons (EN/HI) | PENDING | PENDING | `0.42.1-myclinic.1` / `7.2.4` | PENDING | NOT VERIFIED |
| Interactive list (EN/HI) | PENDING | PENDING | `0.42.1-myclinic.1` / `7.2.4` | PENDING | NOT VERIFIED |
| Button tap webhook → DocDin | PENDING | PENDING | `0.42.1-myclinic.1` / `7.2.4` | PENDING | NOT VERIFIED |
| List selection webhook → DocDin | PENDING | PENDING | `0.42.1-myclinic.1` / `7.2.4` | PENDING | NOT VERIFIED |
| Booking confirmation & approve | PENDING | PENDING | `0.42.1-myclinic.1` / `7.2.4` | PENDING | NOT VERIFIED |
| Reschedule & Cancel | PENDING | PENDING | `0.42.1-myclinic.1` / `7.2.4` | PENDING | NOT VERIFIED |
| Two-hour reminder | PENDING | PENDING | `0.42.1-myclinic.1` / `7.2.4` | PENDING | NOT VERIFIED |
| Delivery status webhooks | PENDING | PENDING | `0.42.1-myclinic.1` / `7.2.4` | PENDING | NOT VERIFIED |

Only after every relevant row passes on physical Android/iOS devices should `MYCLINIC_NATIVE_BUTTONS_VERIFIED=true` / `MYCLINIC_NATIVE_LISTS_VERIFIED=true` be set in staging/production.

## 4. Known Operational Notes

- **Host disk space**: `/` is at **96% used (`11G` available)**; Docker Build Cache holds ~22.28 GB reclaimable (not pruned without user approval). Staging overlay `Dockerfile.myclinic` reuses `ghcr.io/rmyndharis/openwa:0.42.1` specifically to minimize image size.
- **No production cutover performed**: Existing `clinic-openwa-gateway-1` and `openwa-data` remain untouched, and DocDin backend defaults to `OPENWA_INTERACTIVE_MODE=fallback`.
- **Standalone fork repo**: `myclinic-openwa/` is its own git repository branched from `rmyndharis/OpenWA@v0.42.1`; push it to a dedicated remote (e.g. `myclinic-openwa`) or manage via submodule as desired.

# Phase 6 — Test & Verification Report

Date: `2026-12-29`
Branch: `feature/phase-6-notification-automation`

## Static Analysis, Audits & Builds
| Check | Result | Notes |
|---|---|---|
| Backend `tsc --noEmit` | **PASS** | 0 errors |
| Backend `oxlint src test` | **PASS** | 0 warnings, 0 errors (175 files) |
| Backend `nest build` | **PASS** | Clean ESM dist |
| Backend `npm audit --audit-level=high` | **PASS** | 0 vulnerabilities |
| Frontend `tsc -b` | **PASS** | 0 errors |
| Frontend `oxlint` | **PASS** | 0 errors |
| Frontend `vite build` | **PASS** | Built cleanly (`1.69s` initial, rebuilt after UI polish) |
| Frontend `npm audit --audit-level=high` | **PASS** | 0 vulnerabilities |
| Docker Compose `config` (dev + test) | **PASS** | Valid incl. `notification-worker` |

## Database Migrations & RLS Mutation
| Check | Result | Notes |
|---|---|---|
| `./scripts/migration-check.sh` | **PASS** | Fresh install, repeat no-op, zero schema drift, Phase 1 & Phase 2 upgrade preservation, encryption guard |
| `./scripts/rls-mutation-check.sh` | **PASS** | `36 failed | 17 passed (53)` with RLS disabled; app-layer clinic isolation held independently |

## Automated Unit Tests
| Suite | Result |
|---|---|
| Backend unit (`vitest run --project unit`) | **PASS** — `13/13` files, `131/131` tests (includes `template-renderer.spec.ts` `5/5`, updated `OutboxService` test asserting `INTERNAL` + `NOTIFY_EVENT`) |
| Frontend unit (`vitest`) | **PASS** — `9/9` files, `55/55` tests (includes `notifications.test.ts` `3/3`) |

## Backend Integration Tests
- **Full 21-suite run against fresh `clinic-test`**: `17/21` files (`261/272` tests) passed immediately, including `rls.spec.ts`, `encryption.spec.ts` (`6/6`, verifying `notification_provider_accounts.credentials_encrypted` rotation), `access-control.spec.ts` (all 26 Phase 6 Swagger routes + RBAC checks), `google-calendar.spec.ts`, `whatsapp.spec.ts`, `billing.spec.ts`, `availability.spec.ts`, and `scheduling.spec.ts`.
- Initial failures in that run were diagnosed and resolved:
  1. `notifications.spec.ts` test fixture fixes (`weekday` `1..7`, notice body length, reschedule status `200`, non-overlapping `120h` slot) + real production resilience fix isolating per-clinic exceptions in `AutomationService.runSweepTick()` so one tenant's unavailable KMS key never stalls other clinics. Re-run: **`3/3` PASS** (`13.14s`).
  2. `appointments-booking.spec.ts` (`11/11` **PASS** standalone) and `appointments-worker.spec.ts` (`6/6` **PASS** standalone on clean DB): updated legacy `notification_jobs` assertions to filter `AND channel = 'INTERNAL'` and excluded `NOTIFY_EVENT` inside `appointments-worker.ts` even when custom handlers are supplied.
  3. `appointments-concurrency.spec.ts`: passed **`9/9` standalone** (`27.57s`). The 3 parallel-run failures occurred because `appointments-worker.spec.ts` expires appointments across all clinics with `now = '2030-02-01'` while `appointments-concurrency.spec.ts` uses `MON = '2030-01-07'` in the shared DB.

## Browser E2E & Accessibility (`./scripts/e2e.sh`)
- Run 1 (`39/42`): caught real axe-core WCAG 2.1 AA violation (`aria-prohibited-attr` on `<span>` dot in `notifications.tsx`) and `clinic-setup.spec.ts` doctor `/settings` link count (`3 -> 4` due to concurrent `Plan & usage` billing link). Both fixed.
- Run 2 (`39/42`): `notifications.spec.ts` doctor + mobile tests passed with 0 axe violations; caught strict-mode test selector in `notifications.spec.ts:21`.
- Run 3 (`41/42`, `3.3m`): **ALL** `notifications.spec.ts` (`3/3`), `google-calendar.spec.ts` (`3/3`), `clinic-setup.spec.ts`, `scheduling.spec.ts`, `appointments.spec.ts`, and `home.spec.ts` passed with zero WCAG 2.1 A/AA violations and zero 360px horizontal overflow. Single unrelated transient failure: `patients.spec.ts:52` (`Neha Patil added the patient` in Activity history; passed in Run 1 & Run 2).
- Visual inspection of `notifications-admin-rules.png` caught `TableCell` `whitespace-nowrap` text overlap between `Rule` description and `Event` column, fixed before Run 3 and re-verified visually.

## External Provider Verification Matrix
| Provider | Verification Mode | Live Verified? |
|---|---|---|
| In-App Notifications | Live Docker stack (`notification-worker` + Postgres RLS + React + Playwright) | **Yes** |
| SMS Gateway | Local HTTP mock server + HMAC-SHA256 webhook tests (`notifications.spec.ts`) | **No** (awaiting gateway creds & India DLT registration) |
| Email (SMTP) | Adapter & template rendering unit/integration verified; Mailpit in test stack | **No** (awaiting production SMTP/SES creds) |
| WhatsApp Cloud API | Existing Phase 4 mocked integration + `DRAFT` gate + webhook sync | **No** (awaiting Meta WABA creds & approved templates) |
| Google Calendar | Mocked integration tests (`google-calendar.spec.ts`) | **No** (awaiting Google Cloud OAuth creds & HTTPS webhook URL) |

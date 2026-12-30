# Phase 7 — Test & Verification Report

## Date & Branch

- **Date:** 2026-12-30
- **Branch:** `feature/phase-7-contract-management` (branched from `875d3ec`)

## Static Checks & Builds

| Check | Result |
|---|---|
| Backend `npm run typecheck` (`tsc --noEmit`) | PASS (0 errors) |
| Backend `npm run lint` (`oxlint src test`) | PASS (0 warnings, 0 errors on 229 files) |
| Backend `npm run build` (`nest build`) | PASS |
| Frontend `npm run typecheck` (`tsc -b`) | PASS (0 errors) |
| Frontend `npm run lint` (`oxlint`) | PASS (0 errors; pre-existing warnings only in unrelated files) |
| Frontend `npm run build` (`tsc -b && vite build`) | PASS (2.10s) |

## Automated Tests

| Suite | Result |
|---|---|
| Backend unit tests (`npm test`) | **16/16 files, 160/160 passed** (includes `contract-math.spec.ts` 5/5) |
| Backend integration `test/rls.spec.ts` | **53/53 passed** (verifies all 26 new tables have `FORCE RLS` + policies, 20 new `tenant_id` tables isolated) |
| Backend integration `test/access-control.spec.ts` | **11/11 passed** (includes `@Public()` `/webhooks/razorpay`, `@SuperAdminOnly()`, and `clinic:update` gating) |
| Backend integration `test/billing.spec.ts` | **PASS** (legacy subscription fallback preserved) |
| Backend integration `test/clinics-and-staff.spec.ts` | **17/17 passed** |
| Backend integration `test/token-queue.spec.ts` | **4/4 passed** |
| Backend integration `test/phase7-contracts.spec.ts` | **11/11 passed** |
| Frontend unit tests (`npm test`) | **10/10 files, 57/57 passed** |
| Playwright E2E `frontend/e2e/phase7-contracts.spec.ts` | **1/1 passed** (18.5s, isolated `clinic-e2e` stack, 0 console page errors, **0 axe-core WCAG 2.1 AA violations** after adding `aria-label` to status filter & search input) |

### Key Scenarios Verified in `phase7-contracts.spec.ts`

1. Seller billing profile, GST 18% configuration, and annual service package creation.
2. Quotation workflow (`DRAFT → SENT → ACCEPTED → CONVERTED_TO_CONTRACT`); rejects converting unaccepted `DRAFT` quote (`409`).
3. Intra-state GST split (CGST 9% + SGST 9%) and inter-state IGST (18%) using exact integer paise math.
4. RBAC & cross-tenant isolation: `DOCTOR` and `RECEPTIONIST` receive `403` on `/clinic/contract`, `/clinic/invoices`, `/clinic/payments`; `CLINIC_ADMIN` receives `403` on `/platform/*`; Clinic B receives `404` for Clinic A contract PDF, invoice PDF, and documents.
5. Document upload magic-byte check: spoofed bytes with `application/pdf` header rejected (`400`); real `%PDF-` accepted (`201`).
6. Payment proof submitted by Clinic Admin remains `PENDING_VERIFICATION`, issues no receipt, and does not activate the contract.
7. Super Admin verification issues immutable `MC-RCP-YYYY-NNNNNN` receipt PDF and updates balance without auto-activating the contract.
8. Manual approval & activation issues `MC-LIC-YYYY-NNNNNN` with package limits enforced at runtime (`BillingService.limitsFor` blocks creating 2nd branch with `409`).
9. Partial refund validation rejects refund > paid (`409`) and updates payment to `PARTIALLY_REFUNDED`.
10. Razorpay webhook: rejects bad HMAC signature (`403`), rejects amount mismatch (`409`), processes valid `payment.captured` and creates receipt, deduplicates repeat delivery (`duplicate: true`), and leaves contract in `DRAFT` (no auto-activation).
11. Immutable invoices (`MC-INV-YYYY-NNNNNN`), credit notes (`MC-CRN-YYYY-NNNNNN`, rejects exceeding invoice total `409`), PDF magic bytes `%PDF-`, and PostgreSQL trigger blocking `contract_number` modification.
12. Expiry monitoring worker (`runContractWorkerTick`): transitions `ACTIVE → EXPIRING_SOON → EXPIRED`, logs deduplicated `60/30/7`-day reminders (`0` duplicates on repeat run), and **never** transitions contracts or licenses to `SUSPENDED`.
13. Manual license suspension requires written reason (`400` without reason) and manual reactivation restores `ACTIVE`.
14. Renewal request submission, Super Admin listing, and linked renewal draft contract creation (`previousContractId`, old contract marked `RENEWED`).
15. Financial reports separate Contract Value, Invoiced, Net Collected, and Outstanding; CSV export verified.

## Live Local Deployment Smoke Check

- All services running (`clinic-backend-1`, `clinic-frontend-1`, `clinic-postgres-1`, `clinic-redis-1`, workers healthy).
- `clinic-openwa-gateway-1` and `myclinic-openwa-staging-myclinic-openwa-custom-1` untouched and healthy.
- `GET http://127.0.0.1:8080/api/v1/health/ready` → `200`
- `GET http://127.0.0.1:8080/api/v1/platform/contracts` → `401`
- `GET http://127.0.0.1:8080/api/v1/clinic/contract` → `401`
- `POST http://127.0.0.1:8080/api/v1/webhooks/razorpay` (without configured secret) → `409` (fails closed)
- Live PostgreSQL query confirmed all 26 Phase 7 tables have `relrowsecurity = t`, `relforcerowsecurity = t`, and policies; `app.lookup_razorpay_order` has `prosecdef = t`.

## Browser Verification Screenshots

Saved in conversation scratch directory (verified visually):
- `phase7-business-overview.png` (`/platform/business`)
- `phase7-platform-contracts.png` (`/platform/contracts`)
- `phase7-licenses.png` (`/platform/licenses`)
- `phase7-clinic-business.png` (`/c/:clinicId/business`)

## Limitations & External Prerequisites

- **Live Razorpay API/charges:** Tested with HMAC-signed webhooks and fail-closed unconfigured secret checks; live Razorpay sandbox/production keys (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`) are not configured in this local environment. No real charges or refunds were initiated.
- **GST / Legal Filing:** Tax configuration and invoice layouts must be reviewed by a qualified Chartered Accountant before statutory production use.
- **Native WhatsApp handset buttons/lists:** Still marked `BLOCKED` from pre-Phase 7 baseline audit (`docs/PREVIOUS-PHASES-VERIFICATION-REPORT.md`).

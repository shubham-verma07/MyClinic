# Phase 7 — Contract, License & Annual Service Management Implementation

## Overview

Phase 7 extends MyClinic (DocDin) with an annual contract-based SaaS commercial, licensing, invoicing, and payment tracking subsystem inside the existing NestJS + Prisma + PostgreSQL 18 + React 19 architecture.

## Non-Negotiable Business Rules

1. **Annual contract model only.** No recurring subscriptions, no automatic debit, and no automatic payment collection.
2. **Manual approval and activation.** Neither payment completion (manual or Razorpay) nor uploaded payment proof/screenshots automatically activate or renew a contract.
3. **Manual suspension only.** The periodic expiry worker marks informational statuses (`EXPIRING_SOON`, `EXPIRED`) and records deduplicated renewal reminders (`60/30/7`-day windows). Expired clinics remain accessible until an authorized Super Admin explicitly suspends the contract or license with a written reason.
4. **Integer paise arithmetic.** All monetary amounts are stored as PostgreSQL `BIGINT` paise and calculated using exact integer math (`backend/src/modules/contracts/contract-math.ts`).
5. **Tenant isolation and RBAC.** All 20 clinic-owned Phase 7 tables enforce PostgreSQL `FORCE ROW LEVEL SECURITY`. Commercial endpoints under `/api/v1/clinic/*` require `clinic:update` (Clinic Admin only); doctors and receptionists receive `403 Forbidden`. All `/api/v1/platform/*` endpoints require `@SuperAdminOnly()`.

## Architecture

### Backend (`backend/src/modules/contracts/`)
- `contract-math.ts` — state transitions, integer line-item sums, exact half-up GST split (CGST/SGST vs IGST), contract balance summary, calendar end-date computation, document number formatting.
- `contract-pdf.service.ts` — `pdfkit` PDF generator for contracts, quotations, invoices, payment receipts, and credit notes.
- `contract-core.service.ts` — atomic `MC-CON/QTN/INV/RCP/CRN/LIC-YYYY-NNNNNN` sequence generator, packages, tax configs, seller billing profile, contracts CRUD/lifecycle/renewal, quotations CRUD/convert, clinic contract view, renewal requests, magic-byte-validated document storage (5 MB cap, SHA-256).
- `contract-payments.service.ts` — manual payments, clinic proof submissions (strictly `PENDING_VERIFICATION`), payment verification (creates allocation + immutable receipt; no auto-activation), rejections, partial/full refunds, Razorpay Orders (`test` mode default), checkout HMAC-SHA256 verification, raw-body webhook handling with `payment_webhook_events` deduplication and `app.lookup_razorpay_order(text)`.
- `contract-billing-license.service.ts` — immutable invoices, credit notes, receipts, license lifecycle/pre-suspension summary, renewals review, audit logs, financial reports & formula-safe CSV exports.
- `contract-worker.ts` & `backend/src/scripts/contract-worker.ts` — expiry monitoring, deduplicated `60/30/7`-day renewal reminders via `contract_history.dedupe_key`, quotation expiration, informational license validity transitions.
- `contracts.dto.ts`, `contracts.controller.ts`, `contracts.module.ts` — validated REST API with Swagger annotations and raw-body parser configuration.
- `backend/src/modules/billing/billing.service.ts` — `limitsFor(tenantId)` reads active `clinic_licenses` limits first, falling back to legacy `subscriptions`.

### Database Migration
- `backend/prisma/migrations/20270112000000_phase_7_contracts_licenses_billing/migration.sql`
  - 11 enums, 26 tables, `BIGINT` paise `CHECK` constraints, composite `(tenant_id, ...)` foreign keys, `FORCE ROW LEVEL SECURITY` on all 26 tables, immutability triggers on `contract_number`, `invoice_number`, and `receipt_number`, and `SECURITY DEFINER` `app.lookup_razorpay_order(text)`.

### Frontend (`frontend/src/`)
- `lib/contracts.ts` — strict TypeScript contracts client, formatters, badge tones, authenticated PDF/CSV download helper (`apiBlob`).
- `pages/platform/contracts/` — Business Overview, Contracts, Quotations, Payments, Invoices & Receipts, Licenses, Renewals, Revenue Reports, Pricing & GST, Contract Audit Logs.
- `pages/clinic/business-service.tsx` — Clinic Admin `Business & service` view (My contract, Payments & proof submission, Invoices & receipts, Renewal request, License & live resource meters).

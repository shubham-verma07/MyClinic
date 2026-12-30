# License Management

## Automatic Creation, Manual Governance

A `clinic_licenses` record (`MC-LIC-YYYY-NNNNNN`) is issued when an authorized Super Admin explicitly activates a contract. Resource limits (`doctorLimit`, `branchLimit`, `staffLimit`, `storageLimitMb`, `messageAllowance`, `appointmentLimit`) and package entitlements are copied into the license.

## Runtime Enforcement (`BillingService.limitsFor`)

`backend/src/modules/billing/billing.service.ts` resolves clinic resource caps from the active `clinic_licenses` record (`ACTIVE`, `EXPIRING_SOON`, or `EXPIRED`), falling back to legacy `subscriptions` when no license exists. Creating branches/staff/doctors beyond a configured limit returns `409 Conflict`.

## Manual Suspension Only

- The expiry monitoring worker updates validity statuses (`EXPIRING_SOON` within 60 days, `EXPIRED` after `validUntil`).
- It **never** sets `status = 'SUSPENDED'` or blocks clinic access automatically.
- Manual suspension (`POST /api/v1/platform/licenses/:id/suspend`) and revocation require a written reason (`400 REASON_REQUIRED`).
- Inspecting a license (`GET /api/v1/platform/licenses/:id`) returns live usage counts and a pre-suspension summary before an operator takes action.

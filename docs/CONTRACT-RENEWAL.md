# Contract Renewal Workflow

## Manual Approval Model

There are no recurring subscriptions, automatic renewals, or automatic payment charges.

## Workflow

1. **Automated Reminders (`contract-worker.ts`):** Marks contracts `EXPIRING_SOON` within 60 days of `endDate` and `EXPIRED` after `endDate`, and writes deduplicated renewal reminder records at `60`, `30`, and `7` days prior to expiry using unique `contract_history.dedupe_key` (`renewal-reminder:<contractId>:<threshold>d`). Never suspends clinics automatically.
2. **Clinic Renewal Request:** Clinic Admin submits `POST /api/v1/clinic/contract/renewal-request` with requested duration, notes, and optional supporting document (`RENEWAL_DOC`).
3. **Super Admin Review:** Super Admin reviews the request (`POST /api/v1/platform/renewals/:id/review`) as `APPROVED` or `REJECTED`.
4. **Renewal Contract Creation:** Super Admin executes `POST /api/v1/platform/contracts/:id/renew`, creating a new linked `DRAFT` contract (`previousContractId` set), marking the old contract `RENEWED`, and completing open renewal requests. Approval and activation remain explicit manual steps.
5. **Overdue Quotation Expiry:** The worker marks un-converted quotations past `validUntil` as `EXPIRED`.

Run manually via `npm run contracts:worker` inside `backend/`.

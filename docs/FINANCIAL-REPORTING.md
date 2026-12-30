# Financial Reporting

## Separated Accounting Views

`GET /api/v1/platform/reports/revenue` explicitly separates four distinct figures (all stored and returned in integer paise):

1. **Contract Value** — sum of `final_payable_paise` across non-draft, non-terminated contracts.
2. **Total Invoiced** — sum of immutable issued invoices (`total_payable_paise`, plus `total_tax_invoiced_paise`).
3. **Net Collected** — sum of verified payments minus processed refunds.
4. **Outstanding Balance** — `max(0, (Contract Value - Credit Notes) - Net Collected)`.

Pending unverified payments are reported separately as `pendingVerificationCount` / `pendingVerificationPaise` and are **not** included in collected cash.

## Reports & CSV Export

- `GET /api/v1/platform/reports/revenue[?format=csv]` — summary metrics, status breakdowns, and monthly verified cash collections.
- `GET /api/v1/platform/reports/outstanding[?format=csv]` — contracts with positive remaining balance.
- `GET /api/v1/platform/reports/payments[?format=csv]` — full payment ledger.

CSV cells neutralize spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`).

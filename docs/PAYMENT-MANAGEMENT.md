# Payment Management

## Supported Methods

- **Manual:** `UPI`, `BANK_TRANSFER`, `CASH`, `CHEQUE`, `NEFT`, `RTGS`, `IMPS`.
- **Online:** `RAZORPAY_ONLINE` (one-time Orders only — no recurring subscriptions or auto-debit).

## Installments, Balances & Verification

All records in `payments` are immutable transactions linked to contracts via `payment_allocations`. Clinic Admins submitting payment proof always create rows in `PENDING_VERIFICATION` status (enforced both in service code and PostgreSQL RLS `WITH CHECK`).

Authorized Super Admins explicitly verify or reject payments:
- **Verify:** transitions to `VERIFIED`, inserts `payment_verifications`, allocates funds to the contract, and generates an immutable `MC-RCP-YYYY-NNNNNN` payment receipt. Does **not** auto-activate or auto-renew the contract.
- **Reject:** transitions to `REJECTED` with a mandatory written note.
- **Refund:** validates cumulative refunds ≤ original verified payment amount and transitions payment to `PARTIALLY_REFUNDED` or `REFUNDED`.

Contract balance computes `netPayable = max(0, finalPayable - creditNotes)`, `netCollected = max(0, verifiedPaid - refunded)`, `outstanding = max(0, netPayable - netCollected)`, and `overpayment = max(0, netCollected - netPayable)`.

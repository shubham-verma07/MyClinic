# Invoices, Payment Receipts, Credit Notes & GST

## Tax Calculation Rules

Tax configuration is stored dynamically in `tax_configurations` (no hardcoded tax rates). `calculateGstPaise()` performs exact integer half-up rounding in paise:
- `taxablePaise = subtotalPaise - discountPaise`
- `taxAmountPaise = floor((taxablePaise * rateBps + 5000) / 10000)`
- If `sellerStateCode === placeOfSupplyStateCode`: intra-state split into `cgstPaise` and `sgstPaise` (`igstPaise = 0`).
- Otherwise: inter-state `igstPaise = taxAmountPaise` (`cgstPaise = sgstPaise = 0`).

> **Statutory Disclaimer:** Tax configurations, GSTIN details, HSN/SAC codes, and invoice presentations must be reviewed and approved by a qualified Chartered Accountant before production tax filing.

## Document Immutability & PDFs

- Invoice numbers (`MC-INV-YYYY-NNNNNN`) and receipt numbers (`MC-RCP-YYYY-NNNNNN`) are protected by PostgreSQL `BEFORE UPDATE` triggers (`invoices_protect_number`, `payment_receipts_protect_number`).
- Receipts are generated **strictly after payment verification** (never for unverified proofs).
- Credit notes (`MC-CRN-YYYY-NNNNNN`) validate cumulative credits against the referenced invoice total (`409 CREDIT_EXCEEDS_INVOICE`).
- PDFs are rendered server-side via `pdfkit` and served with `Content-Type: application/pdf`, `Content-Disposition: attachment`, and `X-Content-Type-Options: nosniff`.

# Contract Management

## Lifecycle States

`DRAFT → PENDING_APPROVAL → APPROVED → ACTIVE → EXPIRING_SOON → EXPIRED → RENEWAL_PENDING → RENEWED`, plus manual `SUSPENDED` and `TERMINATED` states. Invalid transitions return `409 INVALID_CONTRACT_TRANSITION`.

## Immutable Contract Numbers

Generated atomically in PostgreSQL via `contract_sequences` using format `MC-CON-YYYY-NNNNNN`. A database `BEFORE UPDATE` trigger (`clinic_contracts_protect_number`) rejects any attempt to modify `contract_number`.

## Document Uploads

Supports `SIGNED_CONTRACT`, `PAYMENT_PROOF`, `RENEWAL_DOC`, and `OTHER` up to 5 MB. File signatures are checked via magic bytes (`PDF`, `PNG`, `JPEG`, `WebP`) and hashed with SHA-256. Clinic Admins may only upload `PAYMENT_PROOF` and `RENEWAL_DOC`.

## API Endpoints

- `GET/POST /api/v1/platform/contracts`
- `GET/PATCH /api/v1/platform/contracts/:id`
- `POST /api/v1/platform/contracts/:id/{approve,activate,suspend,terminate,renew}`
- `GET /api/v1/platform/contracts/:id/pdf`
- `POST /api/v1/platform/contracts/:id/documents`
- `GET /api/v1/platform/contract-documents/:docId`
- `GET /api/v1/clinic/contract`, `GET /api/v1/clinic/contract/history`, `GET /api/v1/clinic/contract/:id/pdf`
- `POST /api/v1/clinic/contract/renewal-request`, `POST /api/v1/clinic/contract/documents`, `GET /api/v1/clinic/contract-documents/:docId`

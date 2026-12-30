# Annual Service Pricing & Quotations

## Dynamic Service Packages

Pricing is stored in `service_packages` and `service_package_features` (no hardcoded clinic-specific prices). Packages configure base annual fee (integer paise), included doctors, branches, staff, appointments, messages, storage MB, WhatsApp add-on fee, Google Calendar add-on fee, and custom feature rows.

Supported pricing types on contracts: `STANDARD`, `CUSTOM`, `NEGOTIATED`, `DISCOUNTED`, `ENTERPRISE`.

## Quotations

Quotations follow `DRAFT → SENT → ACCEPTED → CONVERTED_TO_CONTRACT` (with `REJECTED` and `EXPIRED` terminals). Only `ACCEPTED` quotations can convert into a `DRAFT` contract. Conversion preserves the quoted pricing snapshot and never auto-activates the contract or license.

## Endpoints

- `GET/POST /api/v1/platform/service-packages`
- `GET/PUT /api/v1/platform/tax-config`
- `PUT /api/v1/platform/billing-profile`
- `GET/POST /api/v1/platform/quotations`
- `GET /api/v1/platform/quotations/:id`
- `PATCH /api/v1/platform/quotations/:id/status`
- `POST /api/v1/platform/quotations/:id/convert`

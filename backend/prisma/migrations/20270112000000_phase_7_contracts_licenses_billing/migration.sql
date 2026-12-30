-- MyClinic SaaS — Phase 7: Annual Contract, License & Service Management System
-- Strictly additive & backward-compatible migration.
-- Monetary values stored as BIGINT integer minor units (paise for INR).
-- NO recurring subscriptions, NO automatic debit, NO automatic license suspension.

-- 1. Enums ---------------------------------------------------------------------
CREATE TYPE "ContractStatus" AS ENUM (
  'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'ACTIVE', 'EXPIRING_SOON',
  'EXPIRED', 'SUSPENDED', 'TERMINATED', 'RENEWAL_PENDING', 'RENEWED'
);

CREATE TYPE "QuotationStatus" AS ENUM (
  'DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CONVERTED_TO_CONTRACT'
);

CREATE TYPE "RenewalRequestStatus" AS ENUM (
  'PENDING', 'QUOTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED'
);

CREATE TYPE "LicenseStatus" AS ENUM (
  'CREATED', 'PENDING_ACTIVATION', 'ACTIVE', 'EXPIRING_SOON',
  'SUSPENDED', 'EXPIRED', 'REVOKED'
);

CREATE TYPE "PaymentChannel" AS ENUM ('MANUAL', 'RAZORPAY');

CREATE TYPE "PaymentMethod" AS ENUM (
  'UPI', 'BANK_TRANSFER', 'CASH', 'CHEQUE', 'NEFT', 'RTGS', 'IMPS', 'RAZORPAY_ONLINE'
);

CREATE TYPE "PaymentStatus" AS ENUM (
  'SUBMITTED', 'PENDING_VERIFICATION', 'VERIFIED', 'REJECTED', 'REFUNDED', 'PARTIALLY_REFUNDED'
);

CREATE TYPE "InvoiceKind" AS ENUM ('ANNUAL_SERVICE', 'CONTRACT', 'ADDITIONAL_SERVICE', 'RENEWAL');
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID');
CREATE TYPE "RefundStatus" AS ENUM ('PENDING', 'PROCESSED', 'FAILED', 'CANCELLED');
CREATE TYPE "ContractDocKind" AS ENUM ('SIGNED_CONTRACT', 'PAYMENT_PROOF', 'RENEWAL_DOC', 'OTHER');

-- 2. Platform-wide pricing, tax, billing profiles & atomic sequences -----------
CREATE TABLE "service_packages" (
  "id" UUID NOT NULL,
  "code" VARCHAR(50) NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "description" VARCHAR(500),
  "pricing_tier" VARCHAR(24) NOT NULL DEFAULT 'STANDARD',
  "currency" CHAR(3) NOT NULL DEFAULT 'INR',
  "base_annual_fee_paise" BIGINT NOT NULL CHECK ("base_annual_fee_paise" >= 0),
  "included_doctors" INTEGER,
  "included_branches" INTEGER,
  "included_staff" INTEGER,
  "included_appointments" INTEGER,
  "included_messages" INTEGER,
  "included_storage_mb" INTEGER,
  "whatsapp_addon_fee_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("whatsapp_addon_fee_paise" >= 0),
  "calendar_addon_fee_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("calendar_addon_fee_paise" >= 0),
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "service_packages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "service_packages_code_key" UNIQUE ("code")
);

CREATE TABLE "service_package_features" (
  "id" UUID NOT NULL,
  "package_id" UUID NOT NULL,
  "feature_key" VARCHAR(64) NOT NULL,
  "feature_label" VARCHAR(120) NOT NULL,
  "is_enabled" BOOLEAN NOT NULL DEFAULT true,
  "limit_value" INTEGER,
  "addon_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("addon_paise" >= 0),
  CONSTRAINT "service_package_features_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "service_package_features_pkg_fkey"
    FOREIGN KEY ("package_id") REFERENCES "service_packages"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "service_package_features_pkg_key_key" UNIQUE ("package_id", "feature_key")
);

CREATE TABLE "tax_configurations" (
  "id" UUID NOT NULL,
  "code" VARCHAR(40) NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "gst_enabled" BOOLEAN NOT NULL DEFAULT true,
  "rate_bps" INTEGER NOT NULL DEFAULT 1800 CHECK ("rate_bps" BETWEEN 0 AND 10000),
  "seller_state" VARCHAR(80) NOT NULL,
  "seller_state_code" CHAR(2) NOT NULL,
  "hsn_sac_code" VARCHAR(16),
  "is_default" BOOLEAN NOT NULL DEFAULT false,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tax_configurations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tax_configurations_code_key" UNIQUE ("code")
);

CREATE TABLE "billing_profiles" (
  "id" UUID NOT NULL,
  "owner_clinic_id" UUID,
  "legal_business_name" VARCHAR(180) NOT NULL,
  "gstin" VARCHAR(20),
  "billing_address" VARCHAR(500) NOT NULL,
  "state" VARCHAR(80) NOT NULL,
  "state_code" CHAR(2) NOT NULL,
  "email" VARCHAR(254),
  "phone" VARCHAR(24),
  "bank_details" VARCHAR(500),
  "invoice_prefix" VARCHAR(16) NOT NULL DEFAULT 'MC-INV',
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "billing_profiles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_profiles_owner_clinic_id_key" UNIQUE ("owner_clinic_id")
);
CREATE UNIQUE INDEX "billing_profiles_platform_singleton_key" ON "billing_profiles" ((true)) WHERE "owner_clinic_id" IS NULL;

CREATE TABLE "contract_sequences" (
  "seq_key" VARCHAR(32) NOT NULL,
  "last_value" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "contract_sequences_pkey" PRIMARY KEY ("seq_key")
);

-- 3. Contracts & Quotations ----------------------------------------------------
CREATE TABLE "clinic_contracts" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "contract_number" VARCHAR(32) NOT NULL,
  "package_id" UUID,
  "previous_contract_id" UUID,
  "quotation_id" UUID,
  "clinic_legal_name" VARCHAR(180) NOT NULL,
  "clinic_address" VARCHAR(500) NOT NULL,
  "clinic_gstin" VARCHAR(20),
  "place_of_supply_state" VARCHAR(80) NOT NULL DEFAULT 'Maharashtra',
  "place_of_supply_state_code" CHAR(2) NOT NULL DEFAULT '27',
  "authorized_representative" VARCHAR(160) NOT NULL,
  "contact_email" VARCHAR(254) NOT NULL,
  "contact_phone" VARCHAR(24) NOT NULL,
  "start_date" DATE NOT NULL,
  "end_date" DATE NOT NULL,
  "duration_months" INTEGER NOT NULL DEFAULT 12 CHECK ("duration_months" BETWEEN 1 AND 120),
  "currency" CHAR(3) NOT NULL DEFAULT 'INR',
  "subtotal_paise" BIGINT NOT NULL CHECK ("subtotal_paise" >= 0),
  "discount_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("discount_paise" >= 0),
  "taxable_paise" BIGINT NOT NULL CHECK ("taxable_paise" >= 0),
  "tax_rate_bps" INTEGER NOT NULL DEFAULT 0 CHECK ("tax_rate_bps" BETWEEN 0 AND 10000),
  "cgst_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("cgst_paise" >= 0),
  "sgst_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("sgst_paise" >= 0),
  "igst_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("igst_paise" >= 0),
  "tax_amount_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("tax_amount_paise" >= 0),
  "final_payable_paise" BIGINT NOT NULL CHECK ("final_payable_paise" >= 0),
  "payment_terms" VARCHAR(500),
  "status" "ContractStatus" NOT NULL DEFAULT 'DRAFT',
  "pricing_type" VARCHAR(24) NOT NULL DEFAULT 'STANDARD',
  "license_reference" VARCHAR(40),
  "signed_document_id" UUID,
  "internal_notes" VARCHAR(2000),
  "approved_by" UUID,
  "approved_at" TIMESTAMPTZ(3),
  "activated_by" UUID,
  "activated_at" TIMESTAMPTZ(3),
  "suspended_by" UUID,
  "suspended_at" TIMESTAMPTZ(3),
  "suspension_reason" VARCHAR(500),
  "terminated_by" UUID,
  "terminated_at" TIMESTAMPTZ(3),
  "termination_reason" VARCHAR(500),
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "clinic_contracts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "clinic_contracts_contract_number_key" UNIQUE ("contract_number"),
  CONSTRAINT "clinic_contracts_quotation_id_key" UNIQUE ("quotation_id"),
  CONSTRAINT "clinic_contracts_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "clinic_contracts_dates_check" CHECK ("end_date" >= "start_date"),
  CONSTRAINT "clinic_contracts_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "clinic_contracts_pkg_fkey"
    FOREIGN KEY ("package_id") REFERENCES "service_packages"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "clinic_contracts_tenant_status_idx" ON "clinic_contracts"("tenant_id", "status");
CREATE INDEX "clinic_contracts_status_end_idx" ON "clinic_contracts"("status", "end_date");

CREATE TABLE "contract_items" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "description" VARCHAR(200) NOT NULL,
  "item_kind" VARCHAR(32) NOT NULL DEFAULT 'BASE_SERVICE',
  "quantity" INTEGER NOT NULL DEFAULT 1 CHECK ("quantity" >= 1),
  "unit_price_paise" BIGINT NOT NULL CHECK ("unit_price_paise" >= 0),
  "total_paise" BIGINT NOT NULL CHECK ("total_paise" >= 0),
  CONSTRAINT "contract_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "contract_items_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "contract_items_tenant_contract_fkey"
    FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "clinic_contracts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "contract_items_tenant_contract_idx" ON "contract_items"("tenant_id", "contract_id");

CREATE TABLE "contract_history" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "from_status" "ContractStatus",
  "to_status" "ContractStatus" NOT NULL,
  "action" VARCHAR(64) NOT NULL,
  "dedupe_key" VARCHAR(160),
  "actor_id" UUID,
  "actor_name" VARCHAR(160),
  "reason" VARCHAR(500),
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contract_history_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "contract_history_dedupe_key_key" UNIQUE ("dedupe_key"),
  CONSTRAINT "contract_history_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "contract_history_tenant_contract_fkey"
    FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "clinic_contracts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "contract_history_tenant_contract_created_idx" ON "contract_history"("tenant_id", "contract_id", "created_at" DESC);

CREATE TABLE "contract_documents" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID,
  "kind" "ContractDocKind" NOT NULL DEFAULT 'OTHER',
  "file_name" VARCHAR(180) NOT NULL,
  "mime_type" VARCHAR(80) NOT NULL,
  "size_bytes" INTEGER NOT NULL CHECK ("size_bytes" BETWEEN 1 AND 5242880),
  "sha256" CHAR(64) NOT NULL,
  "content" BYTEA NOT NULL,
  "uploaded_by" UUID,
  "uploaded_role" VARCHAR(24) NOT NULL DEFAULT 'SUPER_ADMIN',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contract_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "contract_documents_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "contract_documents_tenant_contract_fkey"
    FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "clinic_contracts"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "contract_documents_tenant_contract_idx" ON "contract_documents"("tenant_id", "contract_id");

CREATE TABLE "contract_quotations" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "quotation_number" VARCHAR(32) NOT NULL,
  "package_id" UUID,
  "contract_id" UUID,
  "clinic_legal_name" VARCHAR(180) NOT NULL,
  "place_of_supply_state_code" CHAR(2) NOT NULL DEFAULT '27',
  "duration_months" INTEGER NOT NULL DEFAULT 12 CHECK ("duration_months" BETWEEN 1 AND 120),
  "currency" CHAR(3) NOT NULL DEFAULT 'INR',
  "base_price_paise" BIGINT NOT NULL CHECK ("base_price_paise" >= 0),
  "addon_total_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("addon_total_paise" >= 0),
  "discount_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("discount_paise" >= 0),
  "taxable_paise" BIGINT NOT NULL CHECK ("taxable_paise" >= 0),
  "tax_rate_bps" INTEGER NOT NULL DEFAULT 0 CHECK ("tax_rate_bps" BETWEEN 0 AND 10000),
  "tax_amount_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("tax_amount_paise" >= 0),
  "total_paise" BIGINT NOT NULL CHECK ("total_paise" >= 0),
  "valid_until" DATE NOT NULL,
  "terms" VARCHAR(2000),
  "status" "QuotationStatus" NOT NULL DEFAULT 'DRAFT',
  "sent_at" TIMESTAMPTZ(3),
  "accepted_at" TIMESTAMPTZ(3),
  "rejected_at" TIMESTAMPTZ(3),
  "converted_at" TIMESTAMPTZ(3),
  "snapshot" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contract_quotations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "contract_quotations_quotation_number_key" UNIQUE ("quotation_number"),
  CONSTRAINT "contract_quotations_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "contract_quotations_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "contract_quotations_pkg_fkey"
    FOREIGN KEY ("package_id") REFERENCES "service_packages"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "contract_quotations_tenant_status_idx" ON "contract_quotations"("tenant_id", "status");

CREATE TABLE "quotation_items" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "quotation_id" UUID NOT NULL,
  "description" VARCHAR(200) NOT NULL,
  "item_kind" VARCHAR(32) NOT NULL DEFAULT 'BASE_SERVICE',
  "quantity" INTEGER NOT NULL DEFAULT 1 CHECK ("quantity" >= 1),
  "unit_price_paise" BIGINT NOT NULL CHECK ("unit_price_paise" >= 0),
  "total_paise" BIGINT NOT NULL CHECK ("total_paise" >= 0),
  CONSTRAINT "quotation_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "quotation_items_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "quotation_items_tenant_qtn_fkey"
    FOREIGN KEY ("tenant_id", "quotation_id") REFERENCES "contract_quotations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "quotation_items_tenant_qtn_idx" ON "quotation_items"("tenant_id", "quotation_id");

CREATE TABLE "contract_renewal_requests" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "requested_by" UUID,
  "requested_duration_m" INTEGER NOT NULL DEFAULT 12 CHECK ("requested_duration_m" BETWEEN 1 AND 120),
  "notes" VARCHAR(1000),
  "document_id" UUID,
  "quotation_id" UUID,
  "renewed_contract_id" UUID,
  "status" "RenewalRequestStatus" NOT NULL DEFAULT 'PENDING',
  "reviewed_by" UUID,
  "reviewed_at" TIMESTAMPTZ(3),
  "review_note" VARCHAR(500),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contract_renewal_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "contract_renewal_requests_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "contract_renewal_requests_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "contract_renewal_requests_tenant_contract_fkey"
    FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "clinic_contracts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "contract_renewal_requests_tenant_status_idx" ON "contract_renewal_requests"("tenant_id", "status");

-- 4. Licenses & Entitlements ---------------------------------------------------
CREATE TABLE "clinic_licenses" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "license_reference" VARCHAR(40) NOT NULL,
  "license_type" VARCHAR(32) NOT NULL DEFAULT 'ANNUAL',
  "activation_date" TIMESTAMPTZ(3),
  "valid_from" DATE NOT NULL,
  "valid_until" DATE NOT NULL,
  "doctor_limit" INTEGER,
  "branch_limit" INTEGER,
  "staff_limit" INTEGER,
  "storage_limit_mb" INTEGER,
  "message_allowance" INTEGER,
  "appointment_limit" INTEGER,
  "status" "LicenseStatus" NOT NULL DEFAULT 'CREATED',
  "suspended_by" UUID,
  "suspended_at" TIMESTAMPTZ(3),
  "suspension_reason" VARCHAR(500),
  "reactivated_by" UUID,
  "reactivated_at" TIMESTAMPTZ(3),
  "reactivation_reason" VARCHAR(500),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "clinic_licenses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "clinic_licenses_contract_id_key" UNIQUE ("contract_id"),
  CONSTRAINT "clinic_licenses_license_reference_key" UNIQUE ("license_reference"),
  CONSTRAINT "clinic_licenses_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "clinic_licenses_tenant_id_contract_id_key" UNIQUE ("tenant_id", "contract_id"),
  CONSTRAINT "clinic_licenses_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "clinic_licenses_tenant_contract_fkey"
    FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "clinic_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "clinic_licenses_tenant_status_idx" ON "clinic_licenses"("tenant_id", "status");

CREATE TABLE "license_entitlements" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "license_id" UUID NOT NULL,
  "feature_key" VARCHAR(64) NOT NULL,
  "is_enabled" BOOLEAN NOT NULL DEFAULT true,
  "limit_value" INTEGER,
  CONSTRAINT "license_entitlements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "license_entitlements_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "license_entitlements_tenant_lic_feat_key" UNIQUE ("tenant_id", "license_id", "feature_key"),
  CONSTRAINT "license_entitlements_tenant_lic_fkey"
    FOREIGN KEY ("tenant_id", "license_id") REFERENCES "clinic_licenses"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "license_history" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "license_id" UUID NOT NULL,
  "from_status" "LicenseStatus",
  "to_status" "LicenseStatus" NOT NULL,
  "action" VARCHAR(64) NOT NULL,
  "actor_id" UUID,
  "actor_name" VARCHAR(160),
  "reason" VARCHAR(500),
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "license_history_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "license_history_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "license_history_tenant_lic_fkey"
    FOREIGN KEY ("tenant_id", "license_id") REFERENCES "clinic_licenses"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "license_history_tenant_lic_created_idx" ON "license_history"("tenant_id", "license_id", "created_at" DESC);

-- 5. Payments, Verifications, Invoices, Receipts, Credit Notes & Refunds -------
CREATE TABLE "payments" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "channel" "PaymentChannel" NOT NULL DEFAULT 'MANUAL',
  "method" "PaymentMethod" NOT NULL,
  "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
  "amount_paise" BIGINT NOT NULL CHECK ("amount_paise" > 0),
  "currency" CHAR(3) NOT NULL DEFAULT 'INR',
  "payment_date" DATE NOT NULL,
  "transaction_reference" VARCHAR(120),
  "bank_reference" VARCHAR(120),
  "utr_number" VARCHAR(64),
  "cheque_reference" VARCHAR(64),
  "proof_document_id" UUID,
  "razorpay_order_id" VARCHAR(80),
  "razorpay_payment_id" VARCHAR(80),
  "idempotency_key" VARCHAR(160),
  "recorded_by" UUID,
  "recorded_role" VARCHAR(24) NOT NULL DEFAULT 'SUPER_ADMIN',
  "notes" VARCHAR(1000),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payments_razorpay_order_id_key" UNIQUE ("razorpay_order_id"),
  CONSTRAINT "payments_razorpay_payment_id_key" UNIQUE ("razorpay_payment_id"),
  CONSTRAINT "payments_idempotency_key_key" UNIQUE ("idempotency_key"),
  CONSTRAINT "payments_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "payments_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payments_tenant_contract_fkey"
    FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "clinic_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "payments_tenant_contract_status_idx" ON "payments"("tenant_id", "contract_id", "status");
CREATE INDEX "payments_status_date_idx" ON "payments"("status", "payment_date");

CREATE TABLE "invoices" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "invoice_number" VARCHAR(32) NOT NULL,
  "kind" "InvoiceKind" NOT NULL DEFAULT 'ANNUAL_SERVICE',
  "status" "InvoiceStatus" NOT NULL DEFAULT 'ISSUED',
  "invoice_date" DATE NOT NULL,
  "service_period_start" DATE NOT NULL,
  "service_period_end" DATE NOT NULL,
  "clinic_legal_name" VARCHAR(180) NOT NULL,
  "billing_address" VARCHAR(500) NOT NULL,
  "gstin" VARCHAR(20),
  "seller_name" VARCHAR(180) NOT NULL,
  "seller_gstin" VARCHAR(20),
  "seller_state_code" CHAR(2) NOT NULL DEFAULT '27',
  "place_of_supply_state_code" CHAR(2) NOT NULL DEFAULT '27',
  "currency" CHAR(3) NOT NULL DEFAULT 'INR',
  "subtotal_paise" BIGINT NOT NULL CHECK ("subtotal_paise" >= 0),
  "discount_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("discount_paise" >= 0),
  "taxable_paise" BIGINT NOT NULL CHECK ("taxable_paise" >= 0),
  "tax_rate_bps" INTEGER NOT NULL DEFAULT 0 CHECK ("tax_rate_bps" BETWEEN 0 AND 10000),
  "cgst_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("cgst_paise" >= 0),
  "sgst_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("sgst_paise" >= 0),
  "igst_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("igst_paise" >= 0),
  "tax_amount_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("tax_amount_paise" >= 0),
  "total_payable_paise" BIGINT NOT NULL CHECK ("total_payable_paise" >= 0),
  "snapshot" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_by" UUID,
  CONSTRAINT "invoices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "invoices_invoice_number_key" UNIQUE ("invoice_number"),
  CONSTRAINT "invoices_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "invoices_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "invoices_tenant_contract_fkey"
    FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "clinic_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "invoices_tenant_contract_idx" ON "invoices"("tenant_id", "contract_id");

CREATE TABLE "invoice_items" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "invoice_id" UUID NOT NULL,
  "description" VARCHAR(200) NOT NULL,
  "hsn_sac_code" VARCHAR(16),
  "quantity" INTEGER NOT NULL DEFAULT 1 CHECK ("quantity" >= 1),
  "unit_price_paise" BIGINT NOT NULL CHECK ("unit_price_paise" >= 0),
  "total_paise" BIGINT NOT NULL CHECK ("total_paise" >= 0),
  CONSTRAINT "invoice_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "invoice_items_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "invoice_items_tenant_inv_fkey"
    FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "invoices"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "invoice_items_tenant_inv_idx" ON "invoice_items"("tenant_id", "invoice_id");

CREATE TABLE "payment_allocations" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "payment_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "invoice_id" UUID,
  "amount_paise" BIGINT NOT NULL CHECK ("amount_paise" > 0),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_allocations_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "payment_allocations_tenant_pmt_fkey"
    FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_allocations_tenant_contract_fkey"
    FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "clinic_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_allocations_tenant_inv_fkey"
    FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "invoices"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "payment_allocations_tenant_contract_idx" ON "payment_allocations"("tenant_id", "contract_id");

CREATE TABLE "payment_verifications" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "payment_id" UUID NOT NULL,
  "decision" "PaymentStatus" NOT NULL,
  "verified_by" UUID NOT NULL,
  "verifier_name" VARCHAR(160),
  "notes" VARCHAR(500),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payment_verifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_verifications_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "payment_verifications_tenant_pmt_fkey"
    FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "payments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "payment_verifications_tenant_pmt_idx" ON "payment_verifications"("tenant_id", "payment_id");

CREATE TABLE "payment_webhook_events" (
  "id" UUID NOT NULL,
  "provider" VARCHAR(24) NOT NULL DEFAULT 'RAZORPAY',
  "provider_event_id" VARCHAR(120) NOT NULL,
  "event_type" VARCHAR(80) NOT NULL,
  "order_id" VARCHAR(80),
  "payment_id" VARCHAR(80),
  "resolved_tenant_id" UUID,
  "signature_valid" BOOLEAN NOT NULL DEFAULT false,
  "processed" BOOLEAN NOT NULL DEFAULT false,
  "payload" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payment_webhook_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_webhook_events_provider_event_id_key" UNIQUE ("provider_event_id")
);

CREATE TABLE "payment_receipts" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "payment_id" UUID NOT NULL,
  "receipt_number" VARCHAR(32) NOT NULL,
  "clinic_legal_name" VARCHAR(180) NOT NULL,
  "contract_number" VARCHAR(32) NOT NULL,
  "amount_received_paise" BIGINT NOT NULL CHECK ("amount_received_paise" > 0),
  "remaining_balance_paise" BIGINT NOT NULL CHECK ("remaining_balance_paise" >= 0),
  "payment_method" "PaymentMethod" NOT NULL,
  "transaction_reference" VARCHAR(120),
  "payment_date" DATE NOT NULL,
  "received_by" VARCHAR(160),
  "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payment_receipts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_receipts_payment_id_key" UNIQUE ("payment_id"),
  CONSTRAINT "payment_receipts_receipt_number_key" UNIQUE ("receipt_number"),
  CONSTRAINT "payment_receipts_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "payment_receipts_tenant_id_payment_id_key" UNIQUE ("tenant_id", "payment_id"),
  CONSTRAINT "payment_receipts_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_receipts_tenant_contract_fkey"
    FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "clinic_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_receipts_tenant_pmt_fkey"
    FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "payment_receipts_tenant_contract_idx" ON "payment_receipts"("tenant_id", "contract_id");

CREATE TABLE "credit_notes" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "invoice_id" UUID,
  "credit_note_number" VARCHAR(32) NOT NULL,
  "amount_paise" BIGINT NOT NULL CHECK ("amount_paise" > 0),
  "tax_amount_paise" BIGINT NOT NULL DEFAULT 0 CHECK ("tax_amount_paise" >= 0),
  "reason" VARCHAR(500) NOT NULL,
  "issued_by" UUID,
  "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "credit_notes_credit_note_number_key" UNIQUE ("credit_note_number"),
  CONSTRAINT "credit_notes_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "credit_notes_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "credit_notes_tenant_contract_fkey"
    FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "clinic_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "credit_notes_tenant_inv_fkey"
    FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "invoices"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "credit_notes_tenant_contract_idx" ON "credit_notes"("tenant_id", "contract_id");

CREATE TABLE "refunds" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "payment_id" UUID NOT NULL,
  "amount_paise" BIGINT NOT NULL CHECK ("amount_paise" > 0),
  "reason" VARCHAR(500) NOT NULL,
  "status" "RefundStatus" NOT NULL DEFAULT 'PENDING',
  "provider_refund_id" VARCHAR(80),
  "approved_by" UUID,
  "processed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "refunds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "refunds_tenant_id_id_key" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "refunds_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "refunds_tenant_contract_fkey"
    FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "clinic_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "refunds_tenant_pmt_fkey"
    FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "refunds_tenant_pmt_idx" ON "refunds"("tenant_id", "payment_id");

-- 6. Immutable Audit Logs ------------------------------------------------------
CREATE TABLE "contract_audit_logs" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID,
  "action" VARCHAR(80) NOT NULL,
  "actor_id" UUID,
  "actor_name" VARCHAR(160),
  "actor_role" VARCHAR(24) NOT NULL DEFAULT 'SUPER_ADMIN',
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contract_audit_logs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "contract_audit_logs_tenant_id_id_key" UNIQUE ("tenant_id", "id")
);
CREATE INDEX "contract_audit_logs_tenant_created_idx" ON "contract_audit_logs"("tenant_id", "created_at" DESC);

CREATE TABLE "financial_audit_logs" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "entity_type" VARCHAR(40) NOT NULL,
  "entity_id" UUID NOT NULL,
  "action" VARCHAR(80) NOT NULL,
  "amount_paise" BIGINT,
  "actor_id" UUID,
  "actor_name" VARCHAR(160),
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "financial_audit_logs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "financial_audit_logs_tenant_id_id_key" UNIQUE ("tenant_id", "id")
);
CREATE INDEX "financial_audit_logs_tenant_created_idx" ON "financial_audit_logs"("tenant_id", "created_at" DESC);

-- 7. Privileges ----------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  service_packages, service_package_features, tax_configurations, billing_profiles,
  contract_sequences, clinic_contracts, contract_items, contract_history,
  contract_documents, contract_quotations, quotation_items, contract_renewal_requests,
  clinic_licenses, license_entitlements, license_history,
  payments, payment_allocations, payment_verifications, payment_webhook_events,
  invoices, invoice_items, payment_receipts, credit_notes, refunds,
  contract_audit_logs, financial_audit_logs
TO clinic_app;

-- Platform catalog/sequence/config tables (strictly FORCE RLS; no tenant_id column)
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'service_packages', 'service_package_features', 'tax_configurations'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT USING (app.scope() IN (''tenant'', ''platform''))',
      tbl || '_read', tbl
    );
    EXECUTE format(
      'CREATE POLICY %I ON public.%I USING (app.scope() = ''platform'') WITH CHECK (app.scope() = ''platform'')',
      tbl || '_platform', tbl
    );
  END LOOP;
END $$;

ALTER TABLE public.billing_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY billing_profiles_tenant_select ON public.billing_profiles FOR SELECT
  USING (app.scope() = 'tenant' AND (owner_clinic_id IS NULL OR owner_clinic_id = app.tenant_id()));
CREATE POLICY billing_profiles_platform ON public.billing_profiles
  USING (app.scope() = 'platform') WITH CHECK (app.scope() = 'platform');

ALTER TABLE public.contract_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_sequences FORCE ROW LEVEL SECURITY;
CREATE POLICY contract_sequences_platform ON public.contract_sequences
  USING (app.scope() = 'platform') WITH CHECK (app.scope() = 'platform');

-- 8. Forced Row-Level Security (PostgreSQL enforces platform vs tenant boundaries)
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'clinic_contracts', 'contract_items', 'contract_history',
    'contract_quotations', 'quotation_items',
    'clinic_licenses', 'license_entitlements', 'license_history',
    'payment_allocations', 'payment_verifications',
    'invoices', 'invoice_items', 'payment_receipts', 'credit_notes', 'refunds',
    'contract_audit_logs', 'financial_audit_logs'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT USING (app.scope() = ''tenant'' AND tenant_id = app.tenant_id())',
      tbl || '_tenant_select', tbl
    );
    EXECUTE format(
      'CREATE POLICY %I ON public.%I USING (app.scope() = ''platform'') WITH CHECK (app.scope() = ''platform'')',
      tbl || '_platform', tbl
    );
  END LOOP;
END $$;

-- Tables permitting narrow tenant INSERT (never tenant UPDATE/DELETE of financial truth!)
ALTER TABLE public.contract_renewal_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_renewal_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY contract_renewal_requests_tenant_select ON public.contract_renewal_requests FOR SELECT
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id());
CREATE POLICY contract_renewal_requests_tenant_insert ON public.contract_renewal_requests FOR INSERT
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id() AND status = 'PENDING');
CREATE POLICY contract_renewal_requests_platform ON public.contract_renewal_requests
  USING (app.scope() = 'platform') WITH CHECK (app.scope() = 'platform');

ALTER TABLE public.contract_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY contract_documents_tenant_select ON public.contract_documents FOR SELECT
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id());
CREATE POLICY contract_documents_tenant_insert ON public.contract_documents FOR INSERT
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id() AND kind IN ('PAYMENT_PROOF', 'RENEWAL_DOC'));
CREATE POLICY contract_documents_platform ON public.contract_documents
  USING (app.scope() = 'platform') WITH CHECK (app.scope() = 'platform');

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments FORCE ROW LEVEL SECURITY;
CREATE POLICY payments_tenant_select ON public.payments FOR SELECT
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id());
CREATE POLICY payments_tenant_insert ON public.payments FOR INSERT
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id() AND status IN ('SUBMITTED', 'PENDING_VERIFICATION'));
CREATE POLICY payments_platform ON public.payments
  USING (app.scope() = 'platform') WITH CHECK (app.scope() = 'platform');

-- Platform webhook idempotency ledger (accessible in auth/platform scopes only)
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_events FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_webhook_events_scope ON public.payment_webhook_events
  USING (app.scope() IN ('platform', 'auth')) WITH CHECK (app.scope() IN ('platform', 'auth'));

-- 9. Immutability guards for human-readable contract/invoice/receipt/credit note numbers
CREATE FUNCTION app.protect_immutable_number() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.id <> OLD.id THEN
      RAISE EXCEPTION 'id is immutable';
    END IF;
    RETURN NEW;
  END;
  $$;

CREATE FUNCTION app.protect_contract_number() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.contract_number <> OLD.contract_number THEN
      RAISE EXCEPTION 'contract_number is immutable';
    END IF;
    RETURN NEW;
  END;
  $$;

CREATE TRIGGER clinic_contracts_protect_number BEFORE UPDATE ON public.clinic_contracts
  FOR EACH ROW EXECUTE FUNCTION app.protect_contract_number();

CREATE FUNCTION app.protect_invoice_number() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.invoice_number <> OLD.invoice_number THEN
      RAISE EXCEPTION 'invoice_number is immutable';
    END IF;
    RETURN NEW;
  END;
  $$;

CREATE TRIGGER invoices_protect_number BEFORE UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION app.protect_invoice_number();

CREATE FUNCTION app.protect_receipt_number() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.receipt_number <> OLD.receipt_number THEN
      RAISE EXCEPTION 'receipt_number is immutable';
    END IF;
    RETURN NEW;
  END;
  $$;

CREATE TRIGGER payment_receipts_protect_number BEFORE UPDATE ON public.payment_receipts
  FOR EACH ROW EXECUTE FUNCTION app.protect_receipt_number();

-- 10. Narrow SECURITY DEFINER lookup for unauthenticated Razorpay webhooks -----
CREATE FUNCTION app.lookup_razorpay_order(p_order_id text)
  RETURNS TABLE (
    payment_id uuid,
    tenant_id uuid,
    contract_id uuid,
    amount_paise bigint,
    status "PaymentStatus"
  )
  LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $$
    SELECT p.id, p.tenant_id, p.contract_id, p.amount_paise, p.status
    FROM public.payments p
    WHERE p.razorpay_order_id = p_order_id
    LIMIT 1;
  $$;

REVOKE ALL ON FUNCTION app.lookup_razorpay_order(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_razorpay_order(text) TO clinic_app;

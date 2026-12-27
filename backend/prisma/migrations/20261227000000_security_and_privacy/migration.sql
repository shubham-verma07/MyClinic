-- The readable patients.phone column is replaced by an encrypted one. SQL cannot encrypt with
-- the application's keys, so stop rather than drop real data. No released version had an API
-- that writes patients, therefore the table is empty everywhere.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM patients) THEN
    RAISE EXCEPTION 'patients is not empty: encrypt patients.phone before applying this migration';
  END IF;
END
$$;

-- CreateEnum
CREATE TYPE "DataKeyPurpose" AS ENUM ('ENCRYPTION', 'LOOKUP');

-- CreateEnum
CREATE TYPE "ConsentPurpose" AS ENUM ('TREATMENT', 'APPOINTMENT_MESSAGES', 'RECORD_SHARING', 'MARKETING');

-- CreateEnum
CREATE TYPE "ConsentAction" AS ENUM ('GRANTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "ConsentMethod" AS ENUM ('IN_PERSON', 'PHONE', 'WHATSAPP', 'WEB');

-- CreateEnum
CREATE TYPE "ConsentGiver" AS ENUM ('PATIENT', 'GUARDIAN');

-- CreateEnum
CREATE TYPE "ErasureStatus" AS ENUM ('REQUESTED', 'COMPLETED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PatientAccessAction" AS ENUM ('LIST', 'VIEW', 'CREATE', 'UPDATE', 'EXPORT', 'ERASE');

-- AlterEnum
ALTER TYPE "ActionTokenPurpose" ADD VALUE 'EMAIL_VERIFICATION';

-- DropIndex
DROP INDEX "patients_tenant_id_phone_idx";

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "email_verified_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "mfa_verified_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "action_tokens" ADD COLUMN     "sent_by_email" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "patients" DROP COLUMN "phone",
ADD COLUMN     "erased_at" TIMESTAMPTZ(3),
ADD COLUMN     "is_minor" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "phone_encrypted" BYTEA,
ADD COLUMN     "phone_index" CHAR(64);

-- CreateTable
CREATE TABLE "user_mfa" (
    "user_id" UUID NOT NULL,
    "secret_wrapped" BYTEA NOT NULL,
    "kek_id" VARCHAR(255) NOT NULL,
    "confirmed_at" TIMESTAMPTZ(3),
    "last_used_step" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_mfa_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "mfa_recovery_codes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "used_at" TIMESTAMPTZ(3),

    CONSTRAINT "mfa_recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_data_keys" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "purpose" "DataKeyPurpose" NOT NULL,
    "version" INTEGER NOT NULL,
    "wrapped_key" BYTEA NOT NULL,
    "kek_id" VARCHAR(255) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_data_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_secrets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "value_encrypted" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_secrets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "privacy_notices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "language" VARCHAR(10) NOT NULL,
    "version" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "privacy_notices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_records" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "purpose" "ConsentPurpose" NOT NULL,
    "action" "ConsentAction" NOT NULL,
    "notice_id" UUID,
    "method" "ConsentMethod" NOT NULL,
    "given_by" "ConsentGiver" NOT NULL,
    "guardian_name" VARCHAR(160),
    "recorded_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "erasure_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "status" "ErasureStatus" NOT NULL DEFAULT 'REQUESTED',
    "requested_by" UUID NOT NULL,
    "decided_by" UUID,
    "reason" VARCHAR(500),
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "erasure_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retention_policies" (
    "tenant_id" UUID NOT NULL,
    "patient_days" INTEGER NOT NULL,
    "auto_erase" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "retention_policies_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateTable
CREATE TABLE "patient_access_logs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "membership_id" UUID,
    "action" "PatientAccessAction" NOT NULL,
    "ip" VARCHAR(64),
    "request_id" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_access_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mfa_recovery_codes_user_id_code_hash_key" ON "mfa_recovery_codes"("user_id", "code_hash");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_data_keys_tenant_id_purpose_version_key" ON "tenant_data_keys"("tenant_id", "purpose", "version");

-- CreateIndex
CREATE UNIQUE INDEX "integration_secrets_tenant_id_provider_name_key" ON "integration_secrets"("tenant_id", "provider", "name");

-- CreateIndex
CREATE UNIQUE INDEX "privacy_notices_tenant_id_id_key" ON "privacy_notices"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "privacy_notices_tenant_id_language_version_key" ON "privacy_notices"("tenant_id", "language", "version");

-- CreateIndex
CREATE INDEX "consent_records_tenant_id_patient_id_purpose_created_at_idx" ON "consent_records"("tenant_id", "patient_id", "purpose", "created_at" DESC);

-- CreateIndex
CREATE INDEX "erasure_requests_tenant_id_status_created_at_idx" ON "erasure_requests"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "erasure_requests_tenant_id_patient_id_idx" ON "erasure_requests"("tenant_id", "patient_id");

-- CreateIndex
CREATE INDEX "patient_access_logs_tenant_id_patient_id_created_at_idx" ON "patient_access_logs"("tenant_id", "patient_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "patients_tenant_id_phone_index_idx" ON "patients"("tenant_id", "phone_index");

-- CreateIndex
CREATE INDEX "patients_tenant_id_full_name_idx" ON "patients"("tenant_id", "full_name");

-- AddForeignKey
ALTER TABLE "user_mfa" ADD CONSTRAINT "user_mfa_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mfa_recovery_codes" ADD CONSTRAINT "mfa_recovery_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_data_keys" ADD CONSTRAINT "tenant_data_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_secrets" ADD CONSTRAINT "integration_secrets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_notices" ADD CONSTRAINT "privacy_notices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_tenant_id_notice_id_fkey" FOREIGN KEY ("tenant_id", "notice_id") REFERENCES "privacy_notices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "erasure_requests" ADD CONSTRAINT "erasure_requests_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retention_policies" ADD CONSTRAINT "retention_policies_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_access_logs" ADD CONSTRAINT "patient_access_logs_tenant_id_patient_id_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Data rules ------------------------------------------------------------------

-- One active key per clinic and purpose
CREATE UNIQUE INDEX tenant_data_keys_one_active ON tenant_data_keys (tenant_id, purpose) WHERE is_active;
ALTER TABLE tenant_data_keys ADD CONSTRAINT tenant_data_keys_version_positive CHECK (version > 0);
ALTER TABLE retention_policies ADD CONSTRAINT retention_policies_days_range CHECK (patient_days BETWEEN 365 AND 36500);
ALTER TABLE patients ADD CONSTRAINT patients_phone_pair CHECK ((phone_encrypted IS NULL) = (phone_index IS NULL));
ALTER TABLE patients ADD CONSTRAINT patients_erased_has_no_phone CHECK (erased_at IS NULL OR phone_encrypted IS NULL);
ALTER TABLE consent_records ADD CONSTRAINT consent_granted_needs_notice CHECK (action = 'WITHDRAWN' OR notice_id IS NOT NULL);
-- One open request per patient
CREATE UNIQUE INDEX erasure_requests_one_open ON erasure_requests (tenant_id, patient_id) WHERE status = 'REQUESTED';

-- A clinic must not lift its own suspension or take another short name, whatever the API does.
CREATE FUNCTION app.protect_clinic_registry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF app.scope() = 'tenant' AND (NEW.status, NEW.slug, NEW.suspended_at) IS DISTINCT FROM (OLD.status, OLD.slug, OLD.suspended_at) THEN
    RAISE EXCEPTION 'clinic status and slug are managed by the platform' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER clinics_protect_registry BEFORE UPDATE ON clinics
  FOR EACH ROW EXECUTE FUNCTION app.protect_clinic_registry();

-- Privileges --------------------------------------------------------------------

GRANT UPDATE (email_verified_at) ON users TO clinic_app;
GRANT SELECT, INSERT, UPDATE ON tenant_data_keys, retention_policies, erasure_requests TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON integration_secrets, user_mfa, mfa_recovery_codes TO clinic_app;
-- Append-only
GRANT SELECT, INSERT ON privacy_notices, patient_access_logs, consent_records TO clinic_app;
-- Erasure removes the guardian's name; everything else in a consent record is fixed.
GRANT UPDATE (guardian_name) ON consent_records TO clinic_app;
-- Housekeeping of expired sign-in data
GRANT DELETE ON sessions, action_tokens TO clinic_app;

-- Row-Level Security --------------------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tenant_data_keys', 'integration_secrets', 'privacy_notices', 'consent_records',
    'erasure_requests', 'retention_policies', 'patient_access_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON public.%I
         USING (app.scope() = ''tenant'' AND tenant_id = app.tenant_id())
         WITH CHECK (app.scope() = ''tenant'' AND tenant_id = app.tenant_id())', t);
  END LOOP;

  FOREACH t IN ARRAY ARRAY['user_mfa', 'mfa_recovery_codes']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY auth_only ON public.%I USING (app.scope() = ''auth'') WITH CHECK (app.scope() = ''auth'')', t);
  END LOOP;
END
$$;

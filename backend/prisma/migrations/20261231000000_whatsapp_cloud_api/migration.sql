-- Phase 4: WhatsApp Business Cloud API integration, webhook routing helper,
-- encrypted app secret storage, and privacy-preserving message ledger.

-- CreateEnum
CREATE TYPE "WhatsappDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "WhatsappMessageType" AS ENUM ('TEMPLATE', 'TEXT', 'INTERACTIVE', 'SYSTEM');

-- CreateEnum
CREATE TYPE "WhatsappMessageStatus" AS ENUM (
  'QUEUED',
  'SENT',
  'DELIVERED',
  'READ',
  'FAILED',
  'SKIPPED_NO_CONSENT'
);

-- Extend existing whatsapp_accounts (no duplicate table created) --------------
ALTER TABLE "whatsapp_accounts"
  ADD COLUMN "app_secret_encrypted" BYTEA,
  ADD COLUMN "verify_token_hash" CHAR(64),
  ADD COLUMN "encryption_key_version" INTEGER,
  ADD COLUMN "api_version" VARCHAR(20) NOT NULL DEFAULT 'v22.0',
  ADD COLUMN "webhook_verified_at" TIMESTAMPTZ(3),
  ADD COLUMN "last_message_at" TIMESTAMPTZ(3),
  ADD COLUMN "last_error" VARCHAR(500),
  ADD COLUMN "connected_at" TIMESTAMPTZ(3),
  ADD COLUMN "disconnected_at" TIMESTAMPTZ(3);

CREATE UNIQUE INDEX "whatsapp_accounts_tenant_id_id_key"
  ON "whatsapp_accounts"("tenant_id", "id");

CREATE UNIQUE INDEX "whatsapp_accounts_verify_token_hash_key"
  ON "whatsapp_accounts"("verify_token_hash")
  WHERE "verify_token_hash" IS NOT NULL;

-- Message ledger (never stores raw patient phone numbers or clinical notes) ---
CREATE TABLE "whatsapp_messages" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "account_id" UUID NOT NULL,
  "patient_id" UUID,
  "appointment_id" UUID,
  "provider_message_id" VARCHAR(160),
  "direction" "WhatsappDirection" NOT NULL,
  "message_type" "WhatsappMessageType" NOT NULL,
  "template_name" VARCHAR(80),
  "phone_index" CHAR(64),
  "phone_last4" VARCHAR(4),
  "summary" VARCHAR(240),
  "status" "WhatsappMessageStatus" NOT NULL DEFAULT 'QUEUED',
  "error_code" VARCHAR(80),
  "error_message" VARCHAR(500),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "whatsapp_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "whatsapp_messages_tenant_id_account_id_fkey"
    FOREIGN KEY ("tenant_id", "account_id")
    REFERENCES "whatsapp_accounts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "whatsapp_messages_tenant_id_patient_id_fkey"
    FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "whatsapp_messages_tenant_id_appointment_id_fkey"
    FOREIGN KEY ("tenant_id", "appointment_id")
    REFERENCES "appointments"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "whatsapp_messages_tenant_id_provider_message_id_key"
  ON "whatsapp_messages"("tenant_id", "provider_message_id")
  WHERE "provider_message_id" IS NOT NULL;

CREATE INDEX "whatsapp_messages_tenant_id_created_at_idx"
  ON "whatsapp_messages"("tenant_id", "created_at" DESC);

CREATE INDEX "whatsapp_messages_tenant_id_status_idx"
  ON "whatsapp_messages"("tenant_id", "status");

CREATE INDEX "whatsapp_messages_tenant_id_patient_id_idx"
  ON "whatsapp_messages"("tenant_id", "patient_id");

-- Narrow SECURITY DEFINER lookups for unauthenticated Meta webhook delivery ---
CREATE POLICY whatsapp_accounts_owner_select ON public.whatsapp_accounts
  FOR SELECT TO CURRENT_USER USING (true);

CREATE FUNCTION app.lookup_whatsapp_account(p_phone_number_id text)
  RETURNS TABLE (
    id uuid,
    tenant_id uuid,
    waba_id varchar,
    phone_number_id varchar,
    status "IntegrationStatus",
    api_version varchar
  )
  LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $$
    SELECT w.id, w.tenant_id, w.waba_id, w.phone_number_id, w.status, w.api_version
    FROM public.whatsapp_accounts w
    WHERE w.phone_number_id = p_phone_number_id
    LIMIT 1
  $$;

CREATE FUNCTION app.lookup_whatsapp_verify_token(p_verify_token_hash char(64))
  RETURNS TABLE (
    id uuid,
    tenant_id uuid
  )
  LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $$
    SELECT w.id, w.tenant_id
    FROM public.whatsapp_accounts w
    WHERE w.verify_token_hash = p_verify_token_hash
    LIMIT 1
  $$;

-- Privileges ------------------------------------------------------------------
GRANT EXECUTE ON FUNCTION app.lookup_whatsapp_account(text) TO clinic_app;
GRANT EXECUTE ON FUNCTION app.lookup_whatsapp_verify_token(char(64)) TO clinic_app;
GRANT SELECT, INSERT, UPDATE ON whatsapp_messages TO clinic_app;

-- Row-Level Security ----------------------------------------------------------
ALTER TABLE public.whatsapp_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.whatsapp_messages
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

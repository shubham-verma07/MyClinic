-- Phase 5 (WhatsApp self-service booking): durable conversation state machine
-- and nullable account_id on whatsapp_messages for platform .env webhook routing.

-- Allow platform-env WhatsApp messages (no per-clinic whatsapp_accounts row) to be logged.
ALTER TABLE "whatsapp_messages"
  ALTER COLUMN "account_id" DROP NOT NULL;

-- Conversation state per (tenant, phone_index). Never stores raw phone numbers or clinical notes.
CREATE TABLE "whatsapp_conversations" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "account_id" UUID,
  "patient_id" UUID,
  "phone_index" CHAR(64) NOT NULL,
  "phone_last4" VARCHAR(4),
  "state" VARCHAR(32) NOT NULL DEFAULT 'IDLE',
  "data" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "whatsapp_conversations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "whatsapp_conversations_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "whatsapp_conversations_tenant_id_account_id_fkey"
    FOREIGN KEY ("tenant_id", "account_id")
    REFERENCES "whatsapp_accounts"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "whatsapp_conversations_tenant_id_patient_id_fkey"
    FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "whatsapp_conversations_tenant_id_phone_index_key"
  ON "whatsapp_conversations"("tenant_id", "phone_index");

CREATE INDEX "whatsapp_conversations_tenant_id_expires_at_idx"
  ON "whatsapp_conversations"("tenant_id", "expires_at");

-- Privileges ------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON whatsapp_conversations TO clinic_app;

-- Row-Level Security ----------------------------------------------------------
ALTER TABLE public.whatsapp_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_conversations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.whatsapp_conversations
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

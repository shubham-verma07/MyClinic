-- Phase A: Smart Conversation Resume, Human Takeover/Handback, Clinic/Doctor Info, Delivery Failure Escalation.
-- Additive and backward-compatible. All new tables enforce composite (tenant_id, ...) FKs and FORCE ROW LEVEL SECURITY.

ALTER TYPE "NotificationDeliveryStatus" ADD VALUE IF NOT EXISTS 'RETRYING';
ALTER TYPE "NotificationDeliveryStatus" ADD VALUE IF NOT EXISTS 'EXHAUSTED';

ALTER TABLE "branches"
  ADD COLUMN IF NOT EXISTS "maps_url" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "facilities" VARCHAR(500);

ALTER TABLE "doctor_profiles"
  ADD COLUMN IF NOT EXISTS "experience_years" INTEGER,
  ADD COLUMN IF NOT EXISTS "public_profile_enabled" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "whatsapp_accounts"
  ADD COLUMN IF NOT EXISTS "inactivity_warning_minutes" INTEGER NOT NULL DEFAULT 20,
  ADD COLUMN IF NOT EXISTS "conversation_expiry_minutes" INTEGER NOT NULL DEFAULT 1440,
  ADD COLUMN IF NOT EXISTS "resume_window_minutes" INTEGER NOT NULL DEFAULT 1440;

ALTER TABLE "whatsapp_conversations"
  ADD COLUMN IF NOT EXISTS "workflow_type" VARCHAR(32) NOT NULL DEFAULT 'IDLE',
  ADD COLUMN IF NOT EXISTS "owner_type" VARCHAR(16) NOT NULL DEFAULT 'BOT',
  ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "last_interaction_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "last_inbound_message_id" VARCHAR(160),
  ADD COLUMN IF NOT EXISTS "warning_sent_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "handoff_requested_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "handed_back_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "resolved_at" TIMESTAMPTZ(3);

ALTER TABLE "whatsapp_conversations"
  ADD CONSTRAINT "whatsapp_conversations_owner_type_check"
    CHECK ("owner_type" IN ('BOT', 'HUMAN'));

CREATE INDEX IF NOT EXISTS "whatsapp_conversations_tenant_id_owner_type_status_idx"
  ON "whatsapp_conversations"("tenant_id", "owner_type", "status");

ALTER TABLE "notification_deliveries"
  ADD COLUMN IF NOT EXISTS "failure_category" VARCHAR(24),
  ADD COLUMN IF NOT EXISTS "last_error_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "dead_lettered_at" TIMESTAMPTZ(3);

ALTER TABLE "notification_deliveries"
  ALTER COLUMN "max_attempts" SET DEFAULT 4;

CREATE UNIQUE INDEX IF NOT EXISTS "notification_deliveries_tenant_id_id_key"
  ON "notification_deliveries"("tenant_id", "id");

CREATE INDEX IF NOT EXISTS "notification_deliveries_tenant_id_failure_category_status_idx"
  ON "notification_deliveries"("tenant_id", "failure_category", "status");

CREATE INDEX IF NOT EXISTS "notification_deliveries_tenant_id_dead_lettered_at_idx"
  ON "notification_deliveries"("tenant_id", "dead_lettered_at");

-- Append-only conversation ownership/assignment/handback/note history.
CREATE TABLE "conversation_ownership_history" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "conversation_id" UUID NOT NULL,
  "event_type" VARCHAR(32) NOT NULL,
  "from_owner_type" VARCHAR(16),
  "to_owner_type" VARCHAR(16),
  "from_membership_id" UUID,
  "to_membership_id" UUID,
  "actor_membership_id" UUID,
  "reason" VARCHAR(240),
  "note" VARCHAR(1000),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "conversation_ownership_history_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "conversation_ownership_history_tenant_conv_fkey"
    FOREIGN KEY ("tenant_id", "conversation_id")
    REFERENCES "whatsapp_conversations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "conversation_ownership_history_tenant_id_conv_created_idx"
  ON "conversation_ownership_history"("tenant_id", "conversation_id", "created_at" DESC);

-- Per-attempt delivery diagnostics ledger.
CREATE TABLE "message_delivery_attempts" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "delivery_id" UUID NOT NULL,
  "attempt_number" INTEGER NOT NULL,
  "status" VARCHAR(24) NOT NULL,
  "provider_name" VARCHAR(40),
  "provider_message_id" VARCHAR(160),
  "failure_category" VARCHAR(24),
  "failure_code" VARCHAR(80),
  "failure_reason" VARCHAR(500),
  "attempted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "message_delivery_attempts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "message_delivery_attempts_tenant_delivery_fkey"
    FOREIGN KEY ("tenant_id", "delivery_id")
    REFERENCES "notification_deliveries"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "message_delivery_attempts_tenant_id_delivery_attempt_idx"
  ON "message_delivery_attempts"("tenant_id", "delivery_id", "attempt_number");

-- Critical delivery failure escalations for authorized clinic staff.
CREATE TABLE "message_escalations" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "delivery_id" UUID NOT NULL,
  "appointment_id" UUID,
  "patient_id" UUID,
  "event_type" VARCHAR(80) NOT NULL,
  "failure_category" VARCHAR(24) NOT NULL,
  "failure_code" VARCHAR(80),
  "failure_reason" VARCHAR(500),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "status" VARCHAR(24) NOT NULL DEFAULT 'OPEN',
  "internal_note" VARCHAR(1000),
  "resolved_by_membership_id" UUID,
  "resolved_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "message_escalations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "message_escalations_status_check"
    CHECK ("status" IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')),
  CONSTRAINT "message_escalations_tenant_delivery_fkey"
    FOREIGN KEY ("tenant_id", "delivery_id")
    REFERENCES "notification_deliveries"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "message_escalations_tenant_id_delivery_id_key"
  ON "message_escalations"("tenant_id", "delivery_id");

CREATE INDEX "message_escalations_tenant_id_status_created_idx"
  ON "message_escalations"("tenant_id", "status", "created_at" DESC);

-- Privileges ------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON conversation_ownership_history TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON message_delivery_attempts TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON message_escalations TO clinic_app;

-- Row-Level Security ----------------------------------------------------------
ALTER TABLE public.conversation_ownership_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_ownership_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.conversation_ownership_history
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.message_delivery_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_delivery_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.message_delivery_attempts
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.message_escalations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_escalations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.message_escalations
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

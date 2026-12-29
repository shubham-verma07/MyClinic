-- Safe additive migration: automatic WhatsApp patient registration metadata,
-- verification tracking, internal admin notes, and encrypted WhatsApp inbox threads.

CREATE TYPE "PatientRegistrationSource" AS ENUM ('MANUAL', 'WHATSAPP', 'ONLINE', 'IMPORT');

-- Patients --------------------------------------------------------------------
ALTER TABLE "patients"
  ADD COLUMN "phone_last4" VARCHAR(4),
  ADD COLUMN "registration_source" "PatientRegistrationSource" NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN "is_verified" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "verified_at" TIMESTAMPTZ(3),
  ADD COLUMN "verified_by" UUID,
  ADD COLUMN "internal_notes" VARCHAR(2000);

CREATE INDEX "patients_tenant_id_registration_source_idx"
  ON "patients"("tenant_id", "registration_source");

CREATE INDEX "patients_tenant_id_is_verified_idx"
  ON "patients"("tenant_id", "is_verified");

CREATE INDEX "patients_tenant_id_created_at_idx"
  ON "patients"("tenant_id", "created_at");

-- WhatsApp conversations (inbox metadata & encrypted phone for manual reply) --
CREATE UNIQUE INDEX "whatsapp_conversations_tenant_id_id_key"
  ON "whatsapp_conversations"("tenant_id", "id");

ALTER TABLE "whatsapp_conversations"
  ADD COLUMN "assigned_membership_id" UUID,
  ADD COLUMN "phone_encrypted" BYTEA,
  ADD COLUMN "status" VARCHAR(24) NOT NULL DEFAULT 'OPEN',
  ADD COLUMN "automation_paused" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "unread_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "last_message_at" TIMESTAMPTZ(3),
  ADD COLUMN "last_message_direction" VARCHAR(10),
  ADD COLUMN "last_message_preview" VARCHAR(160);

ALTER TABLE "whatsapp_conversations"
  ADD CONSTRAINT "whatsapp_conversations_status_check"
    CHECK ("status" IN ('OPEN', 'HANDED_OVER', 'CLOSED')),
  ADD CONSTRAINT "whatsapp_conversations_unread_non_negative"
    CHECK ("unread_count" >= 0);

CREATE INDEX "whatsapp_conversations_tenant_id_last_message_at_idx"
  ON "whatsapp_conversations"("tenant_id", "last_message_at" DESC);

CREATE INDEX "whatsapp_conversations_tenant_id_assigned_membership_id_idx"
  ON "whatsapp_conversations"("tenant_id", "assigned_membership_id");

-- WhatsApp messages (conversation thread linkage & encrypted body) ------------
ALTER TABLE "whatsapp_messages"
  ADD COLUMN "conversation_id" UUID,
  ADD COLUMN "sender_membership_id" UUID,
  ADD COLUMN "body_encrypted" BYTEA,
  ADD COLUMN "is_read" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "whatsapp_messages"
  ADD CONSTRAINT "whatsapp_messages_tenant_id_conversation_id_fkey"
    FOREIGN KEY ("tenant_id", "conversation_id")
    REFERENCES "whatsapp_conversations"("tenant_id", "id")
    ON DELETE SET NULL ON UPDATE CASCADE;

DROP INDEX IF EXISTS "whatsapp_messages_tenant_id_patient_id_idx";

CREATE INDEX "whatsapp_messages_tenant_id_patient_id_created_at_idx"
  ON "whatsapp_messages"("tenant_id", "patient_id", "created_at" DESC);

CREATE INDEX "whatsapp_messages_tenant_id_conversation_id_created_at_idx"
  ON "whatsapp_messages"("tenant_id", "conversation_id", "created_at");

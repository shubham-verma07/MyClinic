-- Phase 6: Multi-channel notification engine, in-app notification center,
-- message templates, non-executable automation rules, appointment reminders,
-- encrypted Email/SMS provider accounts, webhook deduplication, and suppressions.

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('IN_APP', 'WHATSAPP', 'EMAIL', 'SMS');

-- CreateEnum
CREATE TYPE "NotificationDeliveryStatus" AS ENUM (
  'QUEUED',
  'ACCEPTED',
  'SENT',
  'DELIVERED',
  'READ',
  'FAILED',
  'SKIPPED',
  'SUPPRESSED',
  'CANCELLED'
);

-- CreateEnum
CREATE TYPE "NotificationSeverity" AS ENUM ('INFO', 'WARNING', 'ALERT');

-- CreateEnum
CREATE TYPE "TemplateApprovalStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ReminderKind" AS ENUM ('H24', 'H2', 'CUSTOM');

-- CreateEnum
CREATE TYPE "ReminderStatus" AS ENUM ('SCHEDULED', 'PROCESSING', 'SENT', 'CANCELLED', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "NotificationSubjectType" AS ENUM ('USER', 'PATIENT');

-- CreateTable: notifications
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "recipient_user_id" UUID NOT NULL,
    "recipient_membership_id" UUID,
    "doctor_profile_id" UUID,
    "appointment_id" UUID,
    "event_type" VARCHAR(80) NOT NULL,
    "severity" "NotificationSeverity" NOT NULL DEFAULT 'INFO',
    "title" VARCHAR(160) NOT NULL,
    "body" VARCHAR(500) NOT NULL,
    "link_path" VARCHAR(255),
    "is_read" BOOLEAN NOT NULL DEFAULT false,
    "read_at" TIMESTAMPTZ(3),
    "dedupe_key" VARCHAR(160) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable: notification_preferences
CREATE TABLE "notification_preferences" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "subject_type" "NotificationSubjectType" NOT NULL,
    "user_id" UUID,
    "patient_id" UUID,
    "in_app_enabled" BOOLEAN NOT NULL DEFAULT true,
    "email_enabled" BOOLEAN NOT NULL DEFAULT true,
    "whatsapp_enabled" BOOLEAN NOT NULL DEFAULT true,
    "sms_enabled" BOOLEAN NOT NULL DEFAULT true,
    "quiet_hours_start" CHAR(5),
    "quiet_hours_end" CHAR(5),
    "locale" VARCHAR(10) NOT NULL DEFAULT 'en',
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable: notification_templates
CREATE TABLE "notification_templates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "event_type" VARCHAR(80) NOT NULL,
    "code" VARCHAR(80) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "language" VARCHAR(10) NOT NULL DEFAULT 'en',
    "subject" VARCHAR(200),
    "body_text" TEXT NOT NULL,
    "body_html" TEXT,
    "whatsapp_template_name" VARCHAR(80),
    "required_variables" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "approval_status" "TemplateApprovalStatus" NOT NULL DEFAULT 'DRAFT',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable: notification_rules
CREATE TABLE "notification_rules" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" VARCHAR(80) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "description" VARCHAR(500),
    "event_type" VARCHAR(80) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "conditions" JSONB NOT NULL DEFAULT '{}',
    "actions" JSONB NOT NULL DEFAULT '[]',
    "channels" "NotificationChannel"[] NOT NULL DEFAULT ARRAY['IN_APP']::"NotificationChannel"[],
    "template_code" VARCHAR(80),
    "reminder_offset_minutes" INTEGER,
    "quiet_hours_start" CHAR(5),
    "quiet_hours_end" CHAR(5),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable: notification_deliveries
CREATE TABLE "notification_deliveries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "appointment_id" UUID,
    "patient_id" UUID,
    "rule_id" UUID,
    "template_id" UUID,
    "channel" "NotificationChannel" NOT NULL,
    "event_type" VARCHAR(80) NOT NULL,
    "recipient_type" VARCHAR(32) NOT NULL,
    "recipient_masked" VARCHAR(120),
    "status" "NotificationDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    "provider_name" VARCHAR(40),
    "provider_message_id" VARCHAR(160),
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 5,
    "next_retry_at" TIMESTAMPTZ(3),
    "scheduled_for" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_at" TIMESTAMPTZ(3),
    "sent_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),
    "read_at" TIMESTAMPTZ(3),
    "failure_code" VARCHAR(80),
    "failure_reason" VARCHAR(500),
    "idempotency_key" VARCHAR(180) NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable: appointment_reminders
CREATE TABLE "appointment_reminders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "doctor_profile_id" UUID NOT NULL,
    "rule_id" UUID,
    "kind" "ReminderKind" NOT NULL,
    "offset_minutes" INTEGER NOT NULL,
    "channels" "NotificationChannel"[] NOT NULL DEFAULT ARRAY['WHATSAPP', 'EMAIL']::"NotificationChannel"[],
    "template_code" VARCHAR(80),
    "scheduled_for" TIMESTAMPTZ(3) NOT NULL,
    "appointment_starts_at_snapshot" TIMESTAMPTZ(3) NOT NULL,
    "status" "ReminderStatus" NOT NULL DEFAULT 'SCHEDULED',
    "dedupe_key" VARCHAR(180) NOT NULL,
    "cancelled_reason" VARCHAR(160),
    "processed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateTable: notification_provider_accounts
CREATE TABLE "notification_provider_accounts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "provider_type" VARCHAR(40) NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "credentials_encrypted" BYTEA,
    "encryption_key_version" INTEGER,
    "sender_address" VARCHAR(254),
    "dlt_entity_id" VARCHAR(64),
    "webhook_secret_hash" CHAR(64),
    "last_verified_at" TIMESTAMPTZ(3),
    "last_error" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_provider_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable: notification_webhook_events
CREATE TABLE "notification_webhook_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "external_event_id" VARCHAR(180) NOT NULL,
    "event_status" VARCHAR(40) NOT NULL,
    "processed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable: notification_suppressions
CREATE TABLE "notification_suppressions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "address_index" CHAR(64) NOT NULL,
    "address_last4" VARCHAR(16),
    "reason" VARCHAR(80) NOT NULL,
    "source" VARCHAR(40) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_suppressions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "notifications_recipient_user_id_dedupe_key_key" ON "notifications"("recipient_user_id", "dedupe_key");
CREATE INDEX "notifications_tenant_id_recipient_user_id_is_read_created_a_idx" ON "notifications"("tenant_id", "recipient_user_id", "is_read", "created_at" DESC);
CREATE INDEX "notifications_recipient_user_id_created_at_idx" ON "notifications"("recipient_user_id", "created_at" DESC);

CREATE INDEX "notification_preferences_tenant_id_subject_type_idx" ON "notification_preferences"("tenant_id", "subject_type");
CREATE UNIQUE INDEX "notification_preferences_user_unique" ON "notification_preferences"("tenant_id", "user_id") WHERE "user_id" IS NOT NULL;
CREATE UNIQUE INDEX "notification_preferences_patient_unique" ON "notification_preferences"("tenant_id", "patient_id") WHERE "patient_id" IS NOT NULL;

CREATE UNIQUE INDEX "notification_templates_tenant_id_id_key" ON "notification_templates"("tenant_id", "id");
CREATE UNIQUE INDEX "notification_templates_tenant_id_channel_code_language_key" ON "notification_templates"("tenant_id", "channel", "code", "language");
CREATE INDEX "notification_templates_tenant_id_event_type_channel_is_acti_idx" ON "notification_templates"("tenant_id", "event_type", "channel", "is_active");

CREATE UNIQUE INDEX "notification_rules_tenant_id_id_key" ON "notification_rules"("tenant_id", "id");
CREATE UNIQUE INDEX "notification_rules_tenant_id_code_key" ON "notification_rules"("tenant_id", "code");
CREATE INDEX "notification_rules_tenant_id_event_type_enabled_idx" ON "notification_rules"("tenant_id", "event_type", "enabled");

CREATE UNIQUE INDEX "notification_deliveries_tenant_id_idempotency_key_key" ON "notification_deliveries"("tenant_id", "idempotency_key");
CREATE INDEX "notification_deliveries_tenant_id_status_scheduled_for_idx" ON "notification_deliveries"("tenant_id", "status", "scheduled_for");
CREATE INDEX "notification_deliveries_tenant_id_channel_status_idx" ON "notification_deliveries"("tenant_id", "channel", "status");
CREATE INDEX "notification_deliveries_tenant_id_provider_message_id_idx" ON "notification_deliveries"("tenant_id", "provider_message_id");
CREATE INDEX "notification_deliveries_tenant_id_appointment_id_idx" ON "notification_deliveries"("tenant_id", "appointment_id");
CREATE INDEX "notification_deliveries_tenant_id_created_at_idx" ON "notification_deliveries"("tenant_id", "created_at" DESC);

CREATE UNIQUE INDEX "appointment_reminders_tenant_id_dedupe_key_key" ON "appointment_reminders"("tenant_id", "dedupe_key");
CREATE INDEX "appointment_reminders_tenant_id_status_scheduled_for_idx" ON "appointment_reminders"("tenant_id", "status", "scheduled_for");
CREATE INDEX "appointment_reminders_tenant_id_appointment_id_status_idx" ON "appointment_reminders"("tenant_id", "appointment_id", "status");

CREATE UNIQUE INDEX "notification_provider_accounts_tenant_id_channel_key" ON "notification_provider_accounts"("tenant_id", "channel");

CREATE UNIQUE INDEX "notification_webhook_events_tenant_id_provider_external_eve_key" ON "notification_webhook_events"("tenant_id", "provider", "external_event_id");
CREATE INDEX "notification_webhook_events_tenant_id_created_at_idx" ON "notification_webhook_events"("tenant_id", "created_at" DESC);

CREATE UNIQUE INDEX "notification_suppressions_tenant_id_channel_address_index_key" ON "notification_suppressions"("tenant_id", "channel", "address_index");
CREATE INDEX "notification_suppressions_tenant_id_channel_idx" ON "notification_suppressions"("tenant_id", "channel");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_appointment_id_fkey" FOREIGN KEY ("tenant_id", "appointment_id") REFERENCES "appointments"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notification_templates" ADD CONSTRAINT "notification_templates_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notification_rules" ADD CONSTRAINT "notification_rules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_tenant_id_appointment_id_fkey" FOREIGN KEY ("tenant_id", "appointment_id") REFERENCES "appointments"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_tenant_id_rule_id_fkey" FOREIGN KEY ("tenant_id", "rule_id") REFERENCES "notification_rules"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_tenant_id_template_id_fkey" FOREIGN KEY ("tenant_id", "template_id") REFERENCES "notification_templates"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "appointment_reminders" ADD CONSTRAINT "appointment_reminders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "appointment_reminders" ADD CONSTRAINT "appointment_reminders_tenant_id_appointment_id_fkey" FOREIGN KEY ("tenant_id", "appointment_id") REFERENCES "appointments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "appointment_reminders" ADD CONSTRAINT "appointment_reminders_tenant_id_rule_id_fkey" FOREIGN KEY ("tenant_id", "rule_id") REFERENCES "notification_rules"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "notification_provider_accounts" ADD CONSTRAINT "notification_provider_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notification_webhook_events" ADD CONSTRAINT "notification_webhook_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notification_suppressions" ADD CONSTRAINT "notification_suppressions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Data rules ------------------------------------------------------------------
ALTER TABLE "notification_preferences"
  ADD CONSTRAINT "notification_preferences_subject_check"
  CHECK (
    (subject_type = 'USER' AND user_id IS NOT NULL AND patient_id IS NULL)
    OR (subject_type = 'PATIENT' AND patient_id IS NOT NULL AND user_id IS NULL)
  );

ALTER TABLE "appointment_reminders"
  ADD CONSTRAINT "appointment_reminders_offset_positive"
  CHECK (offset_minutes BETWEEN 5 AND 43200);

ALTER TABLE "notification_deliveries"
  ADD CONSTRAINT "notification_deliveries_max_attempts_positive"
  CHECK (max_attempts >= 1);

-- Narrow SECURITY DEFINER webhook lookup for email/SMS providers --------------
CREATE POLICY notification_provider_accounts_owner_select ON public.notification_provider_accounts
  FOR SELECT TO CURRENT_USER USING (true);

CREATE FUNCTION app.lookup_notification_provider(p_tenant_id uuid, p_channel "NotificationChannel")
  RETURNS TABLE (
    id uuid,
    tenant_id uuid,
    provider_type varchar,
    webhook_secret_hash char(64),
    is_enabled boolean
  )
  LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $$
    SELECT p.id, p.tenant_id, p.provider_type, p.webhook_secret_hash, p.is_enabled
    FROM public.notification_provider_accounts p
    WHERE p.tenant_id = p_tenant_id AND p.channel = p_channel
    LIMIT 1
  $$;

-- Privileges ------------------------------------------------------------------
GRANT EXECUTE ON FUNCTION app.lookup_notification_provider(uuid, "NotificationChannel") TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  notification_preferences, notification_suppressions, notification_provider_accounts
  TO clinic_app;
GRANT SELECT, INSERT, UPDATE ON
  notifications, notification_templates, notification_rules, notification_deliveries, appointment_reminders
  TO clinic_app;
-- Append-only: webhook event ledger cannot be altered or deleted by clinic_app.
GRANT SELECT, INSERT ON notification_webhook_events TO clinic_app;

-- Row-Level Security ----------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'notification_preferences',
    'notification_templates',
    'notification_rules',
    'notification_deliveries',
    'appointment_reminders',
    'notification_provider_accounts',
    'notification_webhook_events',
    'notification_suppressions'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON public.%I
         USING (app.scope() = ''tenant'' AND tenant_id = app.tenant_id())
         WITH CHECK (app.scope() = ''tenant'' AND tenant_id = app.tenant_id())', t);
  END LOOP;
END
$$;

-- notifications allows tenant-scoped staff rows AND platform-scoped Super Admin alerts (tenant_id IS NULL).
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.notifications
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());
CREATE POLICY notifications_platform_self ON public.notifications
  USING (app.scope() = 'platform' AND tenant_id IS NULL AND recipient_user_id = app.user_id())
  WITH CHECK (app.scope() = 'platform' AND tenant_id IS NULL);

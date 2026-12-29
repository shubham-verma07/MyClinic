-- Safe additive migration: bilingual (English/Hindi) language preferences,
-- interactive WhatsApp booking toggle, and delivery language tracking.
-- Zero destructive changes; all tables already enforce FORCE ROW LEVEL SECURITY.

ALTER TABLE "patients"
  ADD COLUMN "preferred_language" VARCHAR(5);

ALTER TABLE "patients"
  ADD CONSTRAINT "patients_preferred_language_check"
    CHECK ("preferred_language" IS NULL OR "preferred_language" IN ('en', 'hi'));

ALTER TABLE "whatsapp_accounts"
  ADD COLUMN "default_language" VARCHAR(5) NOT NULL DEFAULT 'en',
  ADD COLUMN "interactive_booking_enabled" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "whatsapp_accounts"
  ADD CONSTRAINT "whatsapp_accounts_default_language_check"
    CHECK ("default_language" IN ('en', 'hi'));

ALTER TABLE "whatsapp_conversations"
  ADD COLUMN "language" VARCHAR(5);

ALTER TABLE "whatsapp_conversations"
  ADD CONSTRAINT "whatsapp_conversations_language_check"
    CHECK ("language" IS NULL OR "language" IN ('en', 'hi'));

ALTER TABLE "notification_deliveries"
  ADD COLUMN "language" VARCHAR(10);

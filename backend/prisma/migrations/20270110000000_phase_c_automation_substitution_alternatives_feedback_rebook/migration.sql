-- Phase C: Automatic Waiting-list Matching Modes, Doctor Substitution & Reassignment,
-- Smart Alternative Preferences, Post-Appointment Feedback Automation, and Quick Rebooking.
-- Strictly additive & backward-compatible. All new tables enforce composite (tenant_id, ...) FKs and FORCE RLS.

CREATE TYPE "SubstitutionStatus" AS ENUM (
  'PENDING_PATIENT_APPROVAL',
  'ACCEPTED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
  'AUTO_APPLIED'
);

CREATE TYPE "FeedbackStatus" AS ENUM (
  'SCHEDULED',
  'SENT',
  'REMINDED',
  'SUBMITTED',
  'EXPIRED',
  'SKIPPED'
);

CREATE TYPE "FeedbackSentiment" AS ENUM (
  'EXCELLENT',
  'GOOD',
  'AVERAGE',
  'POOR',
  'VERY_POOR'
);

CREATE TYPE "FeedbackFollowUpStatus" AS ENUM (
  'NONE',
  'OPEN',
  'REVIEWED',
  'RESOLVED'
);

ALTER TABLE "scheduling_settings"
  ADD COLUMN IF NOT EXISTS "feedback_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "feedback_delay_minutes" INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS "feedback_reminder_delay_hours" INTEGER NOT NULL DEFAULT 24,
  ADD COLUMN IF NOT EXISTS "feedback_max_reminders" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "alternative_search_days" INTEGER NOT NULL DEFAULT 7,
  ADD COLUMN IF NOT EXISTS "substitution_require_patient_approval" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "waiting_list_entries"
  ADD COLUMN IF NOT EXISTS "allow_alternative_doctor" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "allow_alternative_branch" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "matching_tier" VARCHAR(32);

-- 1. Doctor substitution requests ----------------------------------------------
CREATE TABLE "doctor_substitution_requests" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "appointment_id" UUID NOT NULL,
  "patient_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "original_doctor_id" UUID NOT NULL,
  "proposed_doctor_id" UUID NOT NULL,
  "original_starts_at" TIMESTAMPTZ(3) NOT NULL,
  "original_ends_at" TIMESTAMPTZ(3) NOT NULL,
  "proposed_starts_at" TIMESTAMPTZ(3) NOT NULL,
  "proposed_ends_at" TIMESTAMPTZ(3) NOT NULL,
  "status" "SubstitutionStatus" NOT NULL DEFAULT 'PENDING_PATIENT_APPROVAL',
  "reason" VARCHAR(240) NOT NULL,
  "notes" VARCHAR(500),
  "requires_approval" BOOLEAN NOT NULL DEFAULT true,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "patient_responded_at" TIMESTAMPTZ(3),
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "doctor_substitution_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "doctor_substitution_requests_tenant_appt_fkey"
    FOREIGN KEY ("tenant_id", "appointment_id")
    REFERENCES "appointments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "doctor_substitution_requests_tenant_patient_fkey"
    FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "doctor_substitution_requests_tenant_branch_fkey"
    FOREIGN KEY ("tenant_id", "branch_id")
    REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "doctor_substitution_requests_tenant_orig_doc_fkey"
    FOREIGN KEY ("tenant_id", "original_doctor_id")
    REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "doctor_substitution_requests_tenant_prop_doc_fkey"
    FOREIGN KEY ("tenant_id", "proposed_doctor_id")
    REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "doctor_substitution_requests_tenant_id_id_key"
  ON "doctor_substitution_requests"("tenant_id", "id");

CREATE INDEX "doctor_substitution_requests_tenant_appt_status_idx"
  ON "doctor_substitution_requests"("tenant_id", "appointment_id", "status");

CREATE INDEX "doctor_substitution_requests_tenant_orig_doc_status_idx"
  ON "doctor_substitution_requests"("tenant_id", "original_doctor_id", "status");

CREATE INDEX "doctor_substitution_requests_tenant_status_expires_idx"
  ON "doctor_substitution_requests"("tenant_id", "status", "expires_at");

-- 2. Post-appointment patient feedback -----------------------------------------
CREATE TABLE "patient_feedback" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "appointment_id" UUID NOT NULL,
  "patient_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "doctor_profile_id" UUID NOT NULL,
  "status" "FeedbackStatus" NOT NULL DEFAULT 'SCHEDULED',
  "token_hash" CHAR(64) NOT NULL,
  "overall_rating" SMALLINT,
  "sentiment" "FeedbackSentiment",
  "booking_rating" SMALLINT,
  "reception_rating" SMALLINT,
  "wait_time_rating" SMALLINT,
  "doctor_rating" SMALLINT,
  "comment" VARCHAR(1000),
  "follow_up_status" "FeedbackFollowUpStatus" NOT NULL DEFAULT 'NONE',
  "internal_note" VARCHAR(1000),
  "scheduled_for" TIMESTAMPTZ(3) NOT NULL,
  "sent_at" TIMESTAMPTZ(3),
  "reminded_at" TIMESTAMPTZ(3),
  "reminder_count" INTEGER NOT NULL DEFAULT 0,
  "submitted_at" TIMESTAMPTZ(3),
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "reviewed_by" UUID,
  "reviewed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "patient_feedback_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "patient_feedback_overall_rating_check"
    CHECK ("overall_rating" IS NULL OR ("overall_rating" BETWEEN 1 AND 5)),
  CONSTRAINT "patient_feedback_booking_rating_check"
    CHECK ("booking_rating" IS NULL OR ("booking_rating" BETWEEN 1 AND 5)),
  CONSTRAINT "patient_feedback_reception_rating_check"
    CHECK ("reception_rating" IS NULL OR ("reception_rating" BETWEEN 1 AND 5)),
  CONSTRAINT "patient_feedback_wait_time_rating_check"
    CHECK ("wait_time_rating" IS NULL OR ("wait_time_rating" BETWEEN 1 AND 5)),
  CONSTRAINT "patient_feedback_doctor_rating_check"
    CHECK ("doctor_rating" IS NULL OR ("doctor_rating" BETWEEN 1 AND 5)),
  CONSTRAINT "patient_feedback_tenant_appt_fkey"
    FOREIGN KEY ("tenant_id", "appointment_id")
    REFERENCES "appointments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "patient_feedback_tenant_patient_fkey"
    FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "patient_feedback_tenant_id_id_key"
  ON "patient_feedback"("tenant_id", "id");

CREATE UNIQUE INDEX "patient_feedback_appointment_id_key"
  ON "patient_feedback"("appointment_id");

CREATE UNIQUE INDEX "patient_feedback_tenant_id_appointment_id_key"
  ON "patient_feedback"("tenant_id", "appointment_id");

CREATE INDEX "patient_feedback_tenant_status_sched_idx"
  ON "patient_feedback"("tenant_id", "status", "scheduled_for");

CREATE INDEX "patient_feedback_tenant_followup_created_idx"
  ON "patient_feedback"("tenant_id", "follow_up_status", "created_at" DESC);

CREATE INDEX "patient_feedback_tenant_branch_doc_submitted_idx"
  ON "patient_feedback"("tenant_id", "branch_id", "doctor_profile_id", "submitted_at");

-- 3. Patient appointment preferences -------------------------------------------
CREATE TABLE "patient_appointment_preferences" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "patient_id" UUID NOT NULL,
  "preferred_time_window" VARCHAR(24),
  "preferred_doctor_id" UUID,
  "preferred_branch_id" UUID,
  "preferred_weekdays" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  "allow_alternative_doctor" BOOLEAN NOT NULL DEFAULT false,
  "allow_alternative_branch" BOOLEAN NOT NULL DEFAULT false,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "patient_appointment_preferences_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "patient_appointment_preferences_tenant_patient_fkey"
    FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "patient_appointment_preferences_tenant_id_id_key"
  ON "patient_appointment_preferences"("tenant_id", "id");

CREATE UNIQUE INDEX "patient_appointment_preferences_patient_id_key"
  ON "patient_appointment_preferences"("patient_id");

CREATE UNIQUE INDEX "patient_appointment_preferences_tenant_id_patient_id_key"
  ON "patient_appointment_preferences"("tenant_id", "patient_id");

-- 4. Quick rebooking events ----------------------------------------------------
CREATE TABLE "rebooking_events" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "source_appointment_id" UUID NOT NULL,
  "new_appointment_id" UUID NOT NULL,
  "patient_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "doctor_profile_id" UUID NOT NULL,
  "channel" VARCHAR(24) NOT NULL DEFAULT 'DASHBOARD',
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "rebooking_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rebooking_events_tenant_source_appt_fkey"
    FOREIGN KEY ("tenant_id", "source_appointment_id")
    REFERENCES "appointments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "rebooking_events_tenant_new_appt_fkey"
    FOREIGN KEY ("tenant_id", "new_appointment_id")
    REFERENCES "appointments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "rebooking_events_tenant_patient_fkey"
    FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "rebooking_events_tenant_branch_fkey"
    FOREIGN KEY ("tenant_id", "branch_id")
    REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "rebooking_events_tenant_doctor_fkey"
    FOREIGN KEY ("tenant_id", "doctor_profile_id")
    REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "rebooking_events_tenant_id_id_key"
  ON "rebooking_events"("tenant_id", "id");

CREATE INDEX "rebooking_events_tenant_patient_created_idx"
  ON "rebooking_events"("tenant_id", "patient_id", "created_at" DESC);

CREATE INDEX "rebooking_events_tenant_source_appt_idx"
  ON "rebooking_events"("tenant_id", "source_appointment_id");

-- Privileges ------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON doctor_substitution_requests TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON patient_feedback TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON patient_appointment_preferences TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON rebooking_events TO clinic_app;

-- Row-Level Security ----------------------------------------------------------
ALTER TABLE public.doctor_substitution_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctor_substitution_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.doctor_substitution_requests
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.patient_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_feedback FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.patient_feedback
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.patient_appointment_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_appointment_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.patient_appointment_preferences
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.rebooking_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rebooking_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.rebooking_events
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

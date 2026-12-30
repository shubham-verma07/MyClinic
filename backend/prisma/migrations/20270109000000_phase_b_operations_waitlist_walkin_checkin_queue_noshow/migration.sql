-- Phase B: Waiting-list Management, Walk-in Appointments, Patient Check-in,
-- Daily Patient Queue Management, and No-show Management.
-- Additive and backward-compatible. All new tables enforce composite (tenant_id, ...) FKs and FORCE RLS.

ALTER TYPE "AppointmentSource" ADD VALUE IF NOT EXISTS 'WALK_IN';

CREATE TYPE "WaitlistStatus" AS ENUM (
  'WAITING',
  'PAUSED',
  'SLOT_AVAILABLE',
  'OFFER_SENT',
  'ACCEPTED',
  'DECLINED',
  'OFFER_EXPIRED',
  'FULFILLED',
  'CANCELLED',
  'EXPIRED',
  'REMOVED'
);

CREATE TYPE "WaitlistOfferStatus" AS ENUM (
  'OFFER_SENT',
  'ACCEPTED',
  'DECLINED',
  'OFFER_EXPIRED',
  'CANCELLED'
);

CREATE TYPE "QueuePriority" AS ENUM (
  'NORMAL',
  'PRIORITY',
  'EMERGENCY'
);

CREATE TYPE "QueueStatus" AS ENUM (
  'SCHEDULED',
  'CHECKED_IN',
  'WAITING',
  'CALLED',
  'IN_CONSULTATION',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW'
);

CREATE TYPE "CheckInMethod" AS ENUM (
  'RECEPTION',
  'WHATSAPP',
  'QR_CODE',
  'SELF_LINK'
);

CREATE TYPE "NoShowReviewStatus" AS ENUM (
  'ELIGIBLE_FOR_REVIEW',
  'PENDING_REVIEW',
  'CONFIRMED_NO_SHOW',
  'EXCUSED_ABSENCE',
  'LATE_ARRIVAL',
  'CANCELLED_BEFORE_DEADLINE'
);

CREATE TYPE "NoShowReason" AS ENUM (
  'DID_NOT_ARRIVE',
  'UNREACHABLE',
  'ARRIVED_LATE',
  'OTHER'
);

ALTER TABLE "scheduling_settings"
  ADD COLUMN IF NOT EXISTS "waitlist_offer_expiry_minutes" INTEGER NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS "walk_in_daily_capacity_per_doctor" INTEGER NOT NULL DEFAULT 20,
  ADD COLUMN IF NOT EXISTS "early_check_in_minutes" INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS "late_grace_minutes" INTEGER NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS "self_check_in_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "no_show_grace_minutes" INTEGER NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS "auto_notify_waitlist" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "queue_priority_first" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "appointments"
  ADD COLUMN IF NOT EXISTS "priority" "QueuePriority" NOT NULL DEFAULT 'NORMAL',
  ADD COLUMN IF NOT EXISTS "is_walk_in" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "visit_reason" VARCHAR(160),
  ADD COLUMN IF NOT EXISTS "waitlist_entry_id" UUID,
  ADD COLUMN IF NOT EXISTS "check_in_token_hash" CHAR(64);

CREATE INDEX IF NOT EXISTS "appointments_tenant_id_is_walk_in_starts_at_idx"
  ON "appointments"("tenant_id", "is_walk_in", "starts_at");

-- 1. Waiting-list entries ------------------------------------------------------
CREATE TABLE "waiting_list_entries" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "doctor_profile_id" UUID,
  "patient_id" UUID NOT NULL,
  "specialty" VARCHAR(120),
  "preferred_date" DATE NOT NULL,
  "preferred_time_window" VARCHAR(24) NOT NULL DEFAULT 'ANY',
  "preferred_language" VARCHAR(5) NOT NULL DEFAULT 'en',
  "status" "WaitlistStatus" NOT NULL DEFAULT 'WAITING',
  "priority" "QueuePriority" NOT NULL DEFAULT 'NORMAL',
  "source" VARCHAR(24) NOT NULL DEFAULT 'STAFF',
  "notes" VARCHAR(500),
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "fulfilled_appt_id" UUID,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "waiting_list_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "waiting_list_entries_window_check"
    CHECK ("preferred_time_window" IN ('ANY', 'MORNING', 'AFTERNOON', 'EVENING')),
  CONSTRAINT "waiting_list_entries_tenant_branch_fkey"
    FOREIGN KEY ("tenant_id", "branch_id")
    REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "waiting_list_entries_tenant_doctor_fkey"
    FOREIGN KEY ("tenant_id", "doctor_profile_id")
    REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "waiting_list_entries_tenant_patient_fkey"
    FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "waiting_list_entries_tenant_id_id_key"
  ON "waiting_list_entries"("tenant_id", "id");

CREATE INDEX "waiting_list_entries_tenant_branch_date_status_idx"
  ON "waiting_list_entries"("tenant_id", "branch_id", "preferred_date", "status");

CREATE INDEX "waiting_list_entries_tenant_doc_date_status_idx"
  ON "waiting_list_entries"("tenant_id", "doctor_profile_id", "preferred_date", "status");

CREATE INDEX "waiting_list_entries_tenant_patient_status_idx"
  ON "waiting_list_entries"("tenant_id", "patient_id", "status");

CREATE INDEX "waiting_list_entries_tenant_status_prio_created_idx"
  ON "waiting_list_entries"("tenant_id", "status", "priority", "created_at");

-- 2. Waiting-list offers -------------------------------------------------------
CREATE TABLE "waiting_list_offers" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "waiting_list_entry_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "doctor_profile_id" UUID NOT NULL,
  "slot_starts_at" TIMESTAMPTZ(3) NOT NULL,
  "slot_ends_at" TIMESTAMPTZ(3) NOT NULL,
  "hold_id" UUID,
  "appointment_id" UUID,
  "status" "WaitlistOfferStatus" NOT NULL DEFAULT 'OFFER_SENT',
  "idempotency_key" VARCHAR(180) NOT NULL,
  "offered_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "responded_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "waiting_list_offers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "waiting_list_offers_tenant_entry_fkey"
    FOREIGN KEY ("tenant_id", "waiting_list_entry_id")
    REFERENCES "waiting_list_entries"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "waiting_list_offers_tenant_appt_fkey"
    FOREIGN KEY ("tenant_id", "appointment_id")
    REFERENCES "appointments"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "waiting_list_offers_tenant_id_id_key"
  ON "waiting_list_offers"("tenant_id", "id");

CREATE UNIQUE INDEX "waiting_list_offers_tenant_id_idempotency_key_key"
  ON "waiting_list_offers"("tenant_id", "idempotency_key");

CREATE INDEX "waiting_list_offers_tenant_entry_offered_idx"
  ON "waiting_list_offers"("tenant_id", "waiting_list_entry_id", "offered_at" DESC);

CREATE INDEX "waiting_list_offers_tenant_status_expires_idx"
  ON "waiting_list_offers"("tenant_id", "status", "expires_at");

CREATE INDEX "waiting_list_offers_tenant_doc_slot_status_idx"
  ON "waiting_list_offers"("tenant_id", "doctor_profile_id", "slot_starts_at", "status");

-- 3. Patient check-ins ---------------------------------------------------------
CREATE TABLE "patient_check_ins" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "appointment_id" UUID NOT NULL,
  "patient_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "method" "CheckInMethod" NOT NULL DEFAULT 'RECEPTION',
  "checked_in_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "checked_in_by" UUID,
  "checked_out_at" TIMESTAMPTZ(3),
  "checked_out_by" UUID,
  "is_late" BOOLEAN NOT NULL DEFAULT false,
  "is_early" BOOLEAN NOT NULL DEFAULT false,
  "previous_queue_status" VARCHAR(24),
  "notes" VARCHAR(240),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "patient_check_ins_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "patient_check_ins_tenant_appt_fkey"
    FOREIGN KEY ("tenant_id", "appointment_id")
    REFERENCES "appointments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "patient_check_ins_tenant_patient_fkey"
    FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "patient_check_ins_tenant_branch_fkey"
    FOREIGN KEY ("tenant_id", "branch_id")
    REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "patient_check_ins_tenant_id_id_key"
  ON "patient_check_ins"("tenant_id", "id");

CREATE UNIQUE INDEX "patient_check_ins_appointment_id_key"
  ON "patient_check_ins"("appointment_id");

CREATE UNIQUE INDEX "patient_check_ins_tenant_id_appointment_id_key"
  ON "patient_check_ins"("tenant_id", "appointment_id");

CREATE INDEX "patient_check_ins_tenant_branch_checked_in_idx"
  ON "patient_check_ins"("tenant_id", "branch_id", "checked_in_at" DESC);

-- 4. Daily queue sequences -----------------------------------------------------
CREATE TABLE "queue_sequences" (
  "tenant_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "doctor_profile_id" UUID NOT NULL,
  "date_key" CHAR(8) NOT NULL,
  "last_value" INTEGER NOT NULL DEFAULT 0,

  CONSTRAINT "queue_sequences_pkey" PRIMARY KEY ("tenant_id", "branch_id", "doctor_profile_id", "date_key"),
  CONSTRAINT "queue_sequences_tenant_branch_fkey"
    FOREIGN KEY ("tenant_id", "branch_id")
    REFERENCES "branches"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "queue_sequences_tenant_doctor_fkey"
    FOREIGN KEY ("tenant_id", "doctor_profile_id")
    REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- 5. Daily patient queue entries -----------------------------------------------
CREATE TABLE "queue_entries" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "doctor_profile_id" UUID NOT NULL,
  "appointment_id" UUID NOT NULL,
  "patient_id" UUID NOT NULL,
  "date_key" CHAR(8) NOT NULL,
  "queue_number" INTEGER NOT NULL,
  "priority" "QueuePriority" NOT NULL DEFAULT 'NORMAL',
  "priority_reason" VARCHAR(240),
  "status" "QueueStatus" NOT NULL DEFAULT 'WAITING',
  "arrival_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "called_at" TIMESTAMPTZ(3),
  "called_by" UUID,
  "consultation_started_at" TIMESTAMPTZ(3),
  "completed_at" TIMESTAMPTZ(3),
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "queue_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "queue_entries_number_positive_check" CHECK ("queue_number" > 0),
  CONSTRAINT "queue_entries_tenant_branch_fkey"
    FOREIGN KEY ("tenant_id", "branch_id")
    REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "queue_entries_tenant_doctor_fkey"
    FOREIGN KEY ("tenant_id", "doctor_profile_id")
    REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "queue_entries_tenant_appt_fkey"
    FOREIGN KEY ("tenant_id", "appointment_id")
    REFERENCES "appointments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "queue_entries_tenant_patient_fkey"
    FOREIGN KEY ("tenant_id", "patient_id")
    REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "queue_entries_tenant_id_id_key"
  ON "queue_entries"("tenant_id", "id");

CREATE UNIQUE INDEX "queue_entries_appointment_id_key"
  ON "queue_entries"("appointment_id");

CREATE UNIQUE INDEX "queue_entries_tenant_id_appointment_id_key"
  ON "queue_entries"("tenant_id", "appointment_id");

CREATE UNIQUE INDEX "queue_entries_tenant_branch_doc_date_num_key"
  ON "queue_entries"("tenant_id", "branch_id", "doctor_profile_id", "date_key", "queue_number");

CREATE INDEX "queue_entries_tenant_branch_date_status_idx"
  ON "queue_entries"("tenant_id", "branch_id", "date_key", "status");

CREATE INDEX "queue_entries_tenant_doc_date_status_prio_arr_idx"
  ON "queue_entries"("tenant_id", "doctor_profile_id", "date_key", "status", "priority", "arrival_at");

-- 6. No-show reviews -----------------------------------------------------------
CREATE TABLE "no_show_reviews" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "appointment_id" UUID NOT NULL,
  "status" "NoShowReviewStatus" NOT NULL DEFAULT 'ELIGIBLE_FOR_REVIEW',
  "reason" "NoShowReason",
  "notes" VARCHAR(500),
  "eligible_at" TIMESTAMPTZ(3) NOT NULL,
  "grace_period_minutes" INTEGER NOT NULL,
  "reviewed_by" UUID,
  "reviewed_at" TIMESTAMPTZ(3),
  "follow_up_sent_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "no_show_reviews_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "no_show_reviews_tenant_appt_fkey"
    FOREIGN KEY ("tenant_id", "appointment_id")
    REFERENCES "appointments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "no_show_reviews_tenant_id_id_key"
  ON "no_show_reviews"("tenant_id", "id");

CREATE UNIQUE INDEX "no_show_reviews_appointment_id_key"
  ON "no_show_reviews"("appointment_id");

CREATE UNIQUE INDEX "no_show_reviews_tenant_id_appointment_id_key"
  ON "no_show_reviews"("tenant_id", "appointment_id");

CREATE INDEX "no_show_reviews_tenant_status_eligible_idx"
  ON "no_show_reviews"("tenant_id", "status", "eligible_at");

-- Privileges ------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON waiting_list_entries TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON waiting_list_offers TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON patient_check_ins TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON queue_sequences TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON queue_entries TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON no_show_reviews TO clinic_app;

-- Row-Level Security ----------------------------------------------------------
ALTER TABLE public.waiting_list_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.waiting_list_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.waiting_list_entries
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.waiting_list_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.waiting_list_offers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.waiting_list_offers
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.patient_check_ins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_check_ins FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.patient_check_ins
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.queue_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.queue_sequences FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.queue_sequences
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.queue_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.queue_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.queue_entries
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.no_show_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.no_show_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.no_show_reviews
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

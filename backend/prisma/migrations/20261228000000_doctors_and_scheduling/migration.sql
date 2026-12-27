-- CreateEnum
CREATE TYPE "RequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ScheduleKind" AS ENUM ('WEEKLY', 'OVERRIDE');

-- CreateEnum
CREATE TYPE "BreakKind" AS ENUM ('LUNCH', 'TEA', 'PERSONAL', 'CUSTOM');

-- CreateEnum
CREATE TYPE "LeaveDuration" AS ENUM ('FULL_DAY', 'HALF_DAY', 'CUSTOM');

-- CreateEnum
CREATE TYPE "LeaveCategory" AS ENUM ('EMERGENCY', 'PERSONAL', 'MEDICAL', 'OTHER');

-- CreateEnum
CREATE TYPE "DoctorSelfService" AS ENUM ('NONE', 'APPROVAL', 'DIRECT');

-- AlterTable
ALTER TABLE "memberships" ADD COLUMN     "manages_schedules" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "doctor_profiles" ADD COLUMN     "buffer_minutes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "description" VARCHAR(2000),
ADD COLUMN     "is_active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "qualification" VARCHAR(200),
ADD COLUMN     "slot_interval_minutes" INTEGER;

-- CreateTable
CREATE TABLE "doctor_photos" (
    "doctor_profile_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "content_type" VARCHAR(20) NOT NULL,
    "bytes" BYTEA NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "doctor_photos_pkey" PRIMARY KEY ("doctor_profile_id")
);

-- CreateTable
CREATE TABLE "doctor_schedules" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "doctor_profile_id" UUID NOT NULL,
    "kind" "ScheduleKind" NOT NULL DEFAULT 'WEEKLY',
    "status" "RequestStatus" NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "consultation_minutes" INTEGER,
    "buffer_minutes" INTEGER,
    "slot_interval_minutes" INTEGER,
    "note" VARCHAR(500),
    "requested_by" UUID NOT NULL,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "doctor_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "doctor_schedule_sessions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "weekday" SMALLINT NOT NULL,
    "start_minute" SMALLINT NOT NULL,
    "end_minute" SMALLINT NOT NULL,

    CONSTRAINT "doctor_schedule_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "doctor_breaks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "kind" "BreakKind" NOT NULL,
    "label" VARCHAR(80),
    "start_minute" SMALLINT NOT NULL,
    "end_minute" SMALLINT NOT NULL,

    CONSTRAINT "doctor_breaks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "doctor_leaves" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "doctor_profile_id" UUID NOT NULL,
    "duration" "LeaveDuration" NOT NULL,
    "category" "LeaveCategory" NOT NULL,
    "status" "RequestStatus" NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "start_minute" SMALLINT NOT NULL,
    "end_minute" SMALLINT NOT NULL,
    "note" VARCHAR(500),
    "requested_by" UUID NOT NULL,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "doctor_leaves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinic_holidays" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID,
    "date" DATE NOT NULL,
    "is_annual" BOOLEAN NOT NULL DEFAULT false,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(500),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clinic_holidays_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_changes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "doctor_profile_id" UUID NOT NULL,
    "action" VARCHAR(80) NOT NULL,
    "entity_id" UUID NOT NULL,
    "snapshot" JSONB NOT NULL,
    "actor_id" UUID NOT NULL,
    "actor_name" VARCHAR(160) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "schedule_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_holds" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "doctor_profile_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scheduling_settings" (
    "tenant_id" UUID NOT NULL,
    "doctor_leave" "DoctorSelfService" NOT NULL DEFAULT 'APPROVAL',
    "doctor_schedule" "DoctorSelfService" NOT NULL DEFAULT 'APPROVAL',
    "half_day_minute" SMALLINT NOT NULL DEFAULT 780,
    "allow_duplicate_registration" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scheduling_settings_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "doctor_photos_tenant_id_doctor_profile_id_key" ON "doctor_photos"("tenant_id", "doctor_profile_id");

-- CreateIndex
CREATE INDEX "doctor_schedules_tenant_id_doctor_profile_id_status_effecti_idx" ON "doctor_schedules"("tenant_id", "doctor_profile_id", "status", "effective_from");

-- CreateIndex
CREATE INDEX "doctor_schedules_tenant_id_status_created_at_idx" ON "doctor_schedules"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "doctor_schedules_tenant_id_id_key" ON "doctor_schedules"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "doctor_schedule_sessions_tenant_id_schedule_id_idx" ON "doctor_schedule_sessions"("tenant_id", "schedule_id");

-- CreateIndex
CREATE INDEX "doctor_schedule_sessions_tenant_id_branch_id_idx" ON "doctor_schedule_sessions"("tenant_id", "branch_id");

-- CreateIndex
CREATE UNIQUE INDEX "doctor_schedule_sessions_tenant_id_id_key" ON "doctor_schedule_sessions"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "doctor_breaks_tenant_id_session_id_idx" ON "doctor_breaks"("tenant_id", "session_id");

-- CreateIndex
CREATE INDEX "doctor_leaves_tenant_id_doctor_profile_id_start_date_idx" ON "doctor_leaves"("tenant_id", "doctor_profile_id", "start_date");

-- CreateIndex
CREATE INDEX "doctor_leaves_tenant_id_status_start_date_idx" ON "doctor_leaves"("tenant_id", "status", "start_date");

-- CreateIndex
CREATE UNIQUE INDEX "doctor_leaves_tenant_id_id_key" ON "doctor_leaves"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "clinic_holidays_tenant_id_date_idx" ON "clinic_holidays"("tenant_id", "date");

-- CreateIndex
CREATE INDEX "clinic_holidays_tenant_id_branch_id_idx" ON "clinic_holidays"("tenant_id", "branch_id");

-- CreateIndex
CREATE INDEX "schedule_changes_tenant_id_doctor_profile_id_created_at_idx" ON "schedule_changes"("tenant_id", "doctor_profile_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "appointment_holds_tenant_id_doctor_profile_id_starts_at_idx" ON "appointment_holds"("tenant_id", "doctor_profile_id", "starts_at");

-- CreateIndex
CREATE INDEX "appointment_holds_tenant_id_branch_id_idx" ON "appointment_holds"("tenant_id", "branch_id");

-- AddForeignKey
ALTER TABLE "doctor_photos" ADD CONSTRAINT "doctor_photos_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_schedules" ADD CONSTRAINT "doctor_schedules_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_schedule_sessions" ADD CONSTRAINT "doctor_schedule_sessions_tenant_id_schedule_id_fkey" FOREIGN KEY ("tenant_id", "schedule_id") REFERENCES "doctor_schedules"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_schedule_sessions" ADD CONSTRAINT "doctor_schedule_sessions_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_breaks" ADD CONSTRAINT "doctor_breaks_tenant_id_session_id_fkey" FOREIGN KEY ("tenant_id", "session_id") REFERENCES "doctor_schedule_sessions"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doctor_leaves" ADD CONSTRAINT "doctor_leaves_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_holidays" ADD CONSTRAINT "clinic_holidays_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_holidays" ADD CONSTRAINT "clinic_holidays_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_changes" ADD CONSTRAINT "schedule_changes_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_holds" ADD CONSTRAINT "appointment_holds_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_holds" ADD CONSTRAINT "appointment_holds_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduling_settings" ADD CONSTRAINT "scheduling_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Data rules ------------------------------------------------------------------

-- Lets a GiST index compare UUIDs and numbers next to ranges. Trusted: needs no superuser.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE doctor_profiles
  ADD CONSTRAINT doctor_profiles_buffer_range CHECK (buffer_minutes BETWEEN 0 AND 120),
  ADD CONSTRAINT doctor_profiles_interval_range CHECK (slot_interval_minutes BETWEEN 5 AND 480);

ALTER TABLE doctor_schedules
  ADD CONSTRAINT doctor_schedules_dates CHECK (effective_to >= effective_from),
  ADD CONSTRAINT doctor_schedules_override_one_day CHECK (kind = 'WEEKLY' OR effective_to IS NOT DISTINCT FROM effective_from),
  ADD CONSTRAINT doctor_schedules_minutes_range CHECK (
    consultation_minutes BETWEEN 5 AND 240 AND buffer_minutes BETWEEN 0 AND 120 AND slot_interval_minutes BETWEEN 5 AND 480);
CREATE UNIQUE INDEX doctor_schedules_one_override ON doctor_schedules (tenant_id, doctor_profile_id, effective_from, status)
  WHERE kind = 'OVERRIDE' AND status IN ('PENDING', 'APPROVED');
CREATE UNIQUE INDEX doctor_schedules_one_request ON doctor_schedules (tenant_id, doctor_profile_id)
  WHERE kind = 'WEEKLY' AND status = 'PENDING';

ALTER TABLE doctor_schedule_sessions
  ADD CONSTRAINT doctor_schedule_sessions_weekday CHECK (weekday BETWEEN 1 AND 7),
  ADD CONSTRAINT doctor_schedule_sessions_times CHECK (start_minute >= 0 AND end_minute <= 1440 AND start_minute < end_minute),
  ADD CONSTRAINT doctor_schedule_sessions_no_overlap EXCLUDE USING gist (
    schedule_id WITH =, weekday WITH =, int4range(start_minute, end_minute) WITH &&);

ALTER TABLE doctor_breaks
  ADD CONSTRAINT doctor_breaks_times CHECK (start_minute >= 0 AND end_minute <= 1440 AND start_minute < end_minute),
  ADD CONSTRAINT doctor_breaks_no_overlap EXCLUDE USING gist (
    session_id WITH =, int4range(start_minute, end_minute) WITH &&);

ALTER TABLE doctor_leaves
  ADD CONSTRAINT doctor_leaves_dates CHECK (end_date = start_date OR (end_date > start_date AND duration = 'FULL_DAY')),
  ADD CONSTRAINT doctor_leaves_times CHECK (start_minute >= 0 AND end_minute <= 1440 AND start_minute < end_minute),
  ADD CONSTRAINT doctor_leaves_no_overlap EXCLUDE USING gist (
    tenant_id WITH =, doctor_profile_id WITH =,
    tsrange(start_date + make_interval(mins => start_minute), end_date + make_interval(mins => end_minute)) WITH &&
  ) WHERE (status IN ('PENDING', 'APPROVED'));

CREATE UNIQUE INDEX clinic_holidays_one_per_day ON clinic_holidays (tenant_id, date) WHERE branch_id IS NULL;
CREATE UNIQUE INDEX clinic_holidays_one_per_branch_day ON clinic_holidays (tenant_id, branch_id, date) WHERE branch_id IS NOT NULL;

ALTER TABLE scheduling_settings
  ADD CONSTRAINT scheduling_settings_half_day CHECK (half_day_minute BETWEEN 1 AND 1439);

-- One doctor, one patient at a time. The application checks first and also keeps the buffer;
-- these hold even if it does not.
ALTER TABLE appointments ADD CONSTRAINT appointments_no_overlap EXCLUDE USING gist (
  tenant_id WITH =, doctor_profile_id WITH =, tstzrange(starts_at, ends_at) WITH &&
) WHERE (status IN ('REQUESTED', 'CONFIRMED'));
ALTER TABLE appointment_holds
  ADD CONSTRAINT appointment_holds_time_order CHECK (ends_at > starts_at),
  ADD CONSTRAINT appointment_holds_no_overlap EXCLUDE USING gist (
    tenant_id WITH =, doctor_profile_id WITH =, tstzrange(starts_at, ends_at) WITH &&);

-- Privileges --------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON doctor_schedules, doctor_leaves, scheduling_settings TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON doctor_photos, doctor_breaks, clinic_holidays TO clinic_app;
GRANT SELECT, INSERT, DELETE ON doctor_schedule_sessions, appointment_holds TO clinic_app;
-- Append-only
GRANT SELECT, INSERT ON schedule_changes TO clinic_app;

-- Row-Level Security --------------------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'doctor_photos', 'doctor_schedules', 'doctor_schedule_sessions', 'doctor_breaks', 'doctor_leaves',
    'clinic_holidays', 'schedule_changes', 'appointment_holds', 'scheduling_settings'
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

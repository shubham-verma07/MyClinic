-- Phase 3: Appointment booking, approval lifecycle, reschedule/cancel history,
-- idempotency records, and notification outbox extensions.

-- CreateEnum
CREATE TYPE "AppointmentSource" AS ENUM ('ADMIN', 'RECEPTIONIST', 'INTERNAL_API', 'WHATSAPP', 'ONLINE');

-- CreateEnum
CREATE TYPE "HoldKind" AS ENUM ('CHECKOUT', 'APPROVAL', 'RESCHEDULE');

-- CreateEnum
CREATE TYPE "PatientGender" AS ENUM ('FEMALE', 'MALE', 'OTHER', 'PREFER_NOT_TO_SAY');

-- AlterEnum
ALTER TYPE "NotificationStatus" ADD VALUE 'DEAD';
ALTER TYPE "NotificationStatus" ADD VALUE 'SKIPPED';

-- AlterEnum
ALTER TYPE "PatientAccessAction" ADD VALUE 'MERGE';

-- Replace AppointmentStatus atomically so RESCHEDULE_REQUESTED can be used in the
-- exclusion constraint within the same migration transaction.
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_no_overlap";
ALTER TABLE "appointments" ALTER COLUMN "status" DROP DEFAULT;

CREATE TYPE "AppointmentStatus_new" AS ENUM (
  'PENDING_APPROVAL',
  'CONFIRMED',
  'REJECTED',
  'RESCHEDULE_REQUESTED',
  'CANCELLED',
  'COMPLETED',
  'NO_SHOW',
  'EXPIRED'
);

ALTER TABLE "appointments"
  ALTER COLUMN "status" TYPE "AppointmentStatus_new"
  USING (
    CASE WHEN "status"::text = 'REQUESTED' THEN 'PENDING_APPROVAL' ELSE "status"::text END
  )::"AppointmentStatus_new";

DROP TYPE "AppointmentStatus";
ALTER TYPE "AppointmentStatus_new" RENAME TO "AppointmentStatus";
ALTER TABLE "appointments" ALTER COLUMN "status" SET DEFAULT 'PENDING_APPROVAL';

-- AlterTable: clinics (globally collision-free code backfill from slug)
ALTER TABLE "clinics" ADD COLUMN "code" VARCHAR(10);

DO $$
DECLARE
  r RECORD;
  base TEXT;
  candidate TEXT;
  digits TEXT;
  tmp INTEGER;
  n INTEGER;
BEGIN
  CREATE TEMP TABLE _used_clinic_codes (code VARCHAR(10) PRIMARY KEY) ON COMMIT DROP;

  FOR r IN
    SELECT id, slug
    FROM "clinics"
    ORDER BY created_at, id
  LOOP
    base := regexp_replace(upper(r.slug), '[^A-Z0-9]', '', 'g');
    IF length(base) < 2 THEN
      base := rpad(base, 2, 'X');
    END IF;
    base := left(base, 10);
    candidate := base;
    n := 1;

    WHILE EXISTS (SELECT 1 FROM _used_clinic_codes WHERE code = candidate) LOOP
      digits := '';
      tmp := n;
      WHILE tmp > 0 LOOP
        digits := substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', (tmp % 36) + 1, 1) || digits;
        tmp := tmp / 36;
      END LOOP;
      IF length(digits) = 1 THEN
        digits := '0' || digits;
      END IF;
      IF length(digits) > 10 THEN
        RAISE EXCEPTION 'exhausted clinic code suffixes for slug %', r.slug;
      END IF;
      candidate := left(base, 10 - length(digits)) || digits;
      n := n + 1;
    END LOOP;

    INSERT INTO _used_clinic_codes (code) VALUES (candidate);
    UPDATE "clinics" SET "code" = candidate WHERE id = r.id;
  END LOOP;
END
$$;

ALTER TABLE "clinics" ALTER COLUMN "code" SET NOT NULL;

-- AlterTable: memberships
ALTER TABLE "memberships" ADD COLUMN "approves_appointments" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: patients
ALTER TABLE "patients"
  ADD COLUMN "address_line" VARCHAR(255),
  ADD COLUMN "city" VARCHAR(100),
  ADD COLUMN "date_of_birth" DATE,
  ADD COLUMN "email" VARCHAR(254),
  ADD COLUMN "gender" "PatientGender",
  ADD COLUMN "is_active" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "merged_into_id" UUID,
  ADD COLUMN "postal_code" VARCHAR(12),
  ADD COLUMN "state" VARCHAR(100);

-- AlterTable: appointments (backfill existing rows with LEGACY-YYYYMMDD-NNNNNN)
ALTER TABLE "appointments"
  ADD COLUMN "appointment_number" VARCHAR(32),
  ADD COLUMN "appointment_type" VARCHAR(60),
  ADD COLUMN "approval_expires_at" TIMESTAMPTZ(3),
  ADD COLUMN "cancellation_reason" VARCHAR(500),
  ADD COLUMN "cancelled_at" TIMESTAMPTZ(3),
  ADD COLUMN "cancelled_by" UUID,
  ADD COLUMN "completed_at" TIMESTAMPTZ(3),
  ADD COLUMN "created_by" UUID,
  ADD COLUMN "decided_at" TIMESTAMPTZ(3),
  ADD COLUMN "decided_by" UUID,
  ADD COLUMN "decision_reason" VARCHAR(500),
  ADD COLUMN "no_show_at" TIMESTAMPTZ(3),
  ADD COLUMN "notes" VARCHAR(500),
  ADD COLUMN "reschedule_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "source" "AppointmentSource" NOT NULL DEFAULT 'INTERNAL_API';

WITH numbered AS (
  SELECT
    id,
    'LEGACY-' || to_char(starts_at AT TIME ZONE 'UTC', 'YYYYMMDD') || '-' || lpad(
      ROW_NUMBER() OVER (
        PARTITION BY tenant_id, (starts_at AT TIME ZONE 'UTC')::date
        ORDER BY created_at, id
      )::text,
      6,
      '0'
    ) AS num
  FROM "appointments"
)
UPDATE "appointments" a
SET "appointment_number" = n.num
FROM numbered n
WHERE a.id = n.id;

ALTER TABLE "appointments" ALTER COLUMN "appointment_number" SET NOT NULL;

-- AlterTable: appointment_holds
ALTER TABLE "appointment_holds"
  ADD COLUMN "appointment_id" UUID,
  ADD COLUMN "kind" "HoldKind" NOT NULL DEFAULT 'CHECKOUT';

-- AlterTable: scheduling_settings
ALTER TABLE "scheduling_settings"
  ADD COLUMN "appointment_types" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "approval_expiry_minutes" INTEGER NOT NULL DEFAULT 15,
  ADD COLUMN "max_reschedules_per_appointment" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN "patient_cancel_cutoff_minutes" INTEGER NOT NULL DEFAULT 60,
  ADD COLUMN "require_approval_for_external" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "require_approval_for_staff" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "reschedule_policy" "DoctorSelfService" NOT NULL DEFAULT 'APPROVAL';

-- AlterTable: notification_jobs
ALTER TABLE "notification_jobs"
  ADD COLUMN "event_type" VARCHAR(80) NOT NULL DEFAULT 'legacy',
  ADD COLUMN "last_error" VARCHAR(500),
  ADD COLUMN "locked_at" TIMESTAMPTZ(3),
  ADD COLUMN "max_attempts" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN "processed_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "appointment_sequences" (
    "tenant_id" UUID NOT NULL,
    "date_key" CHAR(8) NOT NULL,
    "last_value" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "appointment_sequences_pkey" PRIMARY KEY ("tenant_id","date_key")
);

-- CreateTable
CREATE TABLE "appointment_status_logs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "from_status" "AppointmentStatus",
    "to_status" "AppointmentStatus" NOT NULL,
    "actor_type" "ActorType" NOT NULL,
    "actor_id" UUID,
    "actor_name" VARCHAR(160),
    "reason" VARCHAR(500),
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_status_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_reschedule_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "status" "RequestStatus" NOT NULL DEFAULT 'PENDING',
    "previous_status" "AppointmentStatus" NOT NULL,
    "initiated_by_role" VARCHAR(32) NOT NULL,
    "requested_by" UUID,
    "previous_branch_id" UUID NOT NULL,
    "previous_starts_at" TIMESTAMPTZ(3) NOT NULL,
    "previous_ends_at" TIMESTAMPTZ(3) NOT NULL,
    "proposed_branch_id" UUID NOT NULL,
    "proposed_starts_at" TIMESTAMPTZ(3) NOT NULL,
    "proposed_ends_at" TIMESTAMPTZ(3) NOT NULL,
    "hold_id" UUID,
    "reason" VARCHAR(500),
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" VARCHAR(500),
    "expires_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_reschedule_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_cancellations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "cancelled_by_role" VARCHAR(32) NOT NULL,
    "cancelled_by" UUID,
    "reason" VARCHAR(500) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_cancellations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_records" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "scope" VARCHAR(80) NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "status_code" INTEGER NOT NULL,
    "response_body" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "clinics_code_key" ON "clinics"("code");

-- CreateIndex
CREATE INDEX "patients_tenant_id_merged_into_id_idx" ON "patients"("tenant_id", "merged_into_id");

-- CreateIndex
CREATE UNIQUE INDEX "appointments_tenant_id_appointment_number_key" ON "appointments"("tenant_id", "appointment_number");

-- CreateIndex
CREATE INDEX "appointments_tenant_id_status_starts_at_idx" ON "appointments"("tenant_id", "status", "starts_at");

-- CreateIndex
CREATE INDEX "appointments_tenant_id_source_starts_at_idx" ON "appointments"("tenant_id", "source", "starts_at");

-- CreateIndex
CREATE INDEX "appointment_holds_tenant_id_appointment_id_idx" ON "appointment_holds"("tenant_id", "appointment_id");

-- CreateIndex
CREATE INDEX "appointment_status_logs_tenant_id_appointment_id_created_at_idx" ON "appointment_status_logs"("tenant_id", "appointment_id", "created_at");

-- CreateIndex
CREATE INDEX "appointment_reschedule_requests_tenant_id_appointment_id_cr_idx" ON "appointment_reschedule_requests"("tenant_id", "appointment_id", "created_at");

-- CreateIndex
CREATE INDEX "appointment_reschedule_requests_tenant_id_status_expires_at_idx" ON "appointment_reschedule_requests"("tenant_id", "status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "appointment_cancellations_tenant_id_appointment_id_key" ON "appointment_cancellations"("tenant_id", "appointment_id");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_records_tenant_id_scope_idempotency_key_key" ON "idempotency_records"("tenant_id", "scope", "idempotency_key");

-- CreateIndex
CREATE INDEX "idempotency_records_tenant_id_expires_at_idx" ON "idempotency_records"("tenant_id", "expires_at");

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_tenant_id_merged_into_id_fkey" FOREIGN KEY ("tenant_id", "merged_into_id") REFERENCES "patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_holds" ADD CONSTRAINT "appointment_holds_tenant_id_appointment_id_fkey" FOREIGN KEY ("tenant_id", "appointment_id") REFERENCES "appointments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_sequences" ADD CONSTRAINT "appointment_sequences_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_status_logs" ADD CONSTRAINT "appointment_status_logs_tenant_id_appointment_id_fkey" FOREIGN KEY ("tenant_id", "appointment_id") REFERENCES "appointments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_reschedule_requests" ADD CONSTRAINT "appointment_reschedule_requests_tenant_id_appointment_id_fkey" FOREIGN KEY ("tenant_id", "appointment_id") REFERENCES "appointments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_reschedule_requests" ADD CONSTRAINT "appointment_reschedule_requests_tenant_id_previous_branch__fkey" FOREIGN KEY ("tenant_id", "previous_branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_reschedule_requests" ADD CONSTRAINT "appointment_reschedule_requests_tenant_id_proposed_branch__fkey" FOREIGN KEY ("tenant_id", "proposed_branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_cancellations" ADD CONSTRAINT "appointment_cancellations_tenant_id_appointment_id_fkey" FOREIGN KEY ("tenant_id", "appointment_id") REFERENCES "appointments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Data rules ------------------------------------------------------------------

ALTER TABLE "clinics"
  ADD CONSTRAINT "clinics_code_format" CHECK (code ~ '^[A-Z0-9]{2,10}$');

ALTER TABLE "patients"
  ADD CONSTRAINT "patients_email_lowercase" CHECK (email IS NULL OR email = lower(email)),
  ADD CONSTRAINT "patients_no_self_merge" CHECK (merged_into_id IS NULL OR merged_into_id <> id);

ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_reschedule_count_non_negative" CHECK (reschedule_count >= 0),
  ADD CONSTRAINT "appointments_no_overlap" EXCLUDE USING gist (
    tenant_id WITH =, doctor_profile_id WITH =, tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (status IN ('PENDING_APPROVAL', 'CONFIRMED', 'RESCHEDULE_REQUESTED'));

CREATE INDEX "appointments_pending_approval_expiry_idx"
  ON "appointments"("tenant_id", "status", "approval_expires_at")
  WHERE status = 'PENDING_APPROVAL';

CREATE UNIQUE INDEX "appointment_reschedule_requests_one_pending"
  ON "appointment_reschedule_requests"("tenant_id", "appointment_id")
  WHERE status = 'PENDING';

ALTER TABLE "appointment_reschedule_requests"
  ADD CONSTRAINT "reschedule_previous_time_order" CHECK (previous_ends_at > previous_starts_at),
  ADD CONSTRAINT "reschedule_proposed_time_order" CHECK (proposed_ends_at > proposed_starts_at);

ALTER TABLE "scheduling_settings"
  ADD CONSTRAINT "scheduling_settings_approval_expiry" CHECK (approval_expiry_minutes BETWEEN 5 AND 1440),
  ADD CONSTRAINT "scheduling_settings_max_reschedules" CHECK (max_reschedules_per_appointment BETWEEN 0 AND 20),
  ADD CONSTRAINT "scheduling_settings_cancel_cutoff" CHECK (patient_cancel_cutoff_minutes BETWEEN 0 AND 10080);

ALTER TABLE "notification_jobs"
  ADD CONSTRAINT "notification_jobs_max_attempts_positive" CHECK (max_attempts >= 1);

-- Immutability triggers -------------------------------------------------------

-- Lets SECURITY DEFINER triggers owned by the migration role read appointments
-- under FORCE ROW LEVEL SECURITY even if the owner lacks SUPERUSER/BYPASSRLS.
CREATE POLICY appointments_owner_select ON public.appointments
  FOR SELECT TO CURRENT_USER USING (true);

-- SECURITY DEFINER lets this inspect public.appointments even when called from
-- platform scope (where tenant_isolation hides appointment rows).
CREATE FUNCTION app.protect_clinic_code() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code
     AND EXISTS (SELECT 1 FROM public.appointments WHERE tenant_id = NEW.id) THEN
    RAISE EXCEPTION 'clinic code cannot be changed after appointments exist'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER clinics_protect_code BEFORE UPDATE OF code ON clinics
  FOR EACH ROW EXECUTE FUNCTION app.protect_clinic_code();

CREATE FUNCTION app.protect_appointment_number() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.appointment_number IS DISTINCT FROM OLD.appointment_number THEN
    RAISE EXCEPTION 'appointment_number cannot be changed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER appointments_protect_number BEFORE UPDATE OF appointment_number ON appointments
  FOR EACH ROW EXECUTE FUNCTION app.protect_appointment_number();

-- Privileges ------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON appointment_sequences, appointment_reschedule_requests TO clinic_app;
-- Append-only
GRANT SELECT, INSERT ON appointment_status_logs, appointment_cancellations TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_records TO clinic_app;

-- Row-Level Security ----------------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'appointment_sequences',
    'appointment_status_logs',
    'appointment_reschedule_requests',
    'appointment_cancellations',
    'idempotency_records'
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

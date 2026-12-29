-- Phase 5: Google Calendar OAuth integration, two-way synchronization, watch channels,
-- normalized external busy periods, conflict detection, and append-only sync logs.

-- AlterEnum
ALTER TYPE "IntegrationStatus" ADD VALUE 'CONNECTING';
ALTER TYPE "IntegrationStatus" ADD VALUE 'SYNCING';
ALTER TYPE "IntegrationStatus" ADD VALUE 'AUTH_EXPIRED';
ALTER TYPE "IntegrationStatus" ADD VALUE 'PERMISSION_REVOKED';

-- CreateEnum
CREATE TYPE "CalendarEventPrivacy" AS ENUM ('REFERENCE_ONLY', 'INCLUDE_TYPE', 'INCLUDE_PATIENT_FIRST_NAME');

-- CreateEnum
CREATE TYPE "CalendarCancelPolicy" AS ENUM ('DELETE', 'MARK_CANCELLED');

-- CreateEnum
CREATE TYPE "CalendarUnavailablePolicy" AS ENUM ('WARN', 'BLOCK');

-- CreateEnum
CREATE TYPE "CalendarSyncDirection" AS ENUM ('OUTBOUND', 'INBOUND', 'FULL', 'WATCH_RENEW', 'TOKEN_REFRESH');

-- CreateEnum
CREATE TYPE "CalendarSyncStatus" AS ENUM ('PENDING', 'SYNCED', 'CONFLICT', 'FAILED', 'DELETED');

-- CreateEnum
CREATE TYPE "CalendarJobType" AS ENUM (
  'EVENT_CREATE',
  'EVENT_UPDATE',
  'EVENT_CANCEL',
  'EXTERNAL_SYNC',
  'FULL_RECONCILE',
  'WATCH_RENEW',
  'TOKEN_REFRESH',
  'CONFLICT_DETECT'
);

-- CreateEnum
CREATE TYPE "CalendarJobStatus" AS ENUM ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'DEAD');

-- CreateEnum
CREATE TYPE "CalendarConflictStatus" AS ENUM ('OPEN', 'RESOLVED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "CalendarConflictKind" AS ENUM ('EXTERNAL_EVENT_OVERLAP', 'EXTERNAL_EVENT_MOVED', 'SYNC_FAILURE');

-- AlterTable: google_calendar_accounts
ALTER TABLE "google_calendar_accounts"
  ADD COLUMN "google_account_sub" VARCHAR(255),
  ADD COLUMN "calendar_name" VARCHAR(255),
  ADD COLUMN "calendar_timezone" VARCHAR(64),
  ADD COLUMN "access_token_encrypted" BYTEA,
  ADD COLUMN "access_token_expires_at" TIMESTAMPTZ(3),
  ADD COLUMN "encryption_key_version" INTEGER,
  ADD COLUMN "granted_scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "auto_sync_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "event_privacy_mode" "CalendarEventPrivacy" NOT NULL DEFAULT 'REFERENCE_ONLY',
  ADD COLUMN "cancel_policy" "CalendarCancelPolicy" NOT NULL DEFAULT 'DELETE',
  ADD COLUMN "unavailable_policy" "CalendarUnavailablePolicy" NOT NULL DEFAULT 'WARN',
  ADD COLUMN "last_sync_at" TIMESTAMPTZ(3),
  ADD COLUMN "last_sync_error" VARCHAR(500),
  ADD COLUMN "last_sync_error_code" VARCHAR(80),
  ADD COLUMN "connected_at" TIMESTAMPTZ(3),
  ADD COLUMN "disconnected_at" TIMESTAMPTZ(3),
  ADD COLUMN "revoked_at" TIMESTAMPTZ(3);

ALTER TABLE "google_calendar_accounts" ALTER COLUMN "calendar_id" SET DEFAULT 'primary';

-- CreateTable
CREATE TABLE "google_calendar_selections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "doctor_profile_id" UUID NOT NULL,
    "google_calendar_id" VARCHAR(255) NOT NULL,
    "summary" VARCHAR(255) NOT NULL,
    "time_zone" VARCHAR(64),
    "access_role" VARCHAR(32) NOT NULL DEFAULT 'owner',
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "is_selected" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "google_calendar_selections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "doctor_profile_id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "google_calendar_id" VARCHAR(255) NOT NULL,
    "google_event_id" VARCHAR(255) NOT NULL,
    "ical_uid" VARCHAR(255),
    "etag" VARCHAR(255),
    "payload_hash" CHAR(64),
    "sync_status" "CalendarSyncStatus" NOT NULL DEFAULT 'PENDING',
    "last_synced_at" TIMESTAMPTZ(3),
    "last_error" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "calendar_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_calendar_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "doctor_profile_id" UUID NOT NULL,
    "google_calendar_id" VARCHAR(255) NOT NULL,
    "google_event_id" VARCHAR(255) NOT NULL,
    "recurring_event_id" VARCHAR(255),
    "etag" VARCHAR(255),
    "status" VARCHAR(20) NOT NULL DEFAULT 'confirmed',
    "transparency" VARCHAR(20) NOT NULL DEFAULT 'opaque',
    "is_all_day" BOOLEAN NOT NULL DEFAULT false,
    "starts_at" TIMESTAMPTZ(3),
    "ends_at" TIMESTAMPTZ(3),
    "original_timezone" VARCHAR(64),
    "recurrence" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "original_start_at" TIMESTAMPTZ(3),
    "is_docdin_managed" BOOLEAN NOT NULL DEFAULT false,
    "has_private_visibility" BOOLEAN NOT NULL DEFAULT false,
    "title_summary" VARCHAR(120),
    "source_updated_at" TIMESTAMPTZ(3),
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_calendar_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_calendar_busy_periods" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "doctor_profile_id" UUID NOT NULL,
    "external_event_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "is_all_day" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_calendar_busy_periods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_sync_states" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "doctor_profile_id" UUID NOT NULL,
    "google_calendar_id" VARCHAR(255) NOT NULL,
    "sync_token" TEXT,
    "page_token" TEXT,
    "last_full_sync_at" TIMESTAMPTZ(3),
    "last_incremental_sync_at" TIMESTAMPTZ(3),
    "last_sync_status" "CalendarSyncStatus" NOT NULL DEFAULT 'PENDING',
    "last_error" VARCHAR(500),
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "horizon_end" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "calendar_sync_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_watch_channels" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "doctor_profile_id" UUID NOT NULL,
    "google_calendar_id" VARCHAR(255) NOT NULL,
    "channel_id" VARCHAR(128) NOT NULL,
    "resource_id" VARCHAR(255),
    "resource_uri" VARCHAR(500),
    "channel_token_hash" CHAR(64) NOT NULL,
    "webhook_address" VARCHAR(500) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_notification_at" TIMESTAMPTZ(3),
    "last_resource_state" VARCHAR(32),
    "stopped_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "calendar_watch_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_sync_jobs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID,
    "doctor_profile_id" UUID NOT NULL,
    "appointment_id" UUID,
    "job_type" "CalendarJobType" NOT NULL,
    "direction" "CalendarSyncDirection" NOT NULL,
    "dedupe_key" VARCHAR(160) NOT NULL,
    "status" "CalendarJobStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 5,
    "bullmq_job_id" VARCHAR(160),
    "payload" JSONB NOT NULL DEFAULT '{}',
    "last_error" VARCHAR(500),
    "scheduled_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "calendar_sync_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_conflicts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "doctor_profile_id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "external_event_id" UUID,
    "kind" "CalendarConflictKind" NOT NULL DEFAULT 'EXTERNAL_EVENT_OVERLAP',
    "status" "CalendarConflictStatus" NOT NULL DEFAULT 'OPEN',
    "appointment_starts_at" TIMESTAMPTZ(3) NOT NULL,
    "appointment_ends_at" TIMESTAMPTZ(3) NOT NULL,
    "external_starts_at" TIMESTAMPTZ(3),
    "external_ends_at" TIMESTAMPTZ(3),
    "resolution_note" VARCHAR(500),
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "calendar_conflicts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_sync_logs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "doctor_profile_id" UUID NOT NULL,
    "job_id" UUID,
    "direction" "CalendarSyncDirection" NOT NULL,
    "action" VARCHAR(80) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "items_processed" INTEGER NOT NULL DEFAULT 0,
    "error_code" VARCHAR(80),
    "error_message" VARCHAR(500),
    "duration_ms" INTEGER,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "calendar_sync_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "google_calendar_accounts_tenant_id_id_key" ON "google_calendar_accounts"("tenant_id", "id");
CREATE INDEX "google_calendar_accounts_tenant_id_status_idx" ON "google_calendar_accounts"("tenant_id", "status");

CREATE UNIQUE INDEX "google_calendar_selections_tenant_id_integration_id_google__key" ON "google_calendar_selections"("tenant_id", "integration_id", "google_calendar_id");
CREATE INDEX "google_calendar_selections_tenant_id_doctor_profile_id_idx" ON "google_calendar_selections"("tenant_id", "doctor_profile_id");

CREATE UNIQUE INDEX "calendar_events_tenant_id_appointment_id_integration_id_key" ON "calendar_events"("tenant_id", "appointment_id", "integration_id");
CREATE UNIQUE INDEX "calendar_events_tenant_id_google_calendar_id_google_event_i_key" ON "calendar_events"("tenant_id", "google_calendar_id", "google_event_id");
CREATE INDEX "calendar_events_tenant_id_doctor_profile_id_sync_status_idx" ON "calendar_events"("tenant_id", "doctor_profile_id", "sync_status");

CREATE UNIQUE INDEX "external_calendar_events_tenant_id_id_key" ON "external_calendar_events"("tenant_id", "id");
CREATE UNIQUE INDEX "external_calendar_events_tenant_id_integration_id_google_ca_key" ON "external_calendar_events"("tenant_id", "integration_id", "google_calendar_id", "google_event_id");
CREATE INDEX "external_calendar_events_tenant_id_doctor_profile_id_starts_idx" ON "external_calendar_events"("tenant_id", "doctor_profile_id", "starts_at", "ends_at");
CREATE INDEX "external_calendar_events_tenant_id_integration_id_recurring_idx" ON "external_calendar_events"("tenant_id", "integration_id", "recurring_event_id");

CREATE INDEX "external_calendar_busy_periods_tenant_id_doctor_profile_id__idx" ON "external_calendar_busy_periods"("tenant_id", "doctor_profile_id", "starts_at", "ends_at");
CREATE INDEX "external_calendar_busy_periods_tenant_id_external_event_id_idx" ON "external_calendar_busy_periods"("tenant_id", "external_event_id");

CREATE UNIQUE INDEX "calendar_sync_states_tenant_id_integration_id_google_calend_key" ON "calendar_sync_states"("tenant_id", "integration_id", "google_calendar_id");
CREATE INDEX "calendar_sync_states_tenant_id_doctor_profile_id_idx" ON "calendar_sync_states"("tenant_id", "doctor_profile_id");

CREATE UNIQUE INDEX "calendar_watch_channels_channel_id_key" ON "calendar_watch_channels"("channel_id");
CREATE INDEX "calendar_watch_channels_tenant_id_integration_id_is_active_idx" ON "calendar_watch_channels"("tenant_id", "integration_id", "is_active");
CREATE INDEX "calendar_watch_channels_tenant_id_is_active_expires_at_idx" ON "calendar_watch_channels"("tenant_id", "is_active", "expires_at");

CREATE UNIQUE INDEX "calendar_sync_jobs_tenant_id_id_key" ON "calendar_sync_jobs"("tenant_id", "id");
CREATE UNIQUE INDEX "calendar_sync_jobs_tenant_id_dedupe_key_key" ON "calendar_sync_jobs"("tenant_id", "dedupe_key");
CREATE INDEX "calendar_sync_jobs_tenant_id_status_scheduled_at_idx" ON "calendar_sync_jobs"("tenant_id", "status", "scheduled_at");
CREATE INDEX "calendar_sync_jobs_tenant_id_doctor_profile_id_created_at_idx" ON "calendar_sync_jobs"("tenant_id", "doctor_profile_id", "created_at" DESC);

CREATE INDEX "calendar_conflicts_tenant_id_status_appointment_starts_at_idx" ON "calendar_conflicts"("tenant_id", "status", "appointment_starts_at");
CREATE INDEX "calendar_conflicts_tenant_id_doctor_profile_id_status_idx" ON "calendar_conflicts"("tenant_id", "doctor_profile_id", "status");
CREATE INDEX "calendar_conflicts_tenant_id_appointment_id_idx" ON "calendar_conflicts"("tenant_id", "appointment_id");

CREATE INDEX "calendar_sync_logs_tenant_id_doctor_profile_id_created_at_idx" ON "calendar_sync_logs"("tenant_id", "doctor_profile_id", "created_at" DESC);
CREATE INDEX "calendar_sync_logs_tenant_id_created_at_idx" ON "calendar_sync_logs"("tenant_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "google_calendar_selections" ADD CONSTRAINT "google_calendar_selections_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "google_calendar_accounts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "google_calendar_selections" ADD CONSTRAINT "google_calendar_selections_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "google_calendar_accounts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_tenant_id_appointment_id_fkey" FOREIGN KEY ("tenant_id", "appointment_id") REFERENCES "appointments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "external_calendar_events" ADD CONSTRAINT "external_calendar_events_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "google_calendar_accounts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "external_calendar_events" ADD CONSTRAINT "external_calendar_events_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "external_calendar_busy_periods" ADD CONSTRAINT "external_calendar_busy_periods_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "google_calendar_accounts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "external_calendar_busy_periods" ADD CONSTRAINT "external_calendar_busy_periods_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "external_calendar_busy_periods" ADD CONSTRAINT "external_calendar_busy_periods_tenant_id_external_event_id_fkey" FOREIGN KEY ("tenant_id", "external_event_id") REFERENCES "external_calendar_events"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "calendar_sync_states" ADD CONSTRAINT "calendar_sync_states_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "google_calendar_accounts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "calendar_sync_states" ADD CONSTRAINT "calendar_sync_states_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "calendar_watch_channels" ADD CONSTRAINT "calendar_watch_channels_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "google_calendar_accounts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "calendar_watch_channels" ADD CONSTRAINT "calendar_watch_channels_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "calendar_sync_jobs" ADD CONSTRAINT "calendar_sync_jobs_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "google_calendar_accounts"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "calendar_sync_jobs" ADD CONSTRAINT "calendar_sync_jobs_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "calendar_conflicts" ADD CONSTRAINT "calendar_conflicts_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "google_calendar_accounts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "calendar_conflicts" ADD CONSTRAINT "calendar_conflicts_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "calendar_conflicts" ADD CONSTRAINT "calendar_conflicts_tenant_id_appointment_id_fkey" FOREIGN KEY ("tenant_id", "appointment_id") REFERENCES "appointments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "calendar_conflicts" ADD CONSTRAINT "calendar_conflicts_tenant_id_external_event_id_fkey" FOREIGN KEY ("tenant_id", "external_event_id") REFERENCES "external_calendar_events"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "calendar_sync_logs" ADD CONSTRAINT "calendar_sync_logs_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "google_calendar_accounts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "calendar_sync_logs" ADD CONSTRAINT "calendar_sync_logs_tenant_id_doctor_profile_id_fkey" FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "calendar_sync_logs" ADD CONSTRAINT "calendar_sync_logs_tenant_id_job_id_fkey" FOREIGN KEY ("tenant_id", "job_id") REFERENCES "calendar_sync_jobs"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Data rules ------------------------------------------------------------------

CREATE UNIQUE INDEX "google_calendar_selections_one_selected"
  ON "google_calendar_selections"("tenant_id", "integration_id")
  WHERE is_selected = true;

CREATE UNIQUE INDEX "calendar_conflicts_one_open"
  ON "calendar_conflicts"("tenant_id", "appointment_id", "external_event_id")
  WHERE status = 'OPEN' AND external_event_id IS NOT NULL;

ALTER TABLE "external_calendar_events"
  ADD CONSTRAINT "external_calendar_events_time_order"
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at);

ALTER TABLE "external_calendar_busy_periods"
  ADD CONSTRAINT "external_calendar_busy_periods_time_order"
  CHECK (ends_at > starts_at);

ALTER TABLE "calendar_sync_jobs"
  ADD CONSTRAINT "calendar_sync_jobs_max_attempts_positive"
  CHECK (max_attempts >= 1);

-- Narrow SECURITY DEFINER lookup for unauthenticated Google webhook delivery ---

CREATE POLICY calendar_watch_channels_owner_select ON public.calendar_watch_channels
  FOR SELECT TO CURRENT_USER USING (true);

CREATE FUNCTION app.lookup_google_watch_channel(p_channel_id text)
  RETURNS TABLE (
    id uuid,
    tenant_id uuid,
    integration_id uuid,
    doctor_profile_id uuid,
    google_calendar_id varchar,
    resource_id varchar,
    channel_token_hash char(64),
    expires_at timestamptz,
    is_active boolean
  )
  LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $$
    SELECT w.id, w.tenant_id, w.integration_id, w.doctor_profile_id,
           w.google_calendar_id, w.resource_id, w.channel_token_hash,
           w.expires_at, w.is_active
    FROM public.calendar_watch_channels w
    WHERE w.channel_id = p_channel_id
    LIMIT 1
  $$;

-- Privileges ------------------------------------------------------------------

GRANT EXECUTE ON FUNCTION app.lookup_google_watch_channel(text) TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  google_calendar_selections, external_calendar_busy_periods, calendar_watch_channels
  TO clinic_app;
GRANT SELECT, INSERT, UPDATE ON
  calendar_events, external_calendar_events, calendar_sync_states, calendar_sync_jobs, calendar_conflicts
  TO clinic_app;
-- Append-only: sync logs cannot be altered or deleted by the API role.
GRANT SELECT, INSERT ON calendar_sync_logs TO clinic_app;

-- Row-Level Security ----------------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'google_calendar_selections',
    'calendar_events',
    'external_calendar_events',
    'external_calendar_busy_periods',
    'calendar_sync_states',
    'calendar_watch_channels',
    'calendar_sync_jobs',
    'calendar_conflicts',
    'calendar_sync_logs'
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

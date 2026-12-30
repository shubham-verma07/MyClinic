-- DocDin Clinic Token & Live Queue Management Module
-- Strictly additive & backward-compatible migration extending existing Phase B queue_entries.
-- All new tables enforce composite (tenant_id, ...) FKs, clinic_app grants, and FORCE ROW LEVEL SECURITY.

-- 1. Enum extensions & new enums ----------------------------------------------
ALTER TYPE "QueueStatus" ADD VALUE IF NOT EXISTS 'SKIPPED' AFTER 'COMPLETED';

CREATE TYPE "QueueResetPolicy" AS ENUM ('DAILY', 'NEVER');
CREATE TYPE "QueueSessionStatus" AS ENUM ('OPEN', 'PAUSED', 'CLOSED');
CREATE TYPE "TvDisplayTheme" AS ENUM ('CLINICAL_DARK', 'CLINICAL_LIGHT');

-- 2. Extend existing queue_entries --------------------------------------------
ALTER TABLE "queue_entries"
  ADD COLUMN IF NOT EXISTS "token_code" VARCHAR(24) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "public_token_hash" CHAR(64),
  ADD COLUMN IF NOT EXISTS "status_note" VARCHAR(240),
  ADD COLUMN IF NOT EXISTS "manual_order_offset" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "consultation_room" VARCHAR(60),
  ADD COLUMN IF NOT EXISTS "recall_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "last_recalled_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "skipped_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "cancelled_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "no_show_at" TIMESTAMPTZ(3);

-- Backfill token_code cleanly for existing Phase B rows so none are blank.
UPDATE "queue_entries"
SET "token_code" = 'T-' || LPAD("queue_number"::text, 3, '0')
WHERE "token_code" = '';

CREATE UNIQUE INDEX IF NOT EXISTS "queue_entries_public_token_hash_key"
  ON "queue_entries"("public_token_hash")
  WHERE "public_token_hash" IS NOT NULL;

-- 3. Clinic / branch queue configuration --------------------------------------
CREATE TABLE "queue_configs" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "branch_id" UUID,
  "token_prefix" VARCHAR(12) NOT NULL DEFAULT 'T',
  "number_padding" SMALLINT NOT NULL DEFAULT 3,
  "reset_policy" "QueueResetPolicy" NOT NULL DEFAULT 'DAILY',
  "default_consultation_minutes" SMALLINT NOT NULL DEFAULT 15,
  "use_observed_duration" BOOLEAN NOT NULL DEFAULT true,
  "min_observed_samples" SMALLINT NOT NULL DEFAULT 5,
  "operating_hours_start" VARCHAR(5) NOT NULL DEFAULT '09:00',
  "operating_hours_end" VARCHAR(5) NOT NULL DEFAULT '20:00',
  "sync_appointment_on_complete" BOOLEAN NOT NULL DEFAULT true,
  "patient_access_enabled" BOOLEAN NOT NULL DEFAULT true,
  "tv_show_next_count" SMALLINT NOT NULL DEFAULT 5,
  "tv_show_doctor_names" BOOLEAN NOT NULL DEFAULT true,
  "tv_audio_enabled" BOOLEAN NOT NULL DEFAULT false,
  "tv_rotation_seconds" SMALLINT NOT NULL DEFAULT 10,
  "tv_theme" "TvDisplayTheme" NOT NULL DEFAULT 'CLINICAL_DARK',
  "tv_announcement_text" VARCHAR(240),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "queue_configs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "queue_configs_padding_check" CHECK ("number_padding" BETWEEN 2 AND 5),
  CONSTRAINT "queue_configs_consult_check" CHECK ("default_consultation_minutes" BETWEEN 5 AND 240),
  CONSTRAINT "queue_configs_samples_check" CHECK ("min_observed_samples" BETWEEN 1 AND 50),
  CONSTRAINT "queue_configs_tv_next_check" CHECK ("tv_show_next_count" BETWEEN 1 AND 12),
  CONSTRAINT "queue_configs_tv_rot_check" CHECK ("tv_rotation_seconds" BETWEEN 3 AND 120),
  CONSTRAINT "queue_configs_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "queue_configs_tenant_branch_fkey"
    FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "queue_configs_tenant_id_id_key" ON "queue_configs"("tenant_id", "id");
CREATE UNIQUE INDEX "queue_configs_tenant_branch_key" ON "queue_configs"("tenant_id", "branch_id");
CREATE UNIQUE INDEX "queue_configs_tenant_default_key" ON "queue_configs"("tenant_id") WHERE "branch_id" IS NULL;

-- 4. Per-branch/doctor consultation rooms & prefix overrides ------------------
CREATE TABLE "queue_doctor_rooms" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "doctor_profile_id" UUID NOT NULL,
  "consultation_room" VARCHAR(60) NOT NULL,
  "token_prefix" VARCHAR(12),
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "queue_doctor_rooms_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "queue_doctor_rooms_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "queue_doctor_rooms_tenant_branch_fkey"
    FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "queue_doctor_rooms_tenant_doctor_fkey"
    FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "queue_doctor_rooms_tenant_id_id_key" ON "queue_doctor_rooms"("tenant_id", "id");
CREATE UNIQUE INDEX "queue_doctor_rooms_tenant_branch_doc_key" ON "queue_doctor_rooms"("tenant_id", "branch_id", "doctor_profile_id");

-- 5. Daily queue sessions -----------------------------------------------------
CREATE TABLE "queue_sessions" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "doctor_profile_id" UUID NOT NULL,
  "date_key" CHAR(8) NOT NULL,
  "status" "QueueSessionStatus" NOT NULL DEFAULT 'OPEN',
  "consultation_room" VARCHAR(60),
  "opened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closed_at" TIMESTAMPTZ(3),
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "queue_sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "queue_sessions_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "queue_sessions_tenant_branch_fkey"
    FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "queue_sessions_tenant_doctor_fkey"
    FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "queue_sessions_tenant_id_id_key" ON "queue_sessions"("tenant_id", "id");
CREATE UNIQUE INDEX "queue_sessions_tenant_branch_doc_date_key" ON "queue_sessions"("tenant_id", "branch_id", "doctor_profile_id", "date_key");
CREATE INDEX "queue_sessions_tenant_branch_date_status_idx" ON "queue_sessions"("tenant_id", "branch_id", "date_key", "status");

-- 6. Immutable token status history -------------------------------------------
CREATE TABLE "queue_token_history" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "queue_entry_id" UUID NOT NULL,
  "from_status" "QueueStatus",
  "to_status" "QueueStatus" NOT NULL,
  "action" VARCHAR(48) NOT NULL,
  "actor_type" VARCHAR(16) NOT NULL DEFAULT 'USER',
  "actor_id" UUID,
  "actor_name" VARCHAR(160),
  "reason" VARCHAR(240),
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "queue_token_history_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "queue_token_history_tenant_entry_fkey"
    FOREIGN KEY ("tenant_id", "queue_entry_id") REFERENCES "queue_entries"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "queue_token_history_tenant_id_id_key" ON "queue_token_history"("tenant_id", "id");
CREATE INDEX "queue_token_history_tenant_entry_created_idx" ON "queue_token_history"("tenant_id", "queue_entry_id", "created_at" DESC);

-- 7. Revocable TV display tokens (SHA-256 hashed at rest) ---------------------
CREATE TABLE "queue_display_tokens" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "branch_id" UUID,
  "doctor_profile_id" UUID,
  "label" VARCHAR(100) NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "expires_at" TIMESTAMPTZ(3),
  "last_used_at" TIMESTAMPTZ(3),
  "created_by" UUID,
  "revoked_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "queue_display_tokens_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "queue_display_tokens_tenant_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "queue_display_tokens_tenant_branch_fkey"
    FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "queue_display_tokens_tenant_doctor_fkey"
    FOREIGN KEY ("tenant_id", "doctor_profile_id") REFERENCES "doctor_profiles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "queue_display_tokens_tenant_id_id_key" ON "queue_display_tokens"("tenant_id", "id");
CREATE UNIQUE INDEX "queue_display_tokens_token_hash_key" ON "queue_display_tokens"("token_hash");
CREATE INDEX "queue_display_tokens_tenant_active_branch_idx" ON "queue_display_tokens"("tenant_id", "is_active", "branch_id");

-- 8. Privileges & Forced RLS --------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON queue_configs TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON queue_doctor_rooms TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON queue_sessions TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON queue_token_history TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON queue_display_tokens TO clinic_app;

ALTER TABLE public.queue_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.queue_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.queue_configs
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.queue_doctor_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.queue_doctor_rooms FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.queue_doctor_rooms
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.queue_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.queue_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.queue_sessions
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.queue_token_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.queue_token_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.queue_token_history
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

ALTER TABLE public.queue_display_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.queue_display_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.queue_display_tokens
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id())
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());

-- 9. Narrow SECURITY DEFINER token lookups for public Patient & TV endpoints --
-- Exposes only routing keys; never returns patient PII, names, phones, or notes.
CREATE FUNCTION app.lookup_queue_tracking_token(p_token_hash char(64))
  RETURNS TABLE (
    tenant_id uuid,
    queue_entry_id uuid,
    branch_id uuid,
    doctor_profile_id uuid,
    date_key char(8)
  )
  LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $$
    SELECT qe.tenant_id, qe.id, qe.branch_id, qe.doctor_profile_id, qe.date_key
    FROM public.queue_entries qe
    WHERE qe.public_token_hash = p_token_hash
    LIMIT 1;
  $$;

CREATE FUNCTION app.lookup_queue_display_token(p_token_hash char(64))
  RETURNS TABLE (
    id uuid,
    tenant_id uuid,
    branch_id uuid,
    doctor_profile_id uuid,
    is_active boolean,
    expires_at timestamptz
  )
  LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $$
    SELECT dt.id, dt.tenant_id, dt.branch_id, dt.doctor_profile_id, dt.is_active, dt.expires_at
    FROM public.queue_display_tokens dt
    WHERE dt.token_hash = p_token_hash
      AND dt.is_active = true
      AND dt.revoked_at IS NULL
      AND (dt.expires_at IS NULL OR dt.expires_at > now())
    LIMIT 1;
  $$;

REVOKE ALL ON FUNCTION app.lookup_queue_tracking_token(char(64)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_queue_tracking_token(char(64)) TO clinic_app;
REVOKE ALL ON FUNCTION app.lookup_queue_display_token(char(64)) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_queue_display_token(char(64)) TO clinic_app;

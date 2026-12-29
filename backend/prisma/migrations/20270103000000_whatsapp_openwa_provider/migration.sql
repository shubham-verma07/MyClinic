-- Additive, backwards-compatible OpenWA provider columns on whatsapp_accounts.
-- Preserves all existing Meta Cloud API columns for future reactivation.

ALTER TABLE "whatsapp_accounts"
  ADD COLUMN "provider" VARCHAR(24) NOT NULL DEFAULT 'meta',
  ADD COLUMN "openwa_session_id" VARCHAR(100),
  ADD COLUMN "openwa_session_name" VARCHAR(80),
  ADD COLUMN "openwa_webhook_id" VARCHAR(100),
  ADD COLUMN "webhook_secret_encrypted" BYTEA,
  ADD COLUMN "last_webhook_at" TIMESTAMPTZ(3),
  ADD COLUMN "last_webhook_error" VARCHAR(500);

ALTER TABLE "whatsapp_accounts"
  ADD CONSTRAINT "whatsapp_accounts_provider_check"
  CHECK ("provider" IN ('openwa', 'meta'));

CREATE UNIQUE INDEX "whatsapp_accounts_openwa_session_id_key"
  ON "whatsapp_accounts"("openwa_session_id")
  WHERE "openwa_session_id" IS NOT NULL;

-- Narrow SECURITY DEFINER lookup for unauthenticated OpenWA webhook routing.
CREATE FUNCTION app.lookup_openwa_session(p_session_id text)
  RETURNS TABLE (
    id uuid,
    tenant_id uuid,
    openwa_session_id varchar,
    openwa_session_name varchar,
    status "IntegrationStatus"
  )
  LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $$
    SELECT w.id, w.tenant_id, w.openwa_session_id, w.openwa_session_name, w.status
    FROM public.whatsapp_accounts w
    WHERE w.provider = 'openwa' AND w.openwa_session_id = p_session_id
    LIMIT 1
  $$;

REVOKE ALL ON FUNCTION app.lookup_openwa_session(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_openwa_session(text) TO clinic_app;

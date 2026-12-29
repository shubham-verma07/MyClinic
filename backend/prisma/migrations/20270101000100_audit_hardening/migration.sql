-- Security & reliability hardening from Phase 4–6 pre-merge audit.

-- 1. Delivery lease column for atomic claiming (prevents duplicate sends across concurrent workers).
ALTER TABLE "notification_deliveries"
  ADD COLUMN "locked_at" TIMESTAMPTZ(3);

-- 2. Fix asymmetric WITH CHECK on notifications_platform_self so platform sessions cannot
--    insert or reassign notifications targeting another Super Admin's user ID.
DROP POLICY IF EXISTS notifications_platform_self ON public.notifications;
CREATE POLICY notifications_platform_self ON public.notifications
  USING (app.scope() = 'platform' AND tenant_id IS NULL AND recipient_user_id = app.user_id())
  WITH CHECK (app.scope() = 'platform' AND tenant_id IS NULL AND recipient_user_id = app.user_id());

-- 3. Remove default PUBLIC EXECUTE privilege from SECURITY DEFINER webhook lookup functions.
REVOKE ALL ON FUNCTION app.lookup_whatsapp_account(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lookup_whatsapp_verify_token(char(64)) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lookup_google_watch_channel(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lookup_notification_provider(uuid, "NotificationChannel") FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.lookup_whatsapp_account(text) TO clinic_app;
GRANT EXECUTE ON FUNCTION app.lookup_whatsapp_verify_token(char(64)) TO clinic_app;
GRANT EXECUTE ON FUNCTION app.lookup_google_watch_channel(text) TO clinic_app;
GRANT EXECUTE ON FUNCTION app.lookup_notification_provider(uuid, "NotificationChannel") TO clinic_app;

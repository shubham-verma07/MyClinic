-- Tenant isolation in the database.
--
-- The API connects as `clinic_app`: not the table owner, not a superuser, no
-- BYPASSRLS. Every transaction declares a scope with set_config(..., is_local => true):
--
--   app.scope = 'tenant'    app.tenant_id + app.user_id set; one clinic's rows only
--   app.scope = 'platform'  verified Super Admin; clinic registry, not clinical data
--   app.scope = 'user'      signed-in user reading their own identity and clinics
--   app.scope = 'auth'      login, token refresh, invitations, password changes
--
-- With no scope set every policy evaluates to false: the default is no rows.

CREATE SCHEMA app;

CREATE FUNCTION app.scope() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT current_setting('app.scope', true) $$;

CREATE FUNCTION app.tenant_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION app.user_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- Data rules the application must not be the only one to enforce ------------------

ALTER TABLE users ADD CONSTRAINT users_email_lowercase CHECK (email = lower(email));
ALTER TABLE clinics ADD CONSTRAINT clinics_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE memberships ALTER COLUMN roles SET NOT NULL;
ALTER TABLE memberships ADD CONSTRAINT memberships_roles_not_empty CHECK (cardinality(roles) > 0);
ALTER TABLE doctor_profiles ADD CONSTRAINT doctor_profiles_minutes_range CHECK (consultation_minutes BETWEEN 5 AND 240);
ALTER TABLE appointments ADD CONSTRAINT appointments_time_order CHECK (ends_at > starts_at);
ALTER TABLE subscription_plans ADD CONSTRAINT subscription_plans_price_positive CHECK (monthly_price >= 0);
ALTER TABLE action_tokens ADD CONSTRAINT action_tokens_invitation_target
  CHECK (purpose <> 'INVITATION' OR (tenant_id IS NOT NULL AND membership_id IS NOT NULL));

-- Runtime role ---------------------------------------------------------------------
-- Created without a password. `db:provision-role` enables login from APP_DB_PASSWORD.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_app') THEN
    CREATE ROLE clinic_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public, app TO clinic_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO clinic_app;

-- DELETE is granted only where the application really deletes rows.
GRANT SELECT, INSERT, UPDATE ON
  clinics, branches, user_credentials, sessions, refresh_tokens, action_tokens,
  memberships, doctor_profiles, patients, appointments, whatsapp_accounts,
  google_calendar_accounts, notification_jobs, subscription_plans, subscriptions
  TO clinic_app;
-- No UPDATE on users.is_super_admin or users.email: the API cannot escalate anyone.
GRANT SELECT, INSERT ON users TO clinic_app;
GRANT UPDATE (full_name, is_active, last_login_at, updated_at) ON users TO clinic_app;
GRANT SELECT, INSERT, DELETE ON membership_branches TO clinic_app;
GRANT SELECT, INSERT ON audit_logs TO clinic_app;

-- Enable and force RLS on every application table -----------------------------------

DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END
$$;

-- Clinic-owned tables: full access inside the verified clinic, nothing outside it.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'branches', 'memberships', 'membership_branches', 'doctor_profiles', 'action_tokens',
    'patients', 'appointments', 'whatsapp_accounts', 'google_calendar_accounts',
    'notification_jobs'
  ]
  LOOP
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON public.%I
         USING (app.scope() = ''tenant'' AND tenant_id = app.tenant_id())
         WITH CHECK (app.scope() = ''tenant'' AND tenant_id = app.tenant_id())', t);
  END LOOP;
END
$$;

-- clinics
CREATE POLICY clinics_tenant_select ON clinics FOR SELECT
  USING (app.scope() = 'tenant' AND id = app.tenant_id());
CREATE POLICY clinics_tenant_update ON clinics FOR UPDATE
  USING (app.scope() = 'tenant' AND id = app.tenant_id());
CREATE POLICY clinics_platform ON clinics
  USING (app.scope() = 'platform') WITH CHECK (app.scope() = 'platform');
CREATE POLICY clinics_auth_select ON clinics FOR SELECT
  USING (app.scope() = 'auth');
CREATE POLICY clinics_member_select ON clinics FOR SELECT
  USING (app.scope() = 'user' AND EXISTS (
    SELECT 1 FROM memberships m WHERE m.tenant_id = clinics.id AND m.user_id = app.user_id()));

-- branches: Super Admin sees them for counts, and never edits them
CREATE POLICY branches_platform_select ON branches FOR SELECT
  USING (app.scope() = 'platform');

-- memberships
CREATE POLICY memberships_platform ON memberships
  USING (app.scope() = 'platform') WITH CHECK (app.scope() = 'platform');
CREATE POLICY memberships_auth_select ON memberships FOR SELECT
  USING (app.scope() = 'auth');
CREATE POLICY memberships_auth_update ON memberships FOR UPDATE
  USING (app.scope() = 'auth');
CREATE POLICY memberships_self_select ON memberships FOR SELECT
  USING (app.scope() = 'user' AND user_id = app.user_id());

-- users: visible to a clinic only through a membership in that clinic
CREATE POLICY users_auth_select ON users FOR SELECT
  USING (app.scope() = 'auth');
CREATE POLICY users_auth_update ON users FOR UPDATE
  USING (app.scope() = 'auth');
-- The API can create ordinary users but never a Super Admin.
CREATE POLICY users_auth_insert ON users FOR INSERT
  WITH CHECK (app.scope() = 'auth' AND NOT is_super_admin);
-- Bootstrap path: only the migration role can create or promote a Super Admin.
CREATE POLICY users_owner ON users TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY users_platform_select ON users FOR SELECT
  USING (app.scope() = 'platform');
CREATE POLICY users_self_select ON users FOR SELECT
  USING (app.scope() = 'user' AND id = app.user_id());
CREATE POLICY users_self_update ON users FOR UPDATE
  USING (app.scope() = 'user' AND id = app.user_id());
CREATE POLICY users_tenant_select ON users FOR SELECT
  USING (app.scope() = 'tenant' AND EXISTS (
    SELECT 1 FROM memberships m WHERE m.user_id = users.id AND m.tenant_id = app.tenant_id()));

-- secrets: auth scope only
CREATE POLICY user_credentials_auth ON user_credentials
  USING (app.scope() = 'auth') WITH CHECK (app.scope() = 'auth');
CREATE POLICY sessions_auth ON sessions
  USING (app.scope() = 'auth') WITH CHECK (app.scope() = 'auth');
CREATE POLICY refresh_tokens_auth ON refresh_tokens
  USING (app.scope() = 'auth') WITH CHECK (app.scope() = 'auth');
CREATE POLICY action_tokens_auth ON action_tokens
  USING (app.scope() = 'auth') WITH CHECK (app.scope() = 'auth');

-- audit_logs: append-only (no UPDATE/DELETE grant exists for clinic_app)
CREATE POLICY audit_tenant_select ON audit_logs FOR SELECT
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id());
CREATE POLICY audit_platform_select ON audit_logs FOR SELECT
  USING (app.scope() = 'platform');
CREATE POLICY audit_tenant_insert ON audit_logs FOR INSERT
  WITH CHECK (app.scope() = 'tenant' AND tenant_id = app.tenant_id());
CREATE POLICY audit_privileged_insert ON audit_logs FOR INSERT
  WITH CHECK (app.scope() IN ('platform', 'auth'));

-- billing foundations
CREATE POLICY plans_select ON subscription_plans FOR SELECT
  USING (app.scope() IN ('tenant', 'platform'));
CREATE POLICY plans_platform ON subscription_plans
  USING (app.scope() = 'platform') WITH CHECK (app.scope() = 'platform');
CREATE POLICY subscriptions_tenant_select ON subscriptions FOR SELECT
  USING (app.scope() = 'tenant' AND tenant_id = app.tenant_id());
CREATE POLICY subscriptions_platform ON subscriptions
  USING (app.scope() = 'platform') WITH CHECK (app.scope() = 'platform');

-- Module registration API and first-administrator bootstrap.
--
-- First migration after the clean baseline's cut-off (20261220002000). It runs
-- on both installation paths:
--   * new installations: scripts/db/access-db.sh applies it after
--     supabase/baseline/access.sql
--   * the existing shared Rhino project: NOT applied yet. When it is, apply it
--     by hand like every other migration here (SQL editor, one transaction).
--     It only adds functions in the private schema and changes no data.
--
-- Every function is owner-only: EXECUTE is revoked from every API role and the
-- private schema is not exposed. Module migrations, which run as the database
-- owner, call them. See docs/platform/module-registration.md.

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role;

-- Keys are lowercase snake_case, so they are stable, URL-safe and
-- unambiguous in `app.action.resource` notation.
CREATE OR REPLACE FUNCTION private.access_assert_key(p_kind text, p_value text)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF p_value IS NULL OR p_value !~ '^[a-z][a-z0-9_]{0,39}$' THEN
    RAISE EXCEPTION 'Invalid % key "%": use lowercase letters, digits and underscores, starting with a letter',
      p_kind, COALESCE(p_value, 'NULL') USING ERRCODE = '22023';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.access_assert_roles(p_roles text[])
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(r, ', ' ORDER BY r) INTO missing
  FROM unnest(COALESCE(p_roles, '{}'::text[])) r
  WHERE NOT EXISTS (SELECT FROM public.roles WHERE name = r);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Unknown roles: %', missing USING ERRCODE = '22023';
  END IF;
END;
$$;

-- Register an application if it is missing. Returns true when it is new.
-- Registration is create-only: an existing row (its labels, url and
-- is_active) is never changed, so re-running a module's registration on an
-- installation that already has the application changes nothing. A new
-- application starts INACTIVE with no URL: each installation supplies its URL
-- and activates it (access_set_app_url, access_set_app_active).
CREATE OR REPLACE FUNCTION private.access_register_app(
  p_key text,
  p_display_name text,
  p_description text DEFAULT NULL,
  p_color text DEFAULT 'bg-slate-500',
  p_sort_order integer DEFAULT 999
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  added integer;
BEGIN
  PERFORM private.access_assert_key('application', p_key);
  IF p_display_name IS NULL OR btrim(p_display_name) = '' THEN
    RAISE EXCEPTION 'Application display name is required' USING ERRCODE = '22023';
  END IF;
  IF p_color IS NULL OR p_color !~ '^bg-[a-z]+-[0-9]{2,3}$' THEN
    RAISE EXCEPTION 'Application colour must be a Tailwind background class such as bg-amber-500'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.connected_apps (key, display_name, description, url, color, sort_order, is_active)
  VALUES (p_key, btrim(p_display_name), p_description, NULL, p_color, COALESCE(p_sort_order, 999), false)
  ON CONFLICT (key) DO NOTHING;
  GET DIAGNOSTICS added = ROW_COUNT;
  RETURN added = 1;
END;
$$;

-- Installation configuration: labels, colour and order of a registered
-- application (for example an installation's own product names).
CREATE OR REPLACE FUNCTION private.access_update_app(
  p_key text,
  p_display_name text,
  p_description text,
  p_color text,
  p_sort_order integer
)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_display_name IS NULL OR btrim(p_display_name) = '' THEN
    RAISE EXCEPTION 'Application display name is required' USING ERRCODE = '22023';
  END IF;
  IF p_color IS NULL OR p_color !~ '^bg-[a-z]+-[0-9]{2,3}$' THEN
    RAISE EXCEPTION 'Application colour must be a Tailwind background class such as bg-amber-500'
      USING ERRCODE = '22023';
  END IF;
  UPDATE public.connected_apps
  SET display_name = btrim(p_display_name), description = p_description,
      color = p_color, sort_order = COALESCE(p_sort_order, 999)
  WHERE key = p_key;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Application % is not registered', p_key USING ERRCODE = 'P0002';
  END IF;
END;
$$;

-- Installation configuration: where the application is served. http(s) only;
-- NULL removes the link.
CREATE OR REPLACE FUNCTION private.access_set_app_url(p_key text, p_url text)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_url IS NOT NULL AND p_url !~ '^https?://[^[:space:]/?#]+[^[:space:]]*$' THEN
    RAISE EXCEPTION 'Application URL must be an absolute http(s) URL' USING ERRCODE = '22023';
  END IF;
  UPDATE public.connected_apps SET url = NULLIF(btrim(p_url), '') WHERE key = p_key;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Application % is not registered', p_key USING ERRCODE = 'P0002';
  END IF;
END;
$$;

-- Activation controls presentation only: whether the application is listed as
-- enabled (launcher, admin overview). It never grants or removes permissions.
CREATE OR REPLACE FUNCTION private.access_set_app_active(p_key text, p_active boolean)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_active IS NULL THEN
    RAISE EXCEPTION 'Activation state is required' USING ERRCODE = '22004';
  END IF;
  IF p_key = 'access' AND NOT p_active THEN
    RAISE EXCEPTION 'Access itself cannot be deactivated' USING ERRCODE = '22023';
  END IF;
  UPDATE public.connected_apps SET is_active = p_active WHERE key = p_key;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Application % is not registered', p_key USING ERRCODE = 'P0002';
  END IF;
END;
$$;

-- Register one permission of a registered application if it is missing.
-- Returns true when it is new. Default role grants are applied ONLY when the
-- permission is created: re-running a registration never restores a grant an
-- administrator removed, and an existing permission (id, labels, grants) is
-- never changed.
CREATE OR REPLACE FUNCTION private.access_register_permission(
  p_app text,
  p_action text,
  p_resource text,
  p_display_name text,
  p_description text DEFAULT NULL,
  p_default_roles text[] DEFAULT '{}'::text[]
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  existing uuid;
  created uuid;
BEGIN
  PERFORM private.access_assert_key('application', p_app);
  PERFORM private.access_assert_key('action', p_action);
  IF p_resource IS NOT NULL THEN
    PERFORM private.access_assert_key('resource', p_resource);
  END IF;
  IF p_app = 'access' THEN
    RAISE EXCEPTION 'The access application key is reserved for Access core migrations'
      USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT FROM public.connected_apps WHERE key = p_app) THEN
    RAISE EXCEPTION 'Register application % before its permissions', p_app USING ERRCODE = 'P0002';
  END IF;
  IF p_display_name IS NULL OR btrim(p_display_name) = '' THEN
    RAISE EXCEPTION 'Permission display name is required' USING ERRCODE = '22023';
  END IF;
  PERFORM private.access_assert_roles(p_default_roles);

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'access.permission:' || p_app || '.' || p_action || '.' || COALESCE(p_resource, ''), 0));

  SELECT id INTO existing FROM public.permissions
  WHERE app = p_app AND action = p_action AND resource IS NOT DISTINCT FROM p_resource;

  IF FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO public.permissions (app, action, resource, display_name, description)
  VALUES (p_app, p_action, p_resource, btrim(p_display_name), p_description)
  RETURNING id INTO created;

  INSERT INTO public.role_permissions (role_id, permission_id)
  SELECT r.id, created FROM public.roles r
  WHERE r.name = ANY (COALESCE(p_default_roles, '{}'::text[]))
  ON CONFLICT (role_id, permission_id) DO NOTHING;
  RETURN true;
END;
$$;

-- Deliberately add role grants to an existing permission (a module changing
-- its default policy in a later version). Returns the number of new grants.
CREATE OR REPLACE FUNCTION private.access_grant_role_permissions(
  p_app text,
  p_action text,
  p_resource text,
  p_roles text[]
)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  target uuid;
  added integer;
BEGIN
  IF p_app = 'access' THEN
    RAISE EXCEPTION 'The access application key is reserved for Access core migrations'
      USING ERRCODE = '42501';
  END IF;
  PERFORM private.access_assert_roles(p_roles);
  SELECT id INTO target FROM public.permissions
  WHERE app = p_app AND action = p_action AND resource IS NOT DISTINCT FROM p_resource;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Permission %.%.% is not registered', p_app, p_action, COALESCE(p_resource, '')
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.role_permissions (role_id, permission_id)
  SELECT r.id, target FROM public.roles r
  WHERE r.name = ANY (COALESCE(p_roles, '{}'::text[]))
  ON CONFLICT (role_id, permission_id) DO NOTHING;
  GET DIAGNOSTICS added = ROW_COUNT;
  RETURN added;
END;
$$;

-- Assign the first super_admin of a new installation. Run as the database
-- owner after creating the person through Supabase Auth. It refuses to run
-- once any administrator (level 80+) exists, so it is not a standing way in:
-- after the first administrator, every role is assigned in Access itself.
-- Both the e-mail address and the Auth user id must match one active user.
CREATE OR REPLACE FUNCTION private.access_bootstrap_first_administrator(
  p_email text,
  p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  target_email text;
  super_role uuid;
  administrators integer;
BEGIN
  IF auth.uid() IS NOT NULL OR current_user IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'Run this as the database owner, not through the API' USING ERRCODE = '42501';
  END IF;
  IF p_email IS NULL OR btrim(p_email) = '' OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Both the e-mail address and the Auth user id are required' USING ERRCODE = '22004';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('access.first_administrator', 0));
  LOCK TABLE public.user_roles IN SHARE ROW EXCLUSIVE MODE;

  IF EXISTS (
    SELECT FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE r.hierarchy_level >= 80
  ) THEN
    RAISE EXCEPTION 'An administrator already exists. Assign further roles in Access.'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.email INTO target_email FROM auth.users u
  WHERE u.id = p_user_id
    AND lower(u.email) = lower(btrim(p_email))
    AND u.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active Auth user has both that e-mail address and that id'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT id INTO super_role FROM public.roles WHERE name = 'super_admin' AND hierarchy_level = 100;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The super_admin role is missing' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.user_roles (user_id, role_id, assigned_by)
  VALUES (p_user_id, super_role, NULL)
  ON CONFLICT (user_id) DO UPDATE SET role_id = EXCLUDED.role_id, assigned_by = NULL;

  SELECT count(*) INTO administrators
  FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
  WHERE r.hierarchy_level >= 80;
  IF administrators <> 1 OR NOT EXISTS (
    SELECT FROM public.user_roles WHERE user_id = p_user_id AND role_id = super_role
  ) THEN
    RAISE EXCEPTION 'First administrator verification failed';
  END IF;

  INSERT INTO public.audit_logs (user_id, user_email, action, resource_type, resource_id, new_data)
  VALUES (NULL, 'system:first-administrator', 'create', 'first_administrator', p_user_id,
          jsonb_build_object('email', target_email, 'role', 'super_admin',
                             'database_user', current_user));

  RETURN jsonb_build_object('user_id', p_user_id, 'email', target_email, 'role', 'super_admin');
END;
$$;

REVOKE ALL ON FUNCTION
  private.access_assert_key(text, text),
  private.access_assert_roles(text[]),
  private.access_register_app(text, text, text, text, integer),
  private.access_update_app(text, text, text, text, integer),
  private.access_set_app_url(text, text),
  private.access_set_app_active(text, boolean),
  private.access_register_permission(text, text, text, text, text, text[]),
  private.access_grant_role_permissions(text, text, text, text[]),
  private.access_bootstrap_first_administrator(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;

-- Security invariants of a NEW Access installation. Read-only: it checks
-- catalog state, then acts as anon and as a signed-in user without a role
-- (synthetic ids only, nothing written). Runs in the Docker suite (with
-- restricted and with broad legacy default privileges) and against the local
-- Supabase stacks (npm run test:security).

-- 1. Catalog invariants.
DO $$
DECLARE
  bad text;
BEGIN
  -- Every table in the exposed schema has row level security.
  SELECT string_agg(c.relname, ',') INTO bad
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity;
  ASSERT bad IS NULL, 'RLS disabled on: ' || bad;

  -- No view in the exposed schema (a view would bypass RLS as its owner).
  SELECT string_agg(c.relname, ',') INTO bad
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm');
  ASSERT bad IS NULL, 'Unreviewed views: ' || bad;

  -- The private schema is not reachable by any API role.
  SELECT string_agg(r || ':' || p, ',') INTO bad
  FROM unnest(ARRAY['public', 'anon', 'authenticated', 'service_role']) r,
       unnest(ARRAY['USAGE', 'CREATE']) p
  WHERE has_schema_privilege(r, 'private', p);
  ASSERT bad IS NULL, 'Private schema privileges: ' || bad;

  -- Table privileges for API roles are exactly these.
  WITH actual AS (
    SELECT n.nspname || '.' || c.relname AS rel,
           CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END AS grantee,
           a.privilege_type AS priv
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(c.relacl) a
    WHERE n.nspname IN ('public', 'private') AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
      AND (a.grantee = 0 OR pg_catalog.pg_get_userbyid(a.grantee) IN ('anon', 'authenticated', 'service_role'))
  ), expected(rel, grantee, priv) AS (VALUES
    ('public.roles', 'authenticated', 'SELECT'),
    ('public.permissions', 'authenticated', 'SELECT'),
    ('public.role_permissions', 'authenticated', 'SELECT'),
    ('public.connected_apps', 'authenticated', 'SELECT'),
    ('public.user_roles', 'authenticated', 'SELECT'),
    ('public.user_roles', 'authenticated', 'INSERT'),
    ('public.user_roles', 'authenticated', 'UPDATE')
  )
  SELECT string_agg(x, ', ') INTO bad FROM (
    (SELECT 'extra ' || rel || ' ' || grantee || ':' || priv AS x FROM actual
     EXCEPT SELECT 'extra ' || rel || ' ' || grantee || ':' || priv FROM expected)
    UNION ALL
    (SELECT 'missing ' || rel || ' ' || grantee || ':' || priv FROM expected
     EXCEPT SELECT 'missing ' || rel || ' ' || grantee || ':' || priv FROM actual)
  ) d;
  ASSERT bad IS NULL, 'Table privileges differ: ' || bad;

  -- Function EXECUTE for PUBLIC and API roles is exactly this. Any function
  -- added to public or private must be reviewed and listed here.
  WITH fns AS (
    SELECT p.oid, p.oid::regprocedure::text AS fn, p.proacl, p.proowner
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'private')
  ), actual AS (
    SELECT f.fn, CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END AS grantee
    FROM fns f CROSS JOIN LATERAL aclexplode(COALESCE(f.proacl, acldefault('f', f.proowner))) a
    WHERE a.privilege_type = 'EXECUTE'
      AND (a.grantee = 0 OR pg_catalog.pg_get_userbyid(a.grantee) IN ('anon', 'authenticated', 'service_role'))
  ), expected(fn, grantees) AS (VALUES
    ('user_has_permission(text,text,text)', 'authenticated,service_role'),
    ('get_my_permissions()', 'authenticated,service_role'),
    ('get_user_permissions(uuid)', 'authenticated,service_role'),
    ('current_user_hierarchy_level()', 'authenticated,service_role'),
    ('user_hierarchy_level(uuid)', 'authenticated,service_role'),
    ('get_app_access_counts()', 'authenticated,service_role'),
    ('search_audit_logs(text,integer,integer)', 'authenticated,service_role'),
    ('search_access_audit(text,integer,integer)', 'authenticated,service_role'),
    ('access_target_levels(uuid)', 'authenticated'),
    ('get_user_override_snapshot(uuid)', 'authenticated'),
    ('replace_user_permission_overrides(uuid,uuid[],uuid[],text,boolean)', 'authenticated'),
    ('prepare_user_removal(uuid)', 'authenticated'),
    ('pending_access_removals(uuid[])', 'service_role'),
    ('access_removal_complete(uuid)', 'service_role'),
    ('record_access_auth_event(uuid,uuid,text,uuid,boolean)', 'service_role'),
    ('update_updated_at()', ''),
    ('log_role_change()', ''),
    ('log_permission_override_change()', ''),
    ('private.hierarchy_level(uuid)', ''),
    ('private.replace_user_permission_overrides(uuid,uuid[],uuid[])', ''),
    ('private.guard_access_assignment()', ''),
    ('private.complete_user_removal()', ''),
    ('private.stamp_audit_actor()', ''),
    ('private.access_assert_key(text,text)', ''),
    ('private.access_assert_roles(text[])', ''),
    ('private.access_register_app(text,text,text,text,integer)', ''),
    ('private.access_update_app(text,text,text,text,integer)', ''),
    ('private.access_set_app_url(text,text)', ''),
    ('private.access_set_app_active(text,boolean)', ''),
    ('private.access_register_permission(text,text,text,text,text,text[])', ''),
    ('private.access_grant_role_permissions(text,text,text,text[])', ''),
    ('private.access_bootstrap_first_administrator(text,uuid)', '')
  ), normalized AS (
    -- regprocedure prints public functions without the schema (search_path).
    SELECT f.fn, COALESCE((SELECT string_agg(DISTINCT a.grantee, ',' ORDER BY a.grantee)
                           FROM actual a WHERE a.fn = f.fn), '') AS grantees
    FROM fns f
  )
  SELECT string_agg(COALESCE(n.fn, e.fn) || ' has [' || COALESCE(n.grantees, 'missing')
                    || '] expected [' || COALESCE(e.grantees, 'unreviewed') || ']', '; ') INTO bad
  FROM normalized n FULL JOIN expected e ON e.fn = n.fn
  WHERE n.grantees IS DISTINCT FROM e.grantees;
  ASSERT bad IS NULL, 'Function privileges differ: ' || bad;

  -- Every function pins its search_path; SECURITY DEFINER ones above all.
  SELECT string_agg(p.oid::regprocedure::text, ',') INTO bad
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public', 'private')
    AND NOT EXISTS (SELECT FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%');
  ASSERT bad IS NULL, 'Functions without a pinned search_path: ' || bad;

  -- The defence-in-depth triggers are present and enabled.
  SELECT string_agg(t, ',') INTO bad FROM unnest(ARRAY[
    'public.user_roles:guard_role_assignment', 'public.user_permissions:guard_override_assignment',
    'public.user_roles:audit_user_role_changes', 'public.user_permissions:audit_user_permission_changes',
    'public.audit_logs:stamp_audit_actor', 'auth.users:complete_access_removal']) t
  WHERE NOT EXISTS (
    SELECT FROM pg_catalog.pg_trigger tg
    WHERE tg.tgrelid = split_part(t, ':', 1)::regclass AND tg.tgname = split_part(t, ':', 2)
      AND tg.tgenabled <> 'D');
  ASSERT bad IS NULL, 'Missing triggers: ' || bad;

  -- No automatic role assignment on sign-up.
  ASSERT NOT EXISTS (SELECT FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'auth.users'::regclass AND tgname = 'on_auth_user_created'),
    'Sign-ups must not receive a role automatically';
END;
$$;

-- 2. Anonymous callers reach nothing.
SET ROLE anon;
SET request.jwt.claim.role = 'anon';
SET request.jwt.claim.sub = '';
DO $$
DECLARE
  stmt text;
BEGIN
  FOREACH stmt IN ARRAY ARRAY[
    'SELECT 1 FROM public.roles', 'SELECT 1 FROM public.permissions',
    'SELECT 1 FROM public.role_permissions', 'SELECT 1 FROM public.user_roles',
    'SELECT 1 FROM public.user_permissions', 'SELECT 1 FROM public.connected_apps',
    'SELECT 1 FROM public.audit_logs', 'SELECT 1 FROM private.pending_user_removals',
    'SELECT public.user_has_permission(''access'', ''manage_users'', NULL)',
    'SELECT * FROM public.get_my_permissions()', 'SELECT public.current_user_hierarchy_level()',
    'SELECT * FROM public.search_access_audit(NULL, 10, 0)',
    'SELECT public.prepare_user_removal(gen_random_uuid())',
    'INSERT INTO public.user_roles (user_id, role_id) VALUES (gen_random_uuid(), gen_random_uuid())'] LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'anon was allowed: %', stmt;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END;
$$;
RESET ROLE;

-- 3. A signed-in user without a role can read reference data and its own
-- (empty) assignment, and nothing else.
SET ROLE authenticated;
SET request.jwt.claim.role = 'authenticated';
SET request.jwt.claim.sub = 'dddddddd-0000-4000-8000-00000000000d';
DO $$
DECLARE
  stmt text;
BEGIN
  ASSERT EXISTS (SELECT FROM public.roles) AND EXISTS (SELECT FROM public.permissions);
  ASSERT NOT EXISTS (SELECT FROM public.role_permissions), 'Role grants visible below admin';
  ASSERT NOT EXISTS (SELECT FROM public.get_my_permissions());
  ASSERT public.current_user_hierarchy_level() = 0;
  FOREACH stmt IN ARRAY ARRAY[
    'SELECT 1 FROM public.audit_logs', 'SELECT 1 FROM public.user_permissions',
    'SELECT 1 FROM private.pending_user_removals',
    'INSERT INTO public.connected_apps (key, display_name) VALUES (''x'', ''X'')',
    'UPDATE public.roles SET hierarchy_level = 100',
    'DELETE FROM public.user_roles',
    'INSERT INTO public.user_permissions (user_id, permission_id) SELECT auth.uid(), id FROM public.permissions',
    'INSERT INTO public.audit_logs (user_email, action, resource_type) VALUES (''x'', ''create'', ''x'')',
    'SELECT public.record_access_auth_event(auth.uid(), auth.uid(), ''invite'', gen_random_uuid())',
    'SELECT public.pending_access_removals(ARRAY[auth.uid()])',
    'SELECT public.access_removal_complete(auth.uid())',
    'SELECT public.access_target_levels(auth.uid())',
    'SELECT public.get_user_override_snapshot(auth.uid())',
    'SELECT * FROM public.search_access_audit(NULL, 10, 0)',
    'SELECT * FROM public.get_app_access_counts()',
    'SELECT * FROM public.get_user_permissions(gen_random_uuid())',
    'INSERT INTO public.user_roles (user_id, role_id) SELECT auth.uid(), id FROM public.roles WHERE name = ''viewer'''] LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'A user without a role was allowed: %', stmt;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END;
$$;
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;
\echo 'Security invariants: RLS, private schema, exact table and function privileges, search_path, triggers, anon and no-role refusals passed.'

-- Module registration contract, on an Access-only installation. Runs in a
-- disposable database: the synthetic module (fixtures/modules/demo.sql) and
-- Stock's registration (fixtures/modules/stock.sql) are loaded exactly as a
-- module's own migration would load them, without touching Access core.

-- API roles cannot see or call the registration API.
DO $$
DECLARE
  fn text;
  api text;
BEGIN
  FOREACH api IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    ASSERT NOT has_schema_privilege(api, 'private', 'USAGE'), api || ' can use private';
    FOREACH fn IN ARRAY ARRAY[
      'private.access_register_app(text,text,text,text,integer)',
      'private.access_update_app(text,text,text,text,integer)',
      'private.access_set_app_url(text,text)',
      'private.access_set_app_active(text,boolean)',
      'private.access_register_permission(text,text,text,text,text,text[])',
      'private.access_grant_role_permissions(text,text,text,text[])',
      'private.access_bootstrap_first_administrator(text,uuid)'] LOOP
      ASSERT NOT has_function_privilege(api, fn, 'EXECUTE'), api || ' can execute ' || fn;
    END LOOP;
  END LOOP;
END;
$$;

-- Invalid registrations are refused before anything changes.
DO $$
BEGIN
  BEGIN PERFORM private.access_register_app('Bad Key', 'X');
    RAISE EXCEPTION 'Bad application key accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM private.access_register_app('ok_key', 'X', NULL, 'red');
    RAISE EXCEPTION 'Bad colour accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM private.access_register_permission('ghost', 'view', NULL, 'Ghost');
    RAISE EXCEPTION 'Permission for an unregistered application accepted';
  EXCEPTION WHEN no_data_found THEN NULL; END;
  BEGIN PERFORM private.access_register_permission('access', 'view', NULL, 'View');
    RAISE EXCEPTION 'Module registered a core Access permission';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM private.access_set_app_url('access', 'javascript:alert(1)');
    RAISE EXCEPTION 'Script URL accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM private.access_set_app_active('access', false);
    RAISE EXCEPTION 'Access deactivated itself';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM private.access_set_app_active('missing_app', true);
    RAISE EXCEPTION 'Unregistered application activated';
  EXCEPTION WHEN no_data_found THEN NULL; END;
  ASSERT (SELECT count(*) FROM public.connected_apps) = 1;
  ASSERT (SELECT count(*) FROM public.permissions) = 4;
END;
$$;

-- A synthetic module registers itself.
\i fixtures/modules/demo.sql
DO $$
DECLARE
  got text;
BEGIN
  ASSERT (SELECT NOT is_active AND url IS NULL FROM public.connected_apps WHERE key = 'demo_module'),
    'A new application must start inactive and without a URL';
  SELECT string_agg(p.action || COALESCE('.' || p.resource, '') || ':' || r.name, ',' ORDER BY p.action || COALESCE('.' || p.resource, '') || ':' || r.name COLLATE "C") INTO got
  FROM public.role_permissions rp JOIN public.roles r ON r.id = rp.role_id
  JOIN public.permissions p ON p.id = rp.permission_id WHERE p.app = 'demo_module';
  ASSERT got = 'edit.widgets:admin,edit.widgets:editor,edit.widgets:super_admin,export:super_admin,'
    'view.widgets:admin,view.widgets:approver,view.widgets:editor,view.widgets:quality_assurance,'
    'view.widgets:super_admin,view.widgets:viewer', got;
  -- An unknown role aborts the registration without creating the permission.
  BEGIN
    PERFORM private.access_register_permission('demo_module', 'delete', 'widgets', 'Delete',
      NULL, ARRAY['owner']);
    RAISE EXCEPTION 'Unknown role accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  ASSERT NOT EXISTS (SELECT FROM public.permissions WHERE app = 'demo_module' AND action = 'delete');
  -- Duplicate unscoped keys stay impossible.
  BEGIN
    INSERT INTO public.permissions (app, action, resource, display_name) VALUES ('demo_module', 'export', NULL, 'Copy');
    RAISE EXCEPTION 'Duplicate unscoped permission accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
END;
$$;

-- Installation configuration and an administrator's change survive a re-run
-- of the module's registration.
SELECT private.access_set_app_url('demo_module', 'https://demo.example.test');
SELECT private.access_set_app_active('demo_module', true);
SELECT private.access_update_app('demo_module', 'Widgets', 'Installation label', 'bg-teal-500', 5);
DELETE FROM public.role_permissions rp USING public.roles r, public.permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND r.name = 'editor' AND p.app = 'demo_module' AND p.action = 'edit';
CREATE TEMP TABLE before_rerun AS SELECT p.id, p.display_name, count(rp.id) AS grants
  FROM public.permissions p LEFT JOIN public.role_permissions rp ON rp.permission_id = p.id
  GROUP BY p.id, p.display_name;
\i fixtures/modules/demo.sql
DO $$
BEGIN
  ASSERT (SELECT display_name = 'Widgets' AND url = 'https://demo.example.test' AND is_active AND sort_order = 5
    FROM public.connected_apps WHERE key = 'demo_module'), 'Re-registration changed installation configuration';
  ASSERT NOT EXISTS (
    (SELECT p.id, p.display_name, count(rp.id) FROM public.permissions p
       LEFT JOIN public.role_permissions rp ON rp.permission_id = p.id GROUP BY p.id, p.display_name)
    EXCEPT SELECT * FROM before_rerun), 'Re-registration changed permissions or restored a removed grant';
  ASSERT NOT private.access_register_app('demo_module', 'Demo Module');
  ASSERT NOT private.access_register_permission('demo_module', 'view', 'widgets', 'View Widgets');
END;
$$;

-- Stock registers its permissions with the grants production has today.
\i fixtures/modules/stock.sql
\i fixtures/modules/stock.sql
CREATE TEMP TABLE expected_registry (key text, role text);
\copy expected_registry FROM 'fixtures/rhino-registry.expected.tsv'
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM expected_registry WHERE key LIKE 'stock.%') = 26, 'Expected 26 Stock grants in the production fixture';
  ASSERT NOT EXISTS (
    (SELECT p.app || '.' || p.action || COALESCE('.' || p.resource, ''), r.name
     FROM public.role_permissions rp JOIN public.roles r ON r.id = rp.role_id
     JOIN public.permissions p ON p.id = rp.permission_id WHERE p.app = 'stock')
    EXCEPT SELECT key, role FROM expected_registry WHERE key LIKE 'stock.%'),
    'Stock grants beyond production';
  ASSERT NOT EXISTS (
    SELECT key, role FROM expected_registry WHERE key LIKE 'stock.%'
    EXCEPT
    SELECT p.app || '.' || p.action || COALESCE('.' || p.resource, ''), r.name
    FROM public.role_permissions rp JOIN public.roles r ON r.id = rp.role_id
    JOIN public.permissions p ON p.id = rp.permission_id WHERE p.app = 'stock'),
    'Stock grants missing compared with production';
  ASSERT (SELECT NOT is_active FROM public.connected_apps WHERE key = 'stock');
END;
$$;

-- Stock's runtime contract, through the same functions its policies call.
INSERT INTO auth.users (id, email) VALUES
  ('cccccccc-0000-4000-8000-000000000001', 'qa@example.test'),
  ('cccccccc-0000-4000-8000-000000000002', 'viewer@example.test'),
  ('cccccccc-0000-4000-8000-000000000003', 'norole@example.test'),
  ('cccccccc-0000-4000-8000-000000000004', 'editor@example.test');
INSERT INTO public.user_roles (user_id, role_id)
SELECT u.id, r.id FROM auth.users u JOIN public.roles r ON r.name = split_part(u.email, '@', 1)
WHERE u.email IN ('viewer@example.test', 'editor@example.test');
INSERT INTO public.user_roles (user_id, role_id)
SELECT 'cccccccc-0000-4000-8000-000000000001', id FROM public.roles WHERE name = 'quality_assurance';
-- An explicit denial for the editor; a grant beyond the role for the viewer.
INSERT INTO public.user_permissions (user_id, permission_id, granted)
SELECT 'cccccccc-0000-4000-8000-000000000004', id, false FROM public.permissions
  WHERE app = 'stock' AND action = 'scan' AND resource = 'inventory';
INSERT INTO public.user_permissions (user_id, permission_id, granted)
SELECT 'cccccccc-0000-4000-8000-000000000002', id, true FROM public.permissions
  WHERE app = 'stock' AND action = 'print' AND resource = 'labels';

SET ROLE authenticated;
SET request.jwt.claim.role = 'authenticated';
SET request.jwt.claim.sub = 'cccccccc-0000-4000-8000-000000000001';
DO $$
BEGIN
  ASSERT public.user_has_permission('stock', 'approve', 'inventory');
  ASSERT public.user_has_permission('stock', 'adjust_inventory', 'inventory');
  ASSERT NOT public.user_has_permission('stock', 'scan', 'inventory');
  ASSERT NOT public.user_has_permission('stock', 'approve', NULL), 'Resource matching must be exact';
  ASSERT public.current_user_hierarchy_level() = 50;
  -- Stock reads its keys as action.resource from get_my_permissions().
  ASSERT (SELECT string_agg(action || '.' || resource, ',' ORDER BY action || '.' || resource COLLATE "C") FROM public.get_my_permissions()
    WHERE app = 'stock') = 'adjust_inventory.inventory,approve.inventory,view.inventory';
  -- Stock's user lookup: its own role row, embedded role name.
  ASSERT (SELECT r.name FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = auth.uid()) = 'quality_assurance';
END;
$$;
SET request.jwt.claim.sub = 'cccccccc-0000-4000-8000-000000000004';
DO $$
BEGIN
  ASSERT public.user_has_permission('stock', 'print', 'labels');
  ASSERT NOT public.user_has_permission('stock', 'scan', 'inventory'), 'Explicit denial must win over the role';
  ASSERT NOT EXISTS (SELECT FROM public.get_my_permissions() WHERE app = 'stock' AND action = 'scan');
END;
$$;
SET request.jwt.claim.sub = 'cccccccc-0000-4000-8000-000000000002';
DO $$
BEGIN
  ASSERT public.current_user_hierarchy_level() = 10;
  ASSERT public.user_has_permission('stock', 'view', 'inventory');
  ASSERT public.user_has_permission('stock', 'print', 'labels'), 'User grant beyond the role';
  ASSERT NOT public.user_has_permission('stock', 'create', 'inventory');
  -- Deactivating an application is presentation only: it never changes authorization.
  ASSERT public.user_has_permission('demo_module', 'view', 'widgets');
END;
$$;
SET request.jwt.claim.sub = 'cccccccc-0000-4000-8000-000000000003';
DO $$
BEGIN
  -- No role: level 0 (so Stock's level >= 10 read policies refuse), no permissions.
  ASSERT public.current_user_hierarchy_level() = 0;
  ASSERT NOT EXISTS (SELECT FROM public.get_my_permissions());
  ASSERT NOT public.user_has_permission('stock', 'view', 'inventory');
  ASSERT NOT EXISTS (SELECT FROM public.user_roles);
END;
$$;
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;

SELECT private.access_set_app_active('demo_module', false);
SET ROLE authenticated;
SET request.jwt.claim.role = 'authenticated';
SET request.jwt.claim.sub = 'cccccccc-0000-4000-8000-000000000002';
DO $$
BEGIN
  ASSERT public.user_has_permission('demo_module', 'view', 'widgets'), 'Deactivation changed authorization';
  ASSERT (SELECT NOT is_active FROM public.connected_apps WHERE key = 'demo_module');
END;
$$;
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;

-- Missing metadata never breaks authorization: a permission whose
-- application has no registry row still resolves.
DELETE FROM public.connected_apps WHERE key = 'demo_module';
SET ROLE authenticated;
SET request.jwt.claim.role = 'authenticated';
SET request.jwt.claim.sub = 'cccccccc-0000-4000-8000-000000000002';
DO $$
BEGIN
  ASSERT public.user_has_permission('demo_module', 'view', 'widgets');
  ASSERT EXISTS (SELECT FROM public.get_my_permissions() WHERE app = 'demo_module');
END;
$$;
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;
\echo 'Module registration: API isolation, validation, synthetic module, re-run safety, Stock grants and contract passed.'

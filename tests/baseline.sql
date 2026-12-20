-- Clean-installation checks for a NEW Access installation, run right after
-- provisioning and before any fixture. Read-only except for one block that
-- creates synthetic accounts inside a transaction and rolls it back.
-- Used by tests/database.sh and by scripts/db/access-db.sh verify.

DO $$
DECLARE
  found text;
BEGIN
  -- Only Access's own tables (plus the provisioner's ledger) exist.
  SELECT string_agg(n.nspname || '.' || c.relname, ',' ORDER BY n.nspname || '.' || c.relname COLLATE "C") INTO found
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('public', 'private') AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND (n.nspname, c.relname) <> ('private', 'platform_migrations');
  ASSERT found = 'private.pending_user_removals,public.audit_logs,public.connected_apps,'
    'public.permissions,public.role_permissions,public.roles,public.user_permissions,public.user_roles',
    'Unexpected relations: ' || found;

  -- No business application objects.
  ASSERT to_regclass('public.product_codes') IS NULL AND to_regclass('public.product_stock') IS NULL
    AND to_regprocedure('public.enforce_product_codes_verified_only_update()') IS NULL
    AND to_regprocedure('public.log_audit_event(text,text,uuid,jsonb,jsonb)') IS NULL,
    'Business or legacy objects present';

  -- Core registry only: six roles, Access's four permissions and six grants,
  -- and Access itself as the only application.
  SELECT string_agg(name || ':' || hierarchy_level, ',' ORDER BY hierarchy_level DESC) INTO found
  FROM public.roles WHERE is_system;
  ASSERT found = 'super_admin:100,admin:80,editor:60,quality_assurance:50,approver:40,viewer:10', found;
  ASSERT (SELECT count(*) FROM public.roles) = 6;

  SELECT string_agg(app || '.' || action || COALESCE('.' || resource, ''), ',' ORDER BY app || '.' || action || COALESCE('.' || resource, '') COLLATE "C") INTO found
  FROM public.permissions;
  ASSERT found = 'access.manage_permissions,access.manage_roles,access.manage_users,access.view_audit_logs', found;

  SELECT string_agg(r.name || ':' || p.action, ',' ORDER BY r.name || ':' || p.action COLLATE "C") INTO found
  FROM public.role_permissions rp JOIN public.roles r ON r.id = rp.role_id
  JOIN public.permissions p ON p.id = rp.permission_id;
  ASSERT found = 'admin:manage_users,admin:view_audit_logs,super_admin:manage_permissions,'
    'super_admin:manage_roles,super_admin:manage_users,super_admin:view_audit_logs', found;

  SELECT string_agg(key || ':' || is_active, ',') INTO found FROM public.connected_apps;
  ASSERT found = 'access:true', found;
  ASSERT NOT EXISTS (SELECT FROM public.connected_apps WHERE url ~ 'rhinoautoglass|vercel\.app'),
    'Rhino URL in a new installation';

  -- No accounts, assignments, overrides or audit history are created.
  ASSERT NOT EXISTS (SELECT FROM auth.users), 'Provisioning created Auth users';
  ASSERT NOT EXISTS (SELECT FROM public.user_roles) AND NOT EXISTS (SELECT FROM public.user_permissions)
    AND NOT EXISTS (SELECT FROM public.audit_logs) AND NOT EXISTS (SELECT FROM private.pending_user_removals),
    'Provisioning created data';

  -- The shared authorization contract and the registration API exist.
  ASSERT to_regprocedure('public.user_has_permission(text,text,text)') IS NOT NULL
    AND to_regprocedure('public.get_my_permissions()') IS NOT NULL
    AND to_regprocedure('public.get_user_permissions(uuid)') IS NOT NULL
    AND to_regprocedure('public.current_user_hierarchy_level()') IS NOT NULL
    AND to_regprocedure('public.user_hierarchy_level(uuid)') IS NOT NULL
    AND to_regprocedure('private.access_register_app(text,text,text,text,integer)') IS NOT NULL
    AND to_regprocedure('private.access_register_permission(text,text,text,text,text,text[])') IS NOT NULL
    AND to_regprocedure('private.access_bootstrap_first_administrator(text,uuid)') IS NOT NULL,
    'Contract function missing';
  ASSERT EXISTS (SELECT FROM pg_catalog.pg_constraint
    WHERE conname = 'permissions_app_action_resource_key' AND conrelid = 'public.permissions'::regclass),
    'Modules rely on ON CONFLICT (app, action, resource)';
END;
$$;

-- Semantics on an Access-only installation, with synthetic accounts that are
-- rolled back: no role and viewer differ in level, not in permissions.
BEGIN;
INSERT INTO auth.users (id, email) VALUES
  ('bbbbbbbb-0000-4000-8000-000000000001', 'viewer@example.test'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'norole@example.test');
INSERT INTO public.user_roles (user_id, role_id)
  SELECT 'bbbbbbbb-0000-4000-8000-000000000001', id FROM public.roles WHERE name = 'viewer';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.role = 'authenticated';
SET LOCAL request.jwt.claim.sub = 'bbbbbbbb-0000-4000-8000-000000000001';
DO $$
BEGIN
  ASSERT public.current_user_hierarchy_level() = 10;
  ASSERT NOT EXISTS (SELECT FROM public.get_my_permissions()), 'Viewer has permissions without modules';
  ASSERT (SELECT r.name FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id) = 'viewer';
END;
$$;
SET LOCAL request.jwt.claim.sub = 'bbbbbbbb-0000-4000-8000-000000000002';
DO $$
BEGIN
  ASSERT public.current_user_hierarchy_level() = 0;
  ASSERT NOT EXISTS (SELECT FROM public.get_my_permissions());
  ASSERT NOT EXISTS (SELECT FROM public.user_roles), 'A user without a role sees a role row';
  ASSERT NOT public.user_has_permission('access', 'manage_users', NULL);
END;
$$;
ROLLBACK;
\echo 'Clean installation: Access-only objects, core registry, no data, no-role/viewer semantics passed.'

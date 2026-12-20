-- ============================================================================
-- Access module: clean standalone baseline
-- ============================================================================
-- Module:    access
-- Baseline:  20261220002000
--
-- Installs the complete Access database on a fresh Supabase project: Supabase
-- Auth present, the standard API roles (anon, authenticated, service_role)
-- present, and no application tables in `public`.
--
-- The result is equivalent to replaying supabase/migrations/ up to and
-- including 20261220002000_reconcile_permission_keys_and_access_grants.sql,
-- minus everything that belongs to other applications:
--   * no product_codes table, policies or trigger function (Rhino Code)
--   * no Rhino application registrations, URLs or permissions
--   * no legacy client audit writer (log_audit_event)
-- tests/database.sh proves the equivalence: it builds both databases and
-- compares their catalogs. Reviewed differences are listed in
-- tests/schema-equivalence.allow.
--
-- Migrations numbered after 20261220002000 are NOT folded in here. They are
-- applied after this file, by the provisioner for new installations and by
-- hand for the existing Rhino database, so each later change is written once.
-- Never edit this file to change behaviour: add a migration instead.
--
-- Apply it only through scripts/db/access-db.sh (or the Phase 1C platform
-- provisioner), which records it in private.platform_migrations. Never apply
-- it to the existing shared Rhino project.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. Prerequisites. Fail before changing anything.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  missing text;
BEGIN
  IF to_regclass('auth.users') IS NULL THEN
    RAISE EXCEPTION 'Access requires Supabase Auth: auth.users is missing';
  END IF;
  IF to_regprocedure('auth.uid()') IS NULL OR to_regprocedure('auth.role()') IS NULL THEN
    RAISE EXCEPTION 'Access requires Supabase Auth helpers auth.uid() and auth.role()';
  END IF;
  SELECT string_agg(r, ', ') INTO missing
  FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r
  WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = r);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Access requires the Supabase API roles; missing: %', missing;
  END IF;
  IF to_regclass('public.roles') IS NOT NULL OR to_regclass('public.user_roles') IS NOT NULL
     OR to_regclass('public.permissions') IS NOT NULL THEN
    RAISE EXCEPTION 'Access tables already exist; the baseline installs only into an empty application schema';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Schemas
-- ----------------------------------------------------------------------------
-- `public` holds the shared contract (tables, RPCs) that PostgREST exposes.
-- `private` holds implementation helpers. It is never exposed or granted.
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Tables
-- ----------------------------------------------------------------------------
CREATE TABLE public.roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text UNIQUE NOT NULL,
  display_name text NOT NULL,
  description text,
  hierarchy_level int NOT NULL DEFAULT 0,
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Registry of applications sharing this installation. Presentation and
-- launcher metadata only: authorization never reads it.
CREATE TABLE public.connected_apps (
  key text PRIMARY KEY,
  display_name text NOT NULL,
  description text,
  url text,
  color text NOT NULL DEFAULT 'bg-slate-500',
  sort_order int NOT NULL DEFAULT 999,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app text NOT NULL,
  action text NOT NULL,
  resource text,
  display_name text NOT NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Modules register with ON CONFLICT (app, action, resource): keep this name.
  CONSTRAINT permissions_app_action_resource_key UNIQUE (app, action, resource)
);
-- NULLs never compare equal, so unscoped keys need their own unique index.
CREATE UNIQUE INDEX permissions_unscoped_key ON public.permissions (app, action)
  WHERE resource IS NULL;

CREATE TABLE public.role_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role_id uuid NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (role_id, permission_id)
);

CREATE TABLE public.user_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  granted boolean NOT NULL DEFAULT true,
  granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, permission_id)
);

-- One role per user. No row means no role (hierarchy level 0, no grants).
CREATE TABLE public.user_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES public.roles(id),
  assigned_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  assigned_at timestamptz DEFAULT now(),
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Acting user. NULL once that user has been deleted; user_email still identifies them.
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  user_email varchar(255) NOT NULL,
  action varchar(50) NOT NULL,
  resource_type varchar(50) NOT NULL,
  resource_id uuid,
  old_data jsonb,
  new_data jsonb,
  -- Present for compatibility; triggers cannot see request headers.
  ip_address inet,
  user_agent text,
  created_at timestamptz DEFAULT now(),
  -- Every row written by this baseline's writers is server-recorded.
  server_recorded boolean NOT NULL DEFAULT true,
  -- Modules choose their own vocabulary; only the shape is fixed here.
  CONSTRAINT audit_logs_action_check CHECK (action::text ~ '^[a-z][a-z0-9_]*$')
);
COMMENT ON COLUMN public.audit_logs.user_id IS
  'Acting user. NULL once that user has been deleted (FK ON DELETE SET NULL); user_email still identifies them.';
CREATE INDEX audit_logs_created_at_desc_idx ON public.audit_logs (created_at DESC);
CREATE INDEX idx_audit_logs_action ON public.audit_logs (action);
CREATE INDEX idx_audit_logs_resource_id ON public.audit_logs (resource_id);
CREATE INDEX idx_audit_logs_user_id ON public.audit_logs (user_id);

-- Keeps access revoked across the separate Supabase Auth deactivation call.
CREATE TABLE private.pending_user_removals (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 3. Core seed: roles and Access's own permissions
-- ----------------------------------------------------------------------------
INSERT INTO public.roles (name, display_name, description, hierarchy_level, is_system) VALUES
  ('super_admin',       'Super Admin',       'Full system access, can manage all roles and permissions', 100, true),
  ('admin',             'Admin',             'Can manage users and most settings',                       80,  true),
  ('editor',            'Editor',            'Can create and edit content across apps',                  60,  true),
  ('quality_assurance', 'Quality Assurance', 'Can review, approve/reject, and flag items',               50,  true),
  ('approver',          'Approver',          'Can approve submissions and changes',                      40,  true),
  ('viewer',            'Viewer',            'Read-only access',                                         10,  true);

INSERT INTO public.permissions (app, action, resource, display_name, description) VALUES
  ('access', 'manage_users',       NULL, 'Manage Users',       'Add, remove, and edit users'),
  ('access', 'manage_roles',       NULL, 'Manage Roles',       'Create and edit role definitions'),
  ('access', 'manage_permissions', NULL, 'Manage Permissions', 'Assign permissions to roles and users'),
  ('access', 'view_audit_logs',    NULL, 'View Audit Logs',    'View system audit trail');

-- super_admin: every Access permission. admin: all but role/permission definitions.
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r JOIN public.permissions p ON p.app = 'access'
WHERE r.name = 'super_admin'
   OR (r.name = 'admin' AND p.action NOT IN ('manage_roles', 'manage_permissions'));

-- Access registers itself. Its URL is installation configuration, set by the
-- provisioner (ACCESS_APP_URL); no installation inherits another's address.
INSERT INTO public.connected_apps (key, display_name, description, url, color, sort_order, is_active)
VALUES ('access', 'Access', 'Centralized user, role, and permission management', NULL, 'bg-blue-500', 10, true);

-- ----------------------------------------------------------------------------
-- 4. Functions
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.update_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- Real role-level lookup. Internal: called only by SECURITY DEFINER functions.
CREATE FUNCTION private.hierarchy_level(p_user_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT r.hierarchy_level
     FROM public.user_roles ur
     JOIN public.roles r ON r.id = ur.role_id
     WHERE ur.user_id = p_user_id),
    0
  );
$$;
COMMENT ON FUNCTION private.hierarchy_level(uuid) IS
  'Real role-level lookup. Internal: called only by SECURITY DEFINER functions owned by postgres. See migration 015.';

-- Masked lookup: other users read as 0 unless the caller is admin (80+).
CREATE FUNCTION public.user_hierarchy_level(p_user_id uuid)
RETURNS integer
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_user_id = auth.uid()
      OR auth.role() = 'service_role'
      OR private.hierarchy_level(auth.uid()) >= 80
    THEN private.hierarchy_level(p_user_id)
    ELSE 0
  END;
$$;

CREATE FUNCTION public.current_user_hierarchy_level()
RETURNS integer
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.hierarchy_level(auth.uid());
$$;

-- (role grants UNION user grants) MINUS user denials, for the current user.
-- Resource matching is exact: NULL only matches NULL. No super_admin bypass.
CREATE FUNCTION public.user_has_permission(
  p_app text,
  p_action text,
  p_resource text DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.role_permissions rp ON rp.role_id = ur.role_id
    JOIN public.permissions p ON p.id = rp.permission_id
    WHERE ur.user_id = auth.uid()
      AND p.app = p_app
      AND p.action = p_action
      AND p.resource IS NOT DISTINCT FROM p_resource

    UNION ALL

    SELECT 1
    FROM public.user_permissions up
    JOIN public.permissions p ON p.id = up.permission_id
    WHERE up.user_id = auth.uid()
      AND up.granted = true
      AND p.app = p_app
      AND p.action = p_action
      AND p.resource IS NOT DISTINCT FROM p_resource
  )
  AND NOT EXISTS (
    SELECT 1
    FROM public.user_permissions up
    JOIN public.permissions p ON p.id = up.permission_id
    WHERE up.user_id = auth.uid()
      AND up.granted = false
      AND p.app = p_app
      AND p.action = p_action
      AND p.resource IS NOT DISTINCT FROM p_resource
  );
$$;

-- Normal users can only read their own permissions; admins can inspect others.
CREATE FUNCTION public.get_user_permissions(p_user_id uuid)
RETURNS TABLE (app text, action text, resource text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'Authentication required'
        USING ERRCODE = '42501';
    END IF;

    IF p_user_id IS DISTINCT FROM auth.uid()
       AND public.current_user_hierarchy_level() < 80 THEN
      RAISE EXCEPTION 'Not allowed to inspect permissions for another user'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN QUERY
  SELECT DISTINCT p.app, p.action, p.resource
  FROM (
    SELECT rp.permission_id
    FROM public.user_roles ur
    JOIN public.role_permissions rp ON rp.role_id = ur.role_id
    WHERE ur.user_id = p_user_id

    UNION

    SELECT up.permission_id
    FROM public.user_permissions up
    WHERE up.user_id = p_user_id AND up.granted = true
  ) granted
  JOIN public.permissions p ON p.id = granted.permission_id
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.user_permissions up2
    WHERE up2.user_id = p_user_id
      AND up2.permission_id = granted.permission_id
      AND up2.granted = false
  );
END;
$$;

-- The current user's effective permissions. Child apps use this by default.
CREATE FUNCTION public.get_my_permissions()
RETURNS TABLE (app text, action text, resource text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT * FROM public.get_user_permissions(auth.uid());
$$;

-- Users with effective access per app, for the admin summary. Child apps count
-- effective `view`; Access has no view action, so any Access permission counts.
CREATE FUNCTION public.get_app_access_counts()
RETURNS TABLE (app text, users_with_access bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'Authentication required'
        USING ERRCODE = '42501';
    END IF;

    IF NOT public.user_has_permission('access', 'manage_users', NULL) THEN
      RAISE EXCEPTION 'Manage Users access is required'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN QUERY
  WITH granted AS (
    SELECT ur.user_id, rp.permission_id
    FROM public.user_roles ur
    JOIN public.role_permissions rp ON rp.role_id = ur.role_id

    UNION

    SELECT up.user_id, up.permission_id
    FROM public.user_permissions up
    WHERE up.granted = true
  ),
  effective AS (
    SELECT g.user_id, p.app, p.action
    FROM granted g
    JOIN public.permissions p ON p.id = g.permission_id
    JOIN auth.users u ON u.id = g.user_id
    WHERE u.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM public.user_permissions up2
        WHERE up2.user_id = g.user_id
          AND up2.permission_id = g.permission_id
          AND up2.granted = false
      )
  )
  SELECT e.app, count(DISTINCT e.user_id)::bigint AS users_with_access
  FROM effective e
  WHERE e.action = 'view'
     OR (
       e.app = 'access'
       AND NOT EXISTS (
         SELECT 1
         FROM public.permissions access_view
         WHERE access_view.app = 'access'
           AND access_view.action = 'view'
       )
     )
  GROUP BY e.app;
END;
$$;

-- Validated, atomic replacement of a user's overrides. Internal: only the
-- revision-checked public wrapper below calls it.
CREATE FUNCTION private.replace_user_permission_overrides(
  p_user_id uuid,
  p_grants uuid[] DEFAULT '{}'::uuid[],
  p_revokes uuid[] DEFAULT '{}'::uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  actor_id uuid := auth.uid();
  grants uuid[] := COALESCE(p_grants, '{}'::uuid[]);
  revokes uuid[] := COALESCE(p_revokes, '{}'::uuid[]);
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user is required'
      USING ERRCODE = '22004';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.users u
    WHERE u.id = p_user_id
  ) THEN
    RAISE EXCEPTION 'Target user does not exist'
      USING ERRCODE = 'P0002';
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    IF actor_id IS NULL THEN
      RAISE EXCEPTION 'Authentication required'
        USING ERRCODE = '42501';
    END IF;

    IF NOT public.user_has_permission('access', 'manage_permissions', NULL) THEN
      RAISE EXCEPTION 'Manage Permissions access is required'
        USING ERRCODE = '42501';
    END IF;

    -- Compare real levels via the private helper (the public wrapper
    -- returns 0 for non-admin callers asking about other users).
    IF private.hierarchy_level(p_user_id) >= private.hierarchy_level(actor_id) THEN
      RAISE EXCEPTION 'Cannot update permissions for a user at or above your own level'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT permission_id
      FROM unnest(grants) AS grant_items(permission_id)
      GROUP BY permission_id
      HAVING count(*) > 1
    ) duplicates
  ) THEN
    RAISE EXCEPTION 'Duplicate grant permission IDs are not allowed'
      USING ERRCODE = '22000';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT permission_id
      FROM unnest(revokes) AS revoke_items(permission_id)
      GROUP BY permission_id
      HAVING count(*) > 1
    ) duplicates
  ) THEN
    RAISE EXCEPTION 'Duplicate revoke permission IDs are not allowed'
      USING ERRCODE = '22000';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(grants) AS grant_items(permission_id)
    JOIN unnest(revokes) AS revoke_items(permission_id) USING (permission_id)
  ) THEN
    RAISE EXCEPTION 'A permission cannot be both granted and revoked'
      USING ERRCODE = '22000';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT permission_id FROM unnest(grants) AS grant_items(permission_id)
      UNION
      SELECT permission_id FROM unnest(revokes) AS revoke_items(permission_id)
    ) requested
    LEFT JOIN public.permissions p ON p.id = requested.permission_id
    WHERE p.id IS NULL
  ) THEN
    RAISE EXCEPTION 'One or more permission IDs are invalid'
      USING ERRCODE = '22000';
  END IF;

  DELETE FROM public.user_permissions
  WHERE user_id = p_user_id;

  INSERT INTO public.user_permissions (user_id, permission_id, granted, granted_by)
  SELECT p_user_id, overrides.permission_id, overrides.granted, actor_id
  FROM (
    SELECT permission_id, true AS granted
    FROM unnest(grants) AS grant_items(permission_id)

    UNION ALL

    SELECT permission_id, false AS granted
    FROM unnest(revokes) AS revoke_items(permission_id)
  ) overrides;
END;
$$;

CREATE FUNCTION public.pending_access_removals(p_user_ids uuid[])
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT ARRAY(SELECT user_id FROM private.pending_user_removals WHERE user_id = ANY(p_user_ids));
$$;

-- A missing assignment is level zero. Failed or invisible lookups must never
-- be interpreted as a missing assignment by a caller with Auth admin access.
CREATE FUNCTION public.access_target_levels(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor_level int := private.hierarchy_level(auth.uid());
  target_level int;
BEGIN
  IF auth.uid() IS NULL OR actor_level < 80 THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  SELECT CASE WHEN ur.user_id IS NULL THEN 0 ELSE r.hierarchy_level END
    INTO target_level
  FROM auth.users u
  LEFT JOIN public.user_roles ur ON ur.user_id = u.id
  LEFT JOIN public.roles r ON r.id = ur.role_id
  WHERE u.id = p_user_id AND u.deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found' USING ERRCODE = 'P0002';
  END IF;
  IF target_level IS NULL OR target_level >= actor_level OR auth.uid() = p_user_id THEN
    RAISE EXCEPTION 'Invalid target level' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'requesterLevel', actor_level, 'targetLevel', target_level,
    'pendingRemoval', EXISTS (SELECT FROM private.pending_user_removals WHERE user_id = p_user_id)
  );
END;
$$;

CREATE FUNCTION public.get_user_override_snapshot(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  snapshot jsonb;
BEGIN
  IF auth.uid() IS NULL
     OR NOT public.user_has_permission('access', 'manage_permissions', NULL)
     OR EXISTS (SELECT FROM private.pending_user_removals WHERE user_id = p_user_id)
     OR private.hierarchy_level(p_user_id) >= private.hierarchy_level(auth.uid()) THEN
    RAISE EXCEPTION 'Cannot manage permissions for this user' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'user_id', u.id, 'role_id', ur.role_id,
    'role_permission_ids', COALESCE((
      SELECT jsonb_agg(rp.permission_id ORDER BY rp.permission_id)
      FROM public.role_permissions rp WHERE rp.role_id = ur.role_id
    ), '[]'::jsonb),
    'data', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('permission_id', up.permission_id,
                                         'granted', up.granted) ORDER BY up.permission_id)
      FROM public.user_permissions up WHERE up.user_id = u.id
    ), '[]'::jsonb)
  ) INTO snapshot
  FROM auth.users u LEFT JOIN public.user_roles ur ON ur.user_id = u.id
  WHERE u.id = p_user_id AND u.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found' USING ERRCODE = 'P0002';
  END IF;
  -- Content version for optimistic concurrency. Authorization is checked above.
  RETURN snapshot || jsonb_build_object('revision', md5(snapshot::text));
END;
$$;

CREATE FUNCTION public.replace_user_permission_overrides(
  p_user_id uuid, p_grants uuid[], p_revokes uuid[], p_revision text, p_clear boolean
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  current_snapshot jsonb;
BEGIN
  IF p_grants IS NULL OR p_revokes IS NULL OR p_revision IS NULL OR
     (cardinality(p_grants) + cardinality(p_revokes) = 0) IS DISTINCT FROM p_clear THEN
    RAISE EXCEPTION 'Incomplete override replacement' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
  current_snapshot := public.get_user_override_snapshot(p_user_id);
  IF current_snapshot->>'revision' IS DISTINCT FROM p_revision THEN
    RAISE EXCEPTION 'Permissions changed. Reload before saving.' USING ERRCODE = '40001';
  END IF;
  PERFORM private.replace_user_permission_overrides(p_user_id, p_grants, p_revokes);
END;
$$;

CREATE FUNCTION private.guard_access_assignment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.user_id IS DISTINCT FROM NEW.user_id THEN
    RAISE EXCEPTION 'Cannot move an assignment between users' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text, 0));
  IF EXISTS (SELECT FROM private.pending_user_removals WHERE user_id = NEW.user_id)
     OR NOT EXISTS (SELECT FROM auth.users WHERE id = NEW.user_id AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'User is being removed' USING ERRCODE = '42501';
  END IF;
  IF TG_TABLE_NAME = 'user_roles' AND auth.uid() IS NOT NULL THEN
    IF NOT public.user_has_permission('access', 'manage_users', NULL) THEN
      RAISE EXCEPTION 'Manage Users access required' USING ERRCODE = '42501';
    END IF;
    NEW.assigned_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.prepare_user_removal(p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
  PERFORM public.access_target_levels(p_user_id);
  INSERT INTO private.pending_user_removals(user_id, actor_id)
    VALUES (p_user_id, auth.uid())
    ON CONFLICT (user_id) DO UPDATE SET actor_id = auth.uid();
  DELETE FROM public.user_permissions WHERE user_id = p_user_id;
  DELETE FROM public.user_roles WHERE user_id = p_user_id;
  IF EXISTS (SELECT FROM public.user_permissions WHERE user_id = p_user_id)
     OR EXISTS (SELECT FROM public.user_roles WHERE user_id = p_user_id) THEN
    RAISE EXCEPTION 'Incomplete access removal';
  END IF;
  INSERT INTO public.audit_logs(user_id, user_email, action, resource_type, resource_id)
    SELECT id, email, 'update', 'user_removal_pending', p_user_id
    FROM auth.users WHERE id = auth.uid();
  RETURN true;
END;
$$;

-- Only the Auth transition completes a pending request. The audit row and
-- marker deletion commit with the soft delete, even for a roleless account.
CREATE FUNCTION private.complete_user_removal()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid;
BEGIN
  DELETE FROM private.pending_user_removals WHERE user_id = NEW.id RETURNING actor_id INTO actor;
  IF FOUND THEN
    INSERT INTO public.audit_logs(user_id, user_email, action, resource_type, resource_id)
      VALUES ((SELECT id FROM auth.users WHERE id = actor),
              COALESCE((SELECT email FROM auth.users WHERE id = actor), 'system'),
              'delete', 'user', NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.access_removal_complete(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT FROM auth.users WHERE id = p_user_id AND deleted_at IS NOT NULL)
     AND NOT EXISTS (SELECT FROM private.pending_user_removals WHERE user_id = p_user_id)
     AND NOT EXISTS (SELECT FROM public.user_roles WHERE user_id = p_user_id)
     AND NOT EXISTS (SELECT FROM public.user_permissions WHERE user_id = p_user_id);
$$;

CREATE FUNCTION public.log_role_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  known_actor uuid := auth.uid();
  actor_id uuid;
  actor_email text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- OLD.assigned_by is whoever granted the role, not whoever is removing it,
    -- so it is only a fallback for attribution of last resort.
    actor_id := COALESCE(known_actor, OLD.assigned_by, OLD.user_id);
    -- The actor can be the user being deleted (their rows cascade away with
    -- them). Referencing them would violate the foreign key; record NULL.
    IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = actor_id) THEN
      actor_id := NULL;
    END IF;
    actor_email := COALESCE(
      (SELECT email FROM auth.users WHERE id = known_actor),
      'system'
    );

    INSERT INTO public.audit_logs (
      action, resource_type, resource_id, old_data, new_data, user_id, user_email
    ) VALUES (
      'delete', 'user_role', OLD.user_id, to_jsonb(OLD), NULL,
      actor_id, actor_email
    );

    RETURN OLD;
  END IF;

  actor_id := COALESCE(NEW.assigned_by, known_actor, NEW.user_id);
  actor_email := COALESCE(
    (SELECT email FROM auth.users WHERE id = actor_id),
    (SELECT email FROM auth.users WHERE id = NEW.user_id),
    'system'
  );

  INSERT INTO public.audit_logs (
    action, resource_type, resource_id, old_data, new_data, user_id, user_email
  ) VALUES (
    CASE WHEN TG_OP = 'INSERT' THEN 'create' ELSE 'update' END,
    'user_role',
    NEW.user_id,
    CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE NULL END,
    to_jsonb(NEW),
    actor_id,
    actor_email
  );

  RETURN NEW;
END;
$$;

-- resource_id is the SUBJECT user, so filtering the audit log by a user id
-- returns their role and override history together.
CREATE FUNCTION public.log_permission_override_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  known_actor uuid := auth.uid();
  subject_id uuid := COALESCE(NEW.user_id, OLD.user_id);
  granted_by_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.granted_by ELSE NEW.granted_by END;
  actor_id uuid := COALESCE(known_actor, granted_by_id, subject_id);
BEGIN
  -- The actor can be the user being deleted (their rows cascade away with
  -- them). Referencing them would violate the foreign key; record NULL.
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = actor_id) THEN
    actor_id := NULL;
  END IF;

  INSERT INTO public.audit_logs (
    action, resource_type, resource_id, old_data, new_data, user_id, user_email
  ) VALUES (
    CASE TG_OP
      WHEN 'INSERT' THEN 'create'
      WHEN 'UPDATE' THEN 'update'
      ELSE 'delete'
    END,
    'user_permission',
    subject_id,
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END,
    actor_id,
    COALESCE((SELECT email FROM auth.users WHERE id = known_actor), 'system')
  );

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

-- Signed-in sessions cannot choose the recorded actor or time.
CREATE FUNCTION private.stamp_audit_actor()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  NEW.user_id := auth.uid();
  NEW.user_email := (SELECT email FROM auth.users WHERE id = NEW.user_id);
  NEW.created_at := now();
  RETURN NEW;
END;
$$;

-- The server supplies the actor from getUser(), never from a request body.
-- No free-form JSON, passwords or client-supplied email addresses.
CREATE FUNCTION public.record_access_auth_event(
  p_actor_id uuid, p_target_id uuid, p_event text,
  p_requested_role uuid DEFAULT NULL, p_email_was_confirmed boolean DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  payload jsonb;
BEGIN
  IF p_event = 'invite' AND p_requested_role IS NOT NULL THEN
    payload := jsonb_build_object('email', (SELECT email FROM auth.users WHERE id = p_target_id),
                                  'requested_role_id', p_requested_role);
  ELSIF p_event = 'password_set' AND p_email_was_confirmed IS NOT NULL THEN
    payload := jsonb_build_object('email_was_confirmed', p_email_was_confirmed);
  ELSE
    RAISE EXCEPTION 'Invalid Auth event' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.audit_logs(user_id, user_email, action, resource_type, resource_id, new_data)
    VALUES (p_actor_id, (SELECT email FROM auth.users WHERE id = p_actor_id),
            p_event, 'user', p_target_id, payload);
END;
$$;

-- Search and paging in SQL, so a filter never reports absence for rows the
-- browser had not loaded. LIKE wildcards in user input are neutralised.
CREATE FUNCTION public.search_audit_logs(
  p_query text DEFAULT NULL,
  p_limit int DEFAULT 50,
  p_offset int DEFAULT 0
)
RETURNS TABLE (
  id text,
  action text,
  resource_type text,
  resource_id text,
  old_data jsonb,
  new_data jsonb,
  user_id text,
  user_email text,
  created_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit int := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_offset int := GREATEST(COALESCE(p_offset, 0), 0);
  v_query text := NULLIF(btrim(COALESCE(p_query, '')), '');
  v_pattern text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'Authentication required'
        USING ERRCODE = '42501';
    END IF;

    IF NOT public.user_has_permission('access', 'view_audit_logs', NULL) THEN
      RAISE EXCEPTION 'View Audit Logs access is required'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_query IS NOT NULL THEN
    v_pattern := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;

  RETURN QUERY
  WITH filtered AS (
    SELECT a.*
    FROM public.audit_logs a
    WHERE v_pattern IS NULL
       OR a.action ILIKE v_pattern ESCAPE '\'
       OR a.resource_type ILIKE v_pattern ESCAPE '\'
       OR a.resource_id::text ILIKE v_pattern ESCAPE '\'
       OR COALESCE(a.user_email, '') ILIKE v_pattern ESCAPE '\'
  )
  SELECT
    f.id::text,
    f.action::text,
    f.resource_type::text,
    f.resource_id::text,
    f.old_data::jsonb,
    f.new_data::jsonb,
    f.user_id::text,
    f.user_email::text,
    f.created_at::timestamptz,
    COUNT(*) OVER ()::bigint AS total_count
  FROM filtered f
  ORDER BY f.created_at DESC, f.id DESC
  LIMIT v_limit OFFSET v_offset;
END;
$$;

-- search_audit_logs plus the server_recorded flag. Same permission check.
CREATE FUNCTION public.search_access_audit(p_query text, p_limit int, p_offset int)
RETURNS TABLE (
  id text, action text, resource_type text, resource_id text, old_data jsonb, new_data jsonb,
  user_id text, user_email text, created_at timestamptz, total_count bigint, server_recorded boolean
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.*, a.server_recorded
  FROM public.search_audit_logs(p_query, p_limit, p_offset) s
  JOIN public.audit_logs a ON a.id = s.id::uuid
  ORDER BY s.created_at DESC, s.id DESC;
$$;

-- ----------------------------------------------------------------------------
-- 5. Triggers
-- ----------------------------------------------------------------------------
CREATE TRIGGER set_roles_updated_at
  BEFORE UPDATE ON public.roles
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER set_connected_apps_updated_at
  BEFORE UPDATE ON public.connected_apps
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER set_user_roles_updated_at
  BEFORE UPDATE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

CREATE TRIGGER guard_role_assignment BEFORE INSERT OR UPDATE OF user_id, role_id, assigned_by
  ON public.user_roles FOR EACH ROW EXECUTE FUNCTION private.guard_access_assignment();
CREATE TRIGGER guard_override_assignment BEFORE INSERT OR UPDATE OF user_id, permission_id, granted
  ON public.user_permissions FOR EACH ROW EXECUTE FUNCTION private.guard_access_assignment();

CREATE TRIGGER audit_user_role_changes
  AFTER INSERT OR UPDATE OR DELETE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.log_role_change();
CREATE TRIGGER audit_user_permission_changes
  AFTER INSERT OR UPDATE OR DELETE ON public.user_permissions
  FOR EACH ROW EXECUTE FUNCTION public.log_permission_override_change();

CREATE TRIGGER stamp_audit_actor BEFORE INSERT ON public.audit_logs
  FOR EACH ROW WHEN (auth.uid() IS NOT NULL) EXECUTE FUNCTION private.stamp_audit_actor();

CREATE TRIGGER complete_access_removal AFTER UPDATE OF deleted_at ON auth.users
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION private.complete_user_removal();

-- ----------------------------------------------------------------------------
-- 6. Row level security
-- ----------------------------------------------------------------------------
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connected_apps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Reference data: every signed-in user reads it; only super_admin may change
-- it. The write policies only matter where a write privilege was granted.
CREATE POLICY "Authenticated users can view roles"
  ON public.roles FOR SELECT TO authenticated USING (true);
CREATE POLICY "Only super_admin can insert roles"
  ON public.roles FOR INSERT TO authenticated
  WITH CHECK (current_user_hierarchy_level() >= 100);
CREATE POLICY "Only super_admin can update roles"
  ON public.roles FOR UPDATE TO authenticated
  USING (current_user_hierarchy_level() >= 100)
  WITH CHECK (current_user_hierarchy_level() >= 100);
CREATE POLICY "Only super_admin can delete roles"
  ON public.roles FOR DELETE TO authenticated
  USING (current_user_hierarchy_level() >= 100 AND is_system = false);

CREATE POLICY "Authenticated users can view connected_apps"
  ON public.connected_apps FOR SELECT TO authenticated USING (true);
CREATE POLICY "Only super_admin can insert connected_apps"
  ON public.connected_apps FOR INSERT TO authenticated
  WITH CHECK (current_user_hierarchy_level() >= 100);
CREATE POLICY "Only super_admin can update connected_apps"
  ON public.connected_apps FOR UPDATE TO authenticated
  USING (current_user_hierarchy_level() >= 100)
  WITH CHECK (current_user_hierarchy_level() >= 100);
CREATE POLICY "Only super_admin can delete connected_apps"
  ON public.connected_apps FOR DELETE TO authenticated
  USING (current_user_hierarchy_level() >= 100);

CREATE POLICY "Authenticated users can view permissions"
  ON public.permissions FOR SELECT TO authenticated USING (true);
CREATE POLICY "Only super_admin can insert permissions"
  ON public.permissions FOR INSERT TO authenticated
  WITH CHECK (current_user_hierarchy_level() >= 100);
CREATE POLICY "Only super_admin can update permissions"
  ON public.permissions FOR UPDATE TO authenticated
  USING (current_user_hierarchy_level() >= 100)
  WITH CHECK (current_user_hierarchy_level() >= 100);
CREATE POLICY "Only super_admin can delete permissions"
  ON public.permissions FOR DELETE TO authenticated
  USING (current_user_hierarchy_level() >= 100);

CREATE POLICY "Admins can view role_permissions"
  ON public.role_permissions FOR SELECT TO authenticated
  USING (current_user_hierarchy_level() >= 80);
CREATE POLICY "Only super_admin can insert role_permissions"
  ON public.role_permissions FOR INSERT TO authenticated
  WITH CHECK (current_user_hierarchy_level() >= 100);
CREATE POLICY "Only super_admin can update role_permissions"
  ON public.role_permissions FOR UPDATE TO authenticated
  USING (current_user_hierarchy_level() >= 100)
  WITH CHECK (current_user_hierarchy_level() >= 100);
CREATE POLICY "Only super_admin can delete role_permissions"
  ON public.role_permissions FOR DELETE TO authenticated
  USING (current_user_hierarchy_level() >= 100);

-- Assignments: own row, or admins (80+) within the hierarchy. The guard
-- trigger adds manage_users and pending-removal checks. DELETE has no grant:
-- removal goes through prepare_user_removal.
CREATE POLICY "Users can view own role"
  ON public.user_roles FOR SELECT TO authenticated
  USING (user_id = auth.uid());
CREATE POLICY "Admins can view all user_roles"
  ON public.user_roles FOR SELECT TO authenticated
  USING (current_user_hierarchy_level() >= 80);
CREATE POLICY "Admins can insert user_roles"
  ON public.user_roles FOR INSERT TO authenticated
  WITH CHECK (
    current_user_hierarchy_level() >= 80
    AND (SELECT hierarchy_level FROM public.roles WHERE id = role_id) < current_user_hierarchy_level()
  );
CREATE POLICY "Admins can update user_roles"
  ON public.user_roles FOR UPDATE TO authenticated
  USING (
    current_user_hierarchy_level() >= 80
    AND public.user_hierarchy_level(user_id) < current_user_hierarchy_level()
  )
  WITH CHECK (
    current_user_hierarchy_level() >= 80
    AND (SELECT hierarchy_level FROM public.roles WHERE id = role_id) < current_user_hierarchy_level()
  );
CREATE POLICY "Admins can delete user_roles"
  ON public.user_roles FOR DELETE TO authenticated
  USING (
    current_user_hierarchy_level() >= 80
    AND public.user_hierarchy_level(user_id) < current_user_hierarchy_level()
  );

-- Overrides: own rows only. Admins read and write through the override RPCs.
CREATE POLICY "Users can view own permissions"
  ON public.user_permissions FOR SELECT TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY "Only admins can view audit logs"
  ON public.audit_logs FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.user_roles ur
      JOIN public.roles r ON r.id = ur.role_id
      WHERE ur.user_id = auth.uid() AND r.hierarchy_level >= 80
    )
  );

-- ----------------------------------------------------------------------------
-- 7. Privileges. Explicit, so the result is the same whatever the project's
-- default privileges are (Supabase's current restricted defaults or the older
-- broad ones).
-- ----------------------------------------------------------------------------
REVOKE ALL ON TABLE
  public.roles, public.connected_apps, public.permissions, public.role_permissions,
  public.user_permissions, public.user_roles, public.audit_logs
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE private.pending_user_removals FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.roles, public.permissions, public.role_permissions,
  public.user_roles, public.connected_apps TO authenticated;
GRANT INSERT, UPDATE ON public.user_roles TO authenticated;

DO $$
DECLARE
  fn regprocedure;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname, p.proname) IN (
      ('public', 'update_updated_at'), ('public', 'user_hierarchy_level'),
      ('public', 'current_user_hierarchy_level'), ('public', 'user_has_permission'),
      ('public', 'get_user_permissions'), ('public', 'get_my_permissions'),
      ('public', 'get_app_access_counts'), ('public', 'pending_access_removals'),
      ('public', 'access_target_levels'), ('public', 'get_user_override_snapshot'),
      ('public', 'replace_user_permission_overrides'), ('public', 'prepare_user_removal'),
      ('public', 'access_removal_complete'), ('public', 'log_role_change'),
      ('public', 'log_permission_override_change'), ('public', 'record_access_auth_event'),
      ('public', 'search_audit_logs'), ('public', 'search_access_audit'),
      ('private', 'hierarchy_level'), ('private', 'replace_user_permission_overrides'),
      ('private', 'guard_access_assignment'), ('private', 'complete_user_removal'),
      ('private', 'stamp_audit_actor'))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', fn);
  END LOOP;
END;
$$;

-- Shared authorization contract used by every application.
GRANT EXECUTE ON FUNCTION
  public.user_has_permission(text, text, text),
  public.get_my_permissions(),
  public.get_user_permissions(uuid),
  public.current_user_hierarchy_level(),
  public.user_hierarchy_level(uuid)
  TO authenticated, service_role;

-- Access administration RPCs. Each checks the caller's permissions inside.
GRANT EXECUTE ON FUNCTION
  public.get_app_access_counts(),
  public.search_audit_logs(text, integer, integer),
  public.search_access_audit(text, integer, integer)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.access_target_levels(uuid),
  public.get_user_override_snapshot(uuid),
  public.replace_user_permission_overrides(uuid, uuid[], uuid[], text, boolean),
  public.prepare_user_removal(uuid)
  TO authenticated;

-- Server-only RPCs (Access's API routes, with the service role key).
GRANT EXECUTE ON FUNCTION
  public.pending_access_removals(uuid[]),
  public.access_removal_complete(uuid),
  public.record_access_auth_event(uuid, uuid, text, uuid, boolean)
  TO service_role;

COMMIT;

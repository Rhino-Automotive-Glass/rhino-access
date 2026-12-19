BEGIN;

-- Keep access revoked across the separate Supabase Auth call, including a
-- timeout or process crash. Retrying the same DELETE safely resumes the work.
CREATE TABLE private.pending_user_removals (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON private.pending_user_removals FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.pending_access_removals(p_user_ids uuid[])
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT ARRAY(SELECT user_id FROM private.pending_user_removals WHERE user_id = ANY(p_user_ids));
$$;
REVOKE ALL ON FUNCTION public.pending_access_removals(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pending_access_removals(uuid[]) TO service_role;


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
REVOKE ALL ON FUNCTION public.access_target_levels(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.access_target_levels(uuid) TO authenticated;

-- The policy on the underlying table used to allow any level 80 admin
-- to edit overrides, even when manage_permissions was denied.
-- Removing a role must use the same transaction that removes its overrides.
REVOKE DELETE, TRUNCATE ON public.user_roles FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.user_permissions FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS "Admins can insert user_permissions" ON public.user_permissions;
DROP POLICY IF EXISTS "Admins can update user_permissions" ON public.user_permissions;
DROP POLICY IF EXISTS "Admins can delete user_permissions" ON public.user_permissions;
DROP POLICY IF EXISTS "Admins can view all user_permissions" ON public.user_permissions;

-- Preserve the validated, atomic implementation from migration 013, without
-- leaving an exposed three-argument overload that skips the revision check.
ALTER FUNCTION public.replace_user_permission_overrides(uuid,uuid[],uuid[]) SET SCHEMA private;
REVOKE ALL ON FUNCTION private.replace_user_permission_overrides(uuid,uuid[],uuid[])
  FROM PUBLIC, anon, authenticated, service_role;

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
REVOKE ALL ON FUNCTION public.get_user_override_snapshot(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_override_snapshot(uuid) TO authenticated;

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
REVOKE ALL ON FUNCTION public.replace_user_permission_overrides(uuid,uuid[],uuid[],text,boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replace_user_permission_overrides(uuid,uuid[],uuid[],text,boolean)
  TO authenticated;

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
REVOKE ALL ON FUNCTION private.guard_access_assignment() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_role_assignment BEFORE INSERT OR UPDATE OF user_id, role_id, assigned_by
  ON public.user_roles FOR EACH ROW EXECUTE FUNCTION private.guard_access_assignment();
CREATE TRIGGER guard_override_assignment BEFORE INSERT OR UPDATE OF user_id, permission_id, granted
  ON public.user_permissions FOR EACH ROW EXECUTE FUNCTION private.guard_access_assignment();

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
REVOKE ALL ON FUNCTION public.prepare_user_removal(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prepare_user_removal(uuid) TO authenticated;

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
REVOKE ALL ON FUNCTION private.complete_user_removal() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER complete_access_removal AFTER UPDATE OF deleted_at ON auth.users
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION private.complete_user_removal();

CREATE FUNCTION public.access_removal_complete(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT FROM auth.users WHERE id = p_user_id AND deleted_at IS NOT NULL)
     AND NOT EXISTS (SELECT FROM private.pending_user_removals WHERE user_id = p_user_id)
     AND NOT EXISTS (SELECT FROM public.user_roles WHERE user_id = p_user_id)
     AND NOT EXISTS (SELECT FROM public.user_permissions WHERE user_id = p_user_id);
$$;
REVOKE ALL ON FUNCTION public.access_removal_complete(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.access_removal_complete(uuid) TO service_role;

-- Only trusted triggers and server operations write audit events. Preserve
-- existing evidence, but do not present legacy email/action fields as verified.
DROP POLICY IF EXISTS "System can insert audit logs" ON public.audit_logs;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.audit_logs FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.log_audit_event(text,text,uuid,jsonb,jsonb)
  FROM PUBLIC, anon, authenticated;
ALTER TABLE public.audit_logs ADD COLUMN server_recorded boolean NOT NULL DEFAULT false;
ALTER TABLE public.audit_logs ALTER COLUMN server_recorded SET DEFAULT true;

-- Early installations of Rhino Code restricted the vocabulary to product
-- actions. Keep their exact constraint and allow the two Auth events too.
DO $$
DECLARE
  existing_check text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO existing_check FROM pg_constraint
    WHERE conrelid = 'public.audit_logs'::regclass AND conname = 'audit_logs_action_check'
      AND contype = 'c';
  IF FOUND THEN
    ALTER TABLE public.audit_logs DROP CONSTRAINT audit_logs_action_check;
    EXECUTE format(
      'ALTER TABLE public.audit_logs ADD CONSTRAINT audit_logs_action_check CHECK ((%s) OR action IN (''invite'', ''password_set''))',
      existing_check);
  END IF;
END;
$$;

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
REVOKE ALL ON FUNCTION private.stamp_audit_actor() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER stamp_audit_actor BEFORE INSERT ON public.audit_logs
  FOR EACH ROW WHEN (auth.uid() IS NOT NULL) EXECUTE FUNCTION private.stamp_audit_actor();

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
REVOKE ALL ON FUNCTION public.record_access_auth_event(uuid,uuid,text,uuid,boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_access_auth_event(uuid,uuid,text,uuid,boolean) TO service_role;

-- Keep the original permission-checked search and its pagination semantics.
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
REVOKE ALL ON FUNCTION public.search_access_audit(text,int,int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_access_audit(text,int,int) TO authenticated, service_role;
COMMIT;

-- Uses synthetic accounts only. No external calls.
INSERT INTO auth.users(id, email)
  SELECT ('00000000-0000-4000-8000-00000000000' || i)::uuid, i || '@example.test'
  FROM generate_series(1, 6) i;
INSERT INTO user_roles(user_id, role_id)
  SELECT u.id, r.id FROM auth.users u JOIN roles r ON r.name =
    CASE left(u.email, 1) WHEN '1' THEN 'super_admin' WHEN '2' THEN 'admin'
      WHEN '3' THEN 'admin' WHEN '4' THEN 'editor' WHEN '5' THEN 'viewer' END;
INSERT INTO user_permissions(user_id,permission_id,granted)
  SELECT u.id,p.id,true FROM auth.users u CROSS JOIN permissions p
  WHERE u.email = '4@example.test' AND p.app = 'access' AND p.action = 'manage_permissions';

SET ROLE authenticated;
SET request.jwt.claim.role = 'authenticated';
SET request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
DO $$
DECLARE
  target uuid := '00000000-0000-4000-8000-000000000005';
  other uuid;
BEGIN
  ASSERT public.current_user_hierarchy_level() = 80;
  ASSERT EXISTS (SELECT FROM roles);
  ASSERT EXISTS (SELECT FROM permissions);
  ASSERT EXISTS (SELECT FROM connected_apps);
  ASSERT EXISTS (SELECT FROM role_permissions);
  ASSERT EXISTS (SELECT FROM user_roles WHERE user_id = target);
  ASSERT has_table_privilege('authenticated','user_roles','INSERT');
  ASSERT NOT has_table_privilege('authenticated','user_roles','DELETE,TRUNCATE');
  ASSERT public.access_target_levels(target)->>'targetLevel' = '10';
  ASSERT public.access_target_levels('00000000-0000-4000-8000-000000000006')->>'targetLevel' = '0';
  FOREACH other IN ARRAY ARRAY['00000000-0000-4000-8000-000000000001'::uuid,
    auth.uid(), '00000000-0000-4000-8000-000000000003'::uuid] LOOP
    BEGIN
      PERFORM public.prepare_user_removal(other);
      RAISE EXCEPTION 'Allowed removal of peer, superior, or self';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  ASSERT NOT has_table_privilege('authenticated','user_permissions','INSERT,UPDATE,DELETE');
  ASSERT NOT has_table_privilege('authenticated','audit_logs','INSERT,UPDATE,DELETE');
  -- New installations have no log_audit_event at all; NULL (absent) passes.
  ASSERT has_function_privilege('authenticated',
    to_regprocedure('public.log_audit_event(text,text,uuid,jsonb,jsonb)'), 'EXECUTE') IS NOT TRUE;
  ASSERT NOT has_function_privilege('authenticated',
    'public.record_access_auth_event(uuid,uuid,text,uuid,boolean)', 'EXECUTE');
  ASSERT to_regprocedure('public.replace_user_permission_overrides(uuid,uuid[],uuid[])') IS NULL;
  BEGIN
    PERFORM public.get_user_override_snapshot(target);
    RAISE EXCEPTION 'Admin without manage_permissions accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE user_roles SET assigned_by = target WHERE user_id = target;
  ASSERT (SELECT assigned_by = auth.uid() FROM user_roles WHERE user_id = target);
END;
$$;

SET request.jwt.claim.sub = '00000000-0000-4000-8000-000000000004';
DO $$
DECLARE
  target uuid := '00000000-0000-4000-8000-000000000005';
  original jsonb := public.get_user_override_snapshot(target);
  permission uuid := (original->'role_permission_ids'->>0)::uuid;
  changed jsonb;
BEGIN
  ASSERT permission IS NOT NULL;
  PERFORM public.replace_user_permission_overrides(target,'{}',ARRAY[permission],original->>'revision',false);
  changed := public.get_user_override_snapshot(target);
  ASSERT changed->'data'->0->>'granted' = 'false';
  ASSERT changed->>'revision' <> original->>'revision';
  BEGIN
    PERFORM public.replace_user_permission_overrides(target,'{}','{}',original->>'revision',true);
    RAISE EXCEPTION 'Stale save accepted';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;
  BEGIN
    PERFORM public.replace_user_permission_overrides(target,'{}','{}',changed->>'revision',false);
    RAISE EXCEPTION 'Accidental clear accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.get_user_override_snapshot('00000000-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'Delegated manager allowed to edit higher role';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM public.replace_user_permission_overrides(target,'{}','{}',changed->>'revision',true);
  ASSERT public.get_user_override_snapshot(target)->'data' = '[]'::jsonb;
  PERFORM public.replace_user_permission_overrides(target,'{}',ARRAY[permission],original->>'revision',false);
END;
$$;

RESET ROLE;
CREATE FUNCTION fail_test_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Simulated role deletion failure' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER test_failure BEFORE DELETE ON user_roles FOR EACH ROW EXECUTE FUNCTION fail_test_delete();
SET ROLE authenticated;
SET request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
DO $$
BEGIN
  PERFORM public.prepare_user_removal('00000000-0000-4000-8000-000000000005');
  RAISE EXCEPTION 'Simulated failure should abort';
EXCEPTION WHEN check_violation THEN NULL;
END;
$$;
RESET ROLE;
DROP TRIGGER test_failure ON user_roles;
DO $$
BEGIN
  ASSERT NOT EXISTS (SELECT FROM private.pending_user_removals);
  ASSERT EXISTS (SELECT FROM user_permissions WHERE NOT granted);
END;
$$;

SET ROLE authenticated;
DO $$
DECLARE target uuid := '00000000-0000-4000-8000-000000000005';
BEGIN
  ASSERT public.prepare_user_removal(target);
  ASSERT public.access_target_levels(target)->>'pendingRemoval' = 'true';
  ASSERT public.prepare_user_removal(target);
  ASSERT public.prepare_user_removal('00000000-0000-4000-8000-000000000006');
  BEGIN
    INSERT INTO user_roles(user_id,role_id) SELECT target,id FROM roles WHERE name = 'viewer';
    RAISE EXCEPTION 'Reassignment allowed during deactivation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;
RESET ROLE;
RESET request.jwt.claim.sub;
SET request.jwt.claim.role = 'service_role';
DO $$
BEGIN
  ASSERT NOT EXISTS (SELECT FROM user_permissions WHERE NOT granted);
  ASSERT NOT EXISTS (SELECT FROM user_roles WHERE user_id = '00000000-0000-4000-8000-000000000005');
  ASSERT cardinality(public.pending_access_removals(ARRAY['00000000-0000-4000-8000-000000000005'::uuid])) = 1;
  ASSERT NOT public.access_removal_complete('00000000-0000-4000-8000-000000000005');
END;
$$;
UPDATE auth.users SET deleted_at = now() WHERE email IN ('5@example.test', '6@example.test');
SET ROLE service_role;
DO $$
BEGIN
  ASSERT public.access_removal_complete('00000000-0000-4000-8000-000000000005');
  ASSERT public.access_removal_complete('00000000-0000-4000-8000-000000000006');
  PERFORM public.record_access_auth_event('00000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000004','password_set',NULL,true);
  PERFORM public.record_access_auth_event('00000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000004','invite',gen_random_uuid(),NULL);
END;
$$;
SET ROLE authenticated;
SET request.jwt.claim.role = 'authenticated';
SET request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
DO $$
BEGIN
  ASSERT (SELECT count(*) = 2 FROM public.search_access_audit(NULL,100,0)
    WHERE action = 'delete' AND resource_type = 'user' AND user_id = auth.uid()::text AND server_recorded);
  ASSERT (SELECT count(*) = 2 FROM public.search_access_audit(NULL,100,0)
    WHERE action IN ('password_set','invite') AND user_email = '2@example.test' AND server_recorded);
END;
$$;
RESET ROLE;
RESET request.jwt.claim.sub;
INSERT INTO user_permissions(user_id,permission_id,granted)
  SELECT u.id,p.id,false FROM auth.users u CROSS JOIN permissions p
  WHERE u.email = '1@example.test' AND p.app = 'access' AND p.action = 'manage_permissions';
SET ROLE authenticated;
SET request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
DO $$
BEGIN
  PERFORM public.get_user_override_snapshot('00000000-0000-4000-8000-000000000004');
  RAISE EXCEPTION 'An explicit deny must win even for a super admin';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END;
$$;
\echo 'Migration replay, authorization, revision, rollback, retry and audit tests passed.'

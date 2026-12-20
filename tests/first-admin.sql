-- First-administrator bootstrap on an empty Access installation. Synthetic
-- accounts only; everything is rolled back. Runs as the database owner.

BEGIN;
INSERT INTO auth.users (id, email, deleted_at) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', 'owner@example.test', NULL),
  ('aaaaaaaa-0000-4000-8000-000000000002', 'someone@example.test', NULL),
  ('aaaaaaaa-0000-4000-8000-000000000003', 'gone@example.test', now());

-- Wrong pairings, deleted users and missing arguments are refused.
DO $$
DECLARE
  attempt record;
BEGIN
  FOR attempt IN SELECT * FROM (VALUES
    ('someone@example.test', 'aaaaaaaa-0000-4000-8000-000000000001'::uuid),
    ('owner@example.test',   'aaaaaaaa-0000-4000-8000-000000000002'::uuid),
    ('gone@example.test',    'aaaaaaaa-0000-4000-8000-000000000003'::uuid),
    ('nobody@example.test',  'aaaaaaaa-0000-4000-8000-000000000009'::uuid)) v(email, id)
  LOOP
    BEGIN
      PERFORM private.access_bootstrap_first_administrator(attempt.email, attempt.id);
      RAISE EXCEPTION 'Mismatched bootstrap accepted for %', attempt.email;
    EXCEPTION WHEN no_data_found THEN NULL;
    END;
  END LOOP;
  BEGIN
    PERFORM private.access_bootstrap_first_administrator(NULL, 'aaaaaaaa-0000-4000-8000-000000000001');
    RAISE EXCEPTION 'Missing e-mail accepted';
  EXCEPTION WHEN null_value_not_allowed THEN NULL;
  END;
  ASSERT NOT EXISTS (SELECT FROM public.user_roles), 'A refused bootstrap left an assignment';
END;
$$;

-- No API role can reach the bootstrap, and nobody can promote themselves.
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.role = 'authenticated';
SET LOCAL request.jwt.claim.sub = 'aaaaaaaa-0000-4000-8000-000000000002';
DO $$
BEGIN
  BEGIN
    PERFORM private.access_bootstrap_first_administrator('someone@example.test',
      'aaaaaaaa-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'Signed-in user reached the bootstrap';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.user_roles (user_id, role_id)
      SELECT auth.uid(), id FROM public.roles WHERE name = 'super_admin';
    RAISE EXCEPTION 'Self-promotion accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.user_roles (user_id, role_id)
      SELECT auth.uid(), id FROM public.roles WHERE name = 'viewer';
    RAISE EXCEPTION 'Self-assignment of a role accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;
RESET ROLE;
-- The function's own check: even the database owner is refused while a
-- signed-in user's claims are present (defence in depth behind the schema).
DO $$
BEGIN
  PERFORM private.access_bootstrap_first_administrator('someone@example.test',
    'aaaaaaaa-0000-4000-8000-000000000002');
  RAISE EXCEPTION 'Bootstrap accepted inside a signed-in request';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END;
$$;
SET LOCAL request.jwt.claim.sub = '';
SET LOCAL request.jwt.claim.role = '';
SET LOCAL ROLE service_role;
DO $$
BEGIN
  PERFORM private.access_bootstrap_first_administrator('owner@example.test',
    'aaaaaaaa-0000-4000-8000-000000000001');
  RAISE EXCEPTION 'Service role reached the bootstrap';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END;
$$;
RESET ROLE;

-- The intended person becomes the only administrator, case and spacing of
-- the e-mail address notwithstanding, with an attributable audit trail.
DO $$
DECLARE
  result jsonb := private.access_bootstrap_first_administrator(' Owner@Example.test ',
    'aaaaaaaa-0000-4000-8000-000000000001');
BEGIN
  ASSERT result->>'role' = 'super_admin' AND result->>'email' = 'owner@example.test', result::text;
  ASSERT (SELECT count(*) FROM public.user_roles) = 1;
  ASSERT EXISTS (SELECT FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = 'aaaaaaaa-0000-4000-8000-000000000001' AND r.name = 'super_admin'
      AND ur.assigned_by IS NULL);
  ASSERT EXISTS (SELECT FROM public.audit_logs WHERE resource_type = 'first_administrator'
    AND resource_id = 'aaaaaaaa-0000-4000-8000-000000000001' AND user_id IS NULL
    AND user_email = 'system:first-administrator' AND server_recorded);
  ASSERT EXISTS (SELECT FROM public.audit_logs WHERE resource_type = 'user_role' AND action = 'create'
    AND resource_id = 'aaaaaaaa-0000-4000-8000-000000000001');

  -- Once an administrator exists the bootstrap is closed, for anyone.
  BEGIN
    PERFORM private.access_bootstrap_first_administrator('someone@example.test',
      'aaaaaaaa-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'Second bootstrap accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM private.access_bootstrap_first_administrator('owner@example.test',
      'aaaaaaaa-0000-4000-8000-000000000001');
    RAISE EXCEPTION 'Repeated bootstrap accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  ASSERT (SELECT count(*) FROM public.user_roles) = 1;
END;
$$;

-- The new administrator works through the normal paths from here on.
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.role = 'authenticated';
SET LOCAL request.jwt.claim.sub = 'aaaaaaaa-0000-4000-8000-000000000001';
DO $$
BEGIN
  ASSERT public.current_user_hierarchy_level() = 100;
  ASSERT public.user_has_permission('access', 'manage_users', NULL);
  ASSERT public.user_has_permission('access', 'manage_permissions', NULL);
  INSERT INTO public.user_roles (user_id, role_id)
    SELECT 'aaaaaaaa-0000-4000-8000-000000000002', id FROM public.roles WHERE name = 'admin';
  ASSERT (SELECT assigned_by FROM public.user_roles
    WHERE user_id = 'aaaaaaaa-0000-4000-8000-000000000002') = auth.uid();
END;
$$;
ROLLBACK;
\echo 'First administrator: mismatch, API, self-promotion and repeat refusals; single audited assignment passed.'

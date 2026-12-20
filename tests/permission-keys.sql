DO $$
DECLARE
  original uuid := 'eeeeeeee-0000-4000-8000-000000000001';
BEGIN
  ASSERT (SELECT count(*) = 2 FROM permissions WHERE app = 'fixture');
  ASSERT (SELECT count(*) = 2 FROM role_permissions WHERE permission_id = original);
  ASSERT EXISTS (SELECT FROM user_permissions WHERE permission_id = original
    AND user_id = '00000000-0000-4000-8000-000000000004' AND NOT granted
    AND granted_by = '00000000-0000-4000-8000-000000000001');
  ASSERT EXISTS (SELECT FROM user_permissions WHERE permission_id = original
    AND user_id = '00000000-0000-4000-8000-000000000003' AND granted);
  BEGIN
    INSERT INTO permissions(app, action, resource, display_name) VALUES ('fixture','read',NULL,'Duplicate');
    RAISE EXCEPTION 'Duplicate null resource allowed';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END;
$$;
SET ROLE authenticated;
SET request.jwt.claim.role = 'authenticated';
SET request.jwt.claim.sub = '00000000-0000-4000-8000-000000000004';
DO $$
BEGIN
  ASSERT NOT has_table_privilege('anon','user_roles','SELECT,INSERT,UPDATE,DELETE');
  ASSERT NOT has_table_privilege('authenticated','permissions','INSERT,UPDATE,DELETE');
  ASSERT NOT public.user_has_permission('fixture','read',NULL);
  ASSERT NOT EXISTS (SELECT FROM public.get_my_permissions()
    WHERE app = 'fixture' AND action = 'read' AND resource IS NULL);
  ASSERT public.user_has_permission('fixture','read','file');
  ASSERT EXISTS (SELECT FROM public.get_my_permissions()
    WHERE app = 'fixture' AND action = 'read' AND resource = 'file');
END;
$$;
\echo 'Duplicate cleanup, role grants, deny precedence and scoped permissions passed.'

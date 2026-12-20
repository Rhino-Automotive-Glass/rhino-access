-- In the disposable DB only, model a pre-upgrade database with a conflict.
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;
DROP INDEX public.permissions_unscoped_key;

INSERT INTO public.permissions(id, app, action, resource, display_name, created_at) VALUES
  ('eeeeeeee-0000-4000-8000-000000000001','fixture','read',NULL,'Original','2021-01-01'),
  ('eeeeeeee-0000-4000-8000-000000000002','fixture','read',NULL,'Copy','2022-01-01'),
  ('eeeeeeee-0000-4000-8000-000000000003','fixture','read','file','Scoped','2023-01-01');

INSERT INTO public.role_permissions(role_id, permission_id)
SELECT r.id,p.id FROM public.roles r CROSS JOIN public.permissions p
WHERE p.app = 'fixture' AND (r.name = 'editor' OR (r.name = 'viewer' AND p.display_name = 'Copy'));

INSERT INTO public.user_permissions(user_id, permission_id, granted, granted_by)
SELECT u.id,p.id,p.display_name = 'Original' OR u.email = '3@example.test',
  '00000000-0000-4000-8000-000000000001'
FROM auth.users u CROSS JOIN public.permissions p
WHERE p.app = 'fixture' AND p.resource IS NULL
  AND (u.email = '4@example.test' OR (u.email = '3@example.test' AND p.display_name = 'Copy'));

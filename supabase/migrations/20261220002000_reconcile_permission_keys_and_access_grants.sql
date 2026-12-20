BEGIN;

-- Prevent concurrent assignments from being lost between reconciliation and
-- index creation. Keep the oldest definition, including its ID and metadata.
LOCK TABLE public.permissions, public.role_permissions, public.user_permissions
  IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE permission_merge ON COMMIT DROP AS
SELECT id, keep_id
FROM (
  SELECT id,
    first_value(id) OVER (PARTITION BY app, action ORDER BY created_at, id) AS keep_id,
    count(*) OVER (PARTITION BY app, action) AS copies
  FROM public.permissions
  WHERE resource IS NULL
) keys
WHERE copies > 1;

-- Sibling projects share this database. Never silently cascade into a table
-- whose references are not being remapped here.
DO $$
BEGIN
  IF EXISTS (SELECT FROM permission_merge) AND EXISTS (
    SELECT FROM pg_constraint WHERE contype = 'f'
      AND confrelid = 'public.permissions'::regclass
      AND conrelid NOT IN ('public.role_permissions'::regclass, 'public.user_permissions'::regclass)
  ) THEN
    RAISE EXCEPTION 'Review additional foreign keys to permissions before merging duplicates';
  END IF;
END;
$$;

-- Preserve role membership even when only a discarded ID carried the grant.
WITH ranked AS (
  SELECT rp.id, row_number() OVER (
    PARTITION BY rp.role_id, m.keep_id
    ORDER BY (rp.permission_id = m.keep_id) DESC, rp.created_at, rp.id
  ) AS position
  FROM public.role_permissions rp JOIN permission_merge m ON m.id = rp.permission_id
)
DELETE FROM public.role_permissions rp USING ranked r
WHERE rp.id = r.id AND r.position > 1;

UPDATE public.role_permissions rp SET permission_id = m.keep_id
FROM permission_merge m WHERE rp.permission_id = m.id AND m.id <> m.keep_id;

-- False sorts first. Keep the winning override's original actor and timestamp.
WITH ranked AS (
  SELECT up.id, row_number() OVER (
    PARTITION BY up.user_id, m.keep_id
    ORDER BY up.granted, (up.permission_id = m.keep_id) DESC, up.created_at, up.id
  ) AS position
  FROM public.user_permissions up JOIN permission_merge m ON m.id = up.permission_id
)
DELETE FROM public.user_permissions up USING ranked r
WHERE up.id = r.id AND r.position > 1;

UPDATE public.user_permissions up SET permission_id = m.keep_id
FROM permission_merge m WHERE up.permission_id = m.id AND m.id <> m.keep_id;

DELETE FROM public.permissions p USING permission_merge m
WHERE p.id = m.id AND m.id <> m.keep_id;

-- The existing three-column constraint still covers every non-null resource.
CREATE UNIQUE INDEX permissions_unscoped_key ON public.permissions (app, action)
  WHERE resource IS NULL;

-- Access must work without default table grants. Existing RLS policies and
-- assignment guards still apply. Overrides and audit events use RPCs only.
GRANT SELECT ON public.roles, public.permissions, public.role_permissions,
  public.user_roles, public.connected_apps TO authenticated;
GRANT INSERT, UPDATE ON public.user_roles TO authenticated;
GRANT EXECUTE ON FUNCTION public.user_has_permission(text, text, text) TO authenticated, service_role;

COMMIT;

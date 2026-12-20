-- Deterministic, text-only snapshot of everything Access owns in a database:
-- schemas `public` and `private` (objects, columns, constraints, indexes,
-- policies, triggers, function definitions and privileges), triggers on
-- auth.users, and the registry data (roles, permissions, role grants and
-- connected apps), without generated ids or timestamps.
--
-- Run with: psql -X -At -v ON_ERROR_STOP=1 -f tests/schema-snapshot.sql
-- One line per fact, sorted, '|'-separated. Two databases with the same
-- snapshot have the same Access schema and registry. Read-only.

WITH
nsp AS (
  SELECT oid, nspname FROM pg_catalog.pg_namespace WHERE nspname IN ('public', 'private')
),
rels AS (
  SELECT c.oid, n.nspname, c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity, c.relacl, c.relowner
  FROM pg_catalog.pg_class c JOIN nsp n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'v', 'm', 'p', 'S', 'f')
),
procs AS (
  SELECT p.oid, n.nspname, p.proname, p.proacl, p.proowner,
         n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')' AS ident
  FROM pg_catalog.pg_proc p JOIN nsp n ON n.oid = p.pronamespace
),
lines(line) AS (
  -- Schemas and their privileges.
  SELECT 'schema|' || n.nspname || '|' || COALESCE((
    SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END
                      || ':' || a.privilege_type, ',' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END
                      || ':' || a.privilege_type COLLATE "C")
    FROM aclexplode(s.nspacl) a WHERE a.grantee <> s.nspowner), '')
  FROM pg_catalog.pg_namespace s JOIN nsp n ON n.oid = s.oid

  UNION ALL
  -- Relations: kind, RLS flags, privileges.
  SELECT 'relation|' || r.nspname || '.' || r.relname || '|kind=' || r.relkind::text
    || '|rls=' || r.relrowsecurity || '|force=' || r.relforcerowsecurity || '|acl=' || COALESCE((
      SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END
                        || ':' || a.privilege_type, ',' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END
                        || ':' || a.privilege_type COLLATE "C")
      FROM aclexplode(r.relacl) a WHERE a.grantee <> r.relowner), '')
  FROM rels r

  UNION ALL
  -- Columns.
  SELECT 'column|' || r.nspname || '.' || r.relname || '.' || a.attname
    || '|' || pg_catalog.format_type(a.atttypid, a.atttypmod)
    || '|notnull=' || a.attnotnull
    || '|default=' || COALESCE(pg_catalog.pg_get_expr(d.adbin, d.adrelid), '')
  FROM rels r
  JOIN pg_catalog.pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
  LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE r.relkind IN ('r', 'p', 'v', 'm', 'f')

  UNION ALL
  -- Constraints.
  SELECT 'constraint|' || r.nspname || '.' || r.relname || '|' || co.conname
    || '|' || pg_catalog.pg_get_constraintdef(co.oid, true)
  FROM rels r JOIN pg_catalog.pg_constraint co ON co.conrelid = r.oid

  UNION ALL
  -- Indexes.
  SELECT 'index|' || r.nspname || '.' || r.relname || '|' || ic.relname
    || '|' || pg_catalog.pg_get_indexdef(i.indexrelid)
  FROM rels r
  JOIN pg_catalog.pg_index i ON i.indrelid = r.oid
  JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid

  UNION ALL
  -- Row level security policies.
  SELECT 'policy|' || p.schemaname || '.' || p.tablename || '|' || p.policyname
    || '|' || p.permissive || '|' || p.cmd || '|' || array_to_string(p.roles, ',')
    || '|using=' || COALESCE(p.qual, '') || '|check=' || COALESCE(p.with_check, '')
  FROM pg_catalog.pg_policies p WHERE p.schemaname IN ('public', 'private')

  UNION ALL
  -- Triggers on Access tables and on auth.users.
  SELECT 'trigger|' || n.nspname || '.' || c.relname || '|' || t.tgname
    || '|' || pg_catalog.pg_get_triggerdef(t.oid, true)
  FROM pg_catalog.pg_trigger t
  JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE NOT t.tgisinternal
    AND (n.nspname IN ('public', 'private') OR (n.nspname = 'auth' AND c.relname = 'users'))

  UNION ALL
  -- Functions: signature, attributes, normalized body (comments and
  -- whitespace removed), privileges. Privileges on trigger functions are
  -- reported separately: they are never checked when a trigger fires.
  SELECT 'function|' || pr.ident
    || '|returns=' || pg_catalog.pg_get_function_result(p.oid)
    || '|args=' || pg_catalog.pg_get_function_arguments(p.oid)
    || '|lang=' || l.lanname
    || '|secdef=' || p.prosecdef
    || '|volatile=' || p.provolatile::text
    || '|config=' || COALESCE(array_to_string(p.proconfig, ','), '')
    || '|body=' || md5(btrim(regexp_replace(regexp_replace(p.prosrc, '--[^\n]*', '', 'g'), '\s+', ' ', 'g')))
  FROM procs pr
  JOIN pg_catalog.pg_proc p ON p.oid = pr.oid
  JOIN pg_catalog.pg_language l ON l.oid = p.prolang

  UNION ALL
  SELECT CASE WHEN p.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype
              THEN 'trigger-function-acl|' ELSE 'function-acl|' END
    || pr.ident || '|' || COALESCE((
      SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END
                        || ':' || a.privilege_type, ',' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END
                        || ':' || a.privilege_type COLLATE "C")
      FROM aclexplode(COALESCE(pr.proacl, acldefault('f', pr.proowner))) a
      WHERE a.grantee <> pr.proowner), '')
  FROM procs pr
  JOIN pg_catalog.pg_proc p ON p.oid = pr.oid

  UNION ALL
  -- Registry data.
  SELECT 'data-role|' || name || '|' || hierarchy_level || '|' || is_system
    || '|' || display_name || '|' || COALESCE(description, '')
  FROM public.roles

  UNION ALL
  SELECT 'data-permission|' || app || '.' || action || COALESCE('.' || resource, '')
    || '|' || display_name || '|' || COALESCE(description, '')
  FROM public.permissions

  UNION ALL
  SELECT 'data-grant|' || p.app || '.' || p.action || COALESCE('.' || p.resource, '') || '|' || r.name
  FROM public.role_permissions rp
  JOIN public.roles r ON r.id = rp.role_id
  JOIN public.permissions p ON p.id = rp.permission_id

  UNION ALL
  SELECT 'data-app|' || key || '|' || display_name || '|' || COALESCE(description, '')
    || '|url=' || COALESCE(url, '') || '|' || color || '|' || sort_order || '|active=' || is_active
  FROM public.connected_apps
)
-- Policy expressions span lines; one fact per output line.
SELECT fact FROM (SELECT regexp_replace(line, '\s*\n\s*', ' ', 'g') AS fact FROM lines) facts
ORDER BY fact COLLATE "C";

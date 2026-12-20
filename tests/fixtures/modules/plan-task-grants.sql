-- Stand-in for the role-grant part of rhino-plan's
-- supabase-migration-task-permissions.sql (applied to the shared Rhino project
-- by hand, 2026-12): editors keep viewing Plan tasks but no longer create or
-- edit them. Plan owns this change, like Stock owns its registrations, so the
-- Rhino profile (Access's own history) does not include it. Used only by the
-- compatibility tests, to reproduce production's registry.

BEGIN;

DELETE FROM public.role_permissions rp
USING public.roles r, public.permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND r.name = 'editor'
  AND p.app = 'plan' AND p.resource = 'tasks' AND p.action IN ('create', 'edit');

COMMIT;

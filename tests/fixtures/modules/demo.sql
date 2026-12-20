-- Synthetic module used only by tests: proves an application can register
-- itself without changing Access core migrations. Never load it into a real
-- installation.

BEGIN;

SELECT private.access_register_app('demo_module', 'Demo Module', 'Synthetic test application', 'bg-teal-500', 500);
SELECT private.access_register_permission('demo_module', 'view', 'widgets', 'View Widgets',
  'Synthetic read permission', ARRAY['super_admin', 'admin', 'editor', 'quality_assurance', 'approver', 'viewer']);
SELECT private.access_register_permission('demo_module', 'edit', 'widgets', 'Edit Widgets',
  'Synthetic write permission', ARRAY['super_admin', 'admin', 'editor']);
SELECT private.access_register_permission('demo_module', 'export', NULL, 'Export',
  'Synthetic unscoped permission', ARRAY['super_admin']);

COMMIT;

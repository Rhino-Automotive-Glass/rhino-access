-- Stock's Access registration, as Phase 1B should ship it (Access side only:
-- no inventory tables, functions or policies). Test fixture for the Stock
-- authorization contract; see docs/platform/phase-1b-handoff.md.
--
-- Modelled on rhino-stock's real history so the result matches the Rhino
-- production registry exactly (tests/fixtures/rhino-registry.expected.tsv).
-- Each step is safe on an installation that already has it:
-- registration is create-only, and step 2's grant change is additive.

BEGIN;

-- Step 1. The original four permissions (registered for Rhino by Access 001).
SELECT private.access_register_app('stock', 'Stock', 'Inventory and stock management', 'bg-amber-500', 70);
SELECT private.access_register_permission('stock', action, 'inventory', name, description, roles)
FROM (VALUES
  ('view',             'View Inventory',         'View inventory levels',
     ARRAY['super_admin', 'admin', 'editor', 'quality_assurance', 'approver', 'viewer']),
  ('create',           'Create Inventory Items', 'Add new inventory items',
     ARRAY['super_admin', 'admin', 'editor']),
  ('adjust_inventory', 'Adjust Inventory',       'Modify stock quantities',
     ARRAY['super_admin', 'admin']),
  ('delete',           'Delete Inventory Items', 'Remove inventory items',
     ARRAY['super_admin', 'admin'])
) AS p(action, name, description, roles);

-- Step 2 (rhino-stock 20261212000001). Confirmation, and a deliberate change
-- of the default policy of an existing permission.
SELECT private.access_register_permission('stock', 'approve', 'inventory', 'Confirm Inventory',
  'Confirm counted inventory records', ARRAY['super_admin', 'admin', 'quality_assurance']);
SELECT private.access_grant_role_permissions('stock', 'adjust_inventory', 'inventory',
  ARRAY['editor', 'quality_assurance']);

-- Step 3 (rhino-stock 20261212000003). QR labels and scanning.
SELECT private.access_register_permission('stock', 'print', 'labels', 'Print QR Labels',
  'Print, reprint and cancel QR labels for pieces', ARRAY['super_admin', 'admin', 'editor']);
SELECT private.access_register_permission('stock', 'scan', 'inventory', 'Scan Pieces',
  'Scan pieces into racks and out of stock', ARRAY['super_admin', 'admin', 'editor']);

-- Step 4 (rhino-stock 20261214000001). Racks.
SELECT private.access_register_permission('stock', 'manage', 'racks', 'Manage Racks',
  'Add, change and delete warehouse areas and racks', ARRAY['super_admin', 'admin']);

COMMIT;

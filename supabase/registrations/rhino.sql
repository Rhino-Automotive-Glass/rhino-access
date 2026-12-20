-- Rhino compatibility profile: the application registry that Access's own
-- historical migrations (001, 007, 014) give the shared Rhino project.
--
-- OPT-IN ONLY. New customer installations never load this file. It exists so
-- a disposable database can reproduce Rhino's registry (equivalence and
-- compatibility tests), and as the explicit record of Rhino's configuration.
-- The shared Rhino project already has all of it; never apply it there.
--
-- Not included: permissions that applications registered themselves later
-- (rhino-stock's approve, print, scan and manage permissions and its extra
-- grants). Those belong to each application's own registration.
--
-- Requires migration 20261221000000_access_module_registry.sql.
-- Apply with: npm run db:register -- rhino

BEGIN;

-- Applications. URLs are Rhino's production addresses (migration 014).
SELECT private.access_update_app('access', 'Rhino Access',
  'Centralized user, role, and permission management', 'bg-blue-500', 10);
SELECT private.access_register_app(k, n, d, c, s)
FROM (VALUES
  ('catalog',         'Rhino Catalog',         'Internal product catalog management',             'bg-cyan-500',    20),
  ('landing_catalog', 'Rhino Landing Catalog', 'Public catalog and customer-facing landing site', 'bg-rose-500',    30),
  ('origin',          'Rhino Origin',          'Origin sheets and source formats',                'bg-emerald-500', 40),
  ('plan',            'Rhino Plan',            'Planning and kanban workflow',                    'bg-lime-600',    50),
  ('code',            'Rhino Code',            'Product code and description management',        'bg-violet-500',  60),
  ('stock',           'Rhino Stock',           'Inventory and stock management',                  'bg-amber-500',   70)
) AS apps(k, n, d, c, s);

SELECT private.access_set_app_url(k, u), private.access_set_app_active(k, true)
FROM (VALUES
  ('access',          'https://app.rhinoautoglass.mx'),
  ('catalog',         'https://catalog.app.rhinoautoglass.mx'),
  ('landing_catalog', 'https://rhinoautoglass.mx'),
  ('origin',          'https://origin.app.rhinoautoglass.mx'),
  ('plan',            'https://plan.app.rhinoautoglass.mx'),
  ('code',            'https://code.app.rhinoautoglass.mx'),
  ('stock',           'https://stock.app.rhinoautoglass.mx')
) AS urls(k, u);

-- Permissions, with Rhino's default role policy from migration 001:
--   super_admin, admin: everything
--   editor:             view, create, edit
--   quality_assurance:  view, approve
--   approver:           view, approve
--   viewer:             view
SELECT private.access_register_permission(app, action, resource, display_name, description,
  ARRAY['super_admin', 'admin']
  || CASE WHEN action IN ('view', 'create', 'edit') THEN ARRAY['editor'] ELSE '{}'::text[] END
  || CASE WHEN action IN ('view', 'approve') THEN ARRAY['quality_assurance', 'approver'] ELSE '{}'::text[] END
  || CASE WHEN action = 'view' THEN ARRAY['viewer'] ELSE '{}'::text[] END)
FROM (VALUES
  ('catalog', 'view',   'products',       'View Catalog Products',       'View catalog product records'),
  ('catalog', 'edit',   'products',       'Edit Catalog Products',       'Modify catalog-owned product fields'),
  ('catalog', 'edit',   'product_images', 'Edit Catalog Product Images', 'Upload and remove catalog product images'),
  ('catalog', 'view',   'product_groups', 'View Product Groups',         'View curated catalog product groups'),
  ('catalog', 'create', 'product_groups', 'Create Product Groups',       'Create curated catalog product groups'),
  ('catalog', 'edit',   'product_groups', 'Edit Product Groups',         'Modify curated catalog product groups'),
  ('catalog', 'delete', 'product_groups', 'Delete Product Groups',       'Remove curated catalog product groups'),
  ('landing_catalog', 'view',   'public_catalog', 'View Landing Catalog', 'View public catalog content'),
  ('landing_catalog', 'view',   'sales_agents',   'View Sales Agents',    'View sales agent landing data'),
  ('landing_catalog', 'create', 'sales_agents',   'Create Sales Agents',  'Create sales agent landing entries'),
  ('landing_catalog', 'edit',   'sales_agents',   'Edit Sales Agents',    'Modify sales agent landing entries'),
  ('landing_catalog', 'delete', 'sales_agents',   'Delete Sales Agents',  'Remove sales agent landing entries'),
  ('landing_catalog', 'view',   'contact_leads',  'View Contact Leads',   'View landing page contact requests'),
  ('origin', 'view',    'origin_sheets', 'View Origin Sheets',    'View origin sheet data'),
  ('origin', 'create',  'origin_sheets', 'Create Origin Sheets',  'Create new origin sheets'),
  ('origin', 'edit',    'origin_sheets', 'Edit Origin Sheets',    'Modify origin sheet data'),
  ('origin', 'delete',  'origin_sheets', 'Delete Origin Sheets',  'Remove origin sheets'),
  ('origin', 'approve', 'origin_sheets', 'Approve Origin Sheets', 'Approve origin sheet submissions'),
  ('code', 'view',   'product_codes', 'View Product Codes',   'View product code data'),
  ('code', 'create', 'product_codes', 'Create Product Codes', 'Create new product codes'),
  ('code', 'edit',   'product_codes', 'Edit Product Codes',   'Modify product code data'),
  ('code', 'delete', 'product_codes', 'Delete Product Codes', 'Remove product codes'),
  ('plan', 'view',   'tasks',        'View Plan Tasks',   'View planning tasks'),
  ('plan', 'create', 'tasks',        'Create Plan Tasks', 'Create planning tasks'),
  ('plan', 'edit',   'tasks',        'Edit Plan Tasks',   'Modify planning tasks'),
  ('plan', 'delete', 'tasks',        'Delete Plan Tasks', 'Remove planning tasks'),
  ('plan', 'view',   'origin_links', 'View Origin Links', 'View origin sheet links on planning tasks'),
  ('plan', 'edit',   'origin_links', 'Edit Origin Links', 'Attach and update origin sheet links on planning tasks'),
  ('stock', 'view',             'inventory', 'View Inventory',         'View inventory levels'),
  ('stock', 'adjust_inventory', 'inventory', 'Adjust Inventory',       'Modify stock quantities'),
  ('stock', 'create',           'inventory', 'Create Inventory Items', 'Add new inventory items'),
  ('stock', 'delete',           'inventory', 'Delete Inventory Items', 'Remove inventory items')
) AS perms(app, action, resource, display_name, description);

COMMIT;

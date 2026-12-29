# Module registration

How an app makes itself known to Access: its application row, its permissions and their default role grants. Registry contract `registry-v1`, introduced by `supabase/migrations/20261221000000_access_module_registry.sql`.

## The API

All functions live in `private`, run as the caller (no `SECURITY DEFINER`) and are executable **only by the database owner**: EXECUTE is revoked from `anon`, `authenticated` and `service_role`, and those roles have no `USAGE` on `private`. A module's migration, run by the provisioner as owner, calls them. No browser, API route or service-role client can.

| Function | Returns | Behaviour |
|---|---|---|
| `access_register_app(key, display_name, description = NULL, color = 'bg-slate-500', sort_order = 999)` | `true` if created | **Create-only.** A new app starts **inactive** with **no URL**. An existing row is left exactly as it is. |
| `access_update_app(key, display_name, description, color, sort_order)` | void | Explicit metadata change; P0002 if unregistered |
| `access_set_app_url(key, url)` | void | Absolute `http(s)` URL or `NULL`. Installation configuration, never hard-coded in a module |
| `access_set_app_active(key, active)` | void | Shows or hides the app in the launcher. `access` cannot be deactivated |
| `access_register_permission(app, action, resource, display_name, description = NULL, default_roles = '{}')` | `true` if created | **Create-only.** The app must be registered (P0002). `default_roles` are granted **only when the permission is created**. An existing permission (labels, grants, overrides) is never touched. Serialised per key with an advisory lock |
| `access_grant_role_permissions(app, action, resource, roles)` | number of new grants | Additive grant for a deliberate change of a module's default policy (as Stock did for `adjust_inventory`). Never revokes |

Validation, before any change: keys match `^[a-z][a-z0-9_]{0,39}$` (`22023`), colours match `bg-<palette>-<shade>`, roles must exist (`22023`), and the `access` app key is reserved for Access's own migrations (`42501`).

## Writing a module registration

```sql
BEGIN;
SELECT private.access_register_app('stock', 'Stock', 'Inventory and stock management', 'bg-amber-500', 70);
SELECT private.access_register_permission('stock', 'view', 'inventory', 'View Inventory',
  'View inventory levels', ARRAY['super_admin', 'admin', 'editor', 'quality_assurance', 'approver', 'viewer']);
SELECT private.access_register_permission('stock', 'delete', 'inventory', 'Delete Inventory Items',
  'Remove inventory items', ARRAY['super_admin', 'admin']);
COMMIT;
```

Rules:

1. Check the Access contract first, in the same transaction (rhino-stock's `supabase/module/checks/access-contract.sql` is the reference).
2. Never write Access tables directly.
3. Use only create-only calls in a file that may run more than once. `access_grant_role_permissions` re-adds a grant an administrator removed, so put it in a **versioned** module migration that the ledger runs once.
4. Do not hard-code URLs. Pass the installation's URL in (`stock.install.app_url` in Stock's installer) and activate only when one is given.
5. Default role policy: every role that should see the app gets `view`; `viewer` and `approver` get nothing else unless the app has an explicit read-only workflow for them.

## Activation and the launcher

| State | Launcher card | Permissions work | Admin "Apps" page |
|---|---|---|---|
| Registered, inactive (default) | no | yes | listed, inactive |
| Registered, active, URL set | yes (if the user holds any permission in it) | yes | listed, active |
| Active, no URL | yes, without a link | yes | listed |
| Permissions exist, no registry row (metadata missing) | **no** | yes | listed, inactive (fallback name) |
| Registry unreadable (error) | **no** cards | yes | n/a |

Holding a permission never activates an app, and a registry error never enables one (`tests/launcher.test.ts`, `tests/integration/launcher.test.ts`). Registering again after a registry row was deleted re-creates it, inactive and without a URL, and leaves the permissions as they are.

Through the runner (hosted projects: `npm run db:hosted -- activate stock --config <file> --confirm <ref>`, which only accepts the installation's own address for the app and needs its permissions registered):

```sh
npm run db:register -- path/to/module-registration.sql
bash scripts/db/access-db.sh activate stock --url https://stock.customer.example
bash scripts/db/access-db.sh deactivate stock
```

## Compatibility profile: Rhino

`supabase/registrations/rhino.sql` is the explicit record of Rhino's application registry as Access's own history creates it (`001`, `007`, `014`): seven apps with their names, colours, order and production URLs, all active, and 32 non-Access permissions with the historical grants. It is **opt-in** and only for disposable databases. The shared Rhino project already has all of it, so never apply it there.

Production's registry today (137 grants, read-only catalog query of 2026-12-19) is reproduced exactly by:

```
baseline + rhino profile + Stock's registration + Plan's task-grant change
```

`tests/database.sh` checks this on both the clean path and the historical path, against `tests/fixtures/rhino-registry.expected.tsv`.

## Testing a module

- `tests/registration.sql` (Docker): API isolation from every API role, validation, the synthetic module `tests/fixtures/modules/demo.sql`, re-run safety (installation configuration and an administrator's grant removal survive a re-run), Stock's grants and runtime contract, deactivation and missing metadata.
- `tests/integration/launcher.test.ts` (real stack): registration, activation, deactivation and missing metadata through `/api/me/permissions`.
- `tests/fixtures/modules/demo.sql` is synthetic and never belongs in a real installation.

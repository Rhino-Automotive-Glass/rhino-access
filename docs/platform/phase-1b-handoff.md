# Phase 1B hand-off: the Stock authorization contract

Everything Stock needs from Access, taken from rhino-stock's actual code and migrations (read-only) and tested here. Phase 1A implements **no** Stock inventory objects.

## What Stock consumes

| Use | Where in rhino-stock | Access contract |
|---|---|---|
| Policies and functions | `supabase/migrations/20261212000002_*`, `…000003_*`, `20261219*` | `public.user_has_permission('stock', action, resource)` |
| Read access (any role) | policies `USING ((SELECT public.current_user_hierarchy_level()) >= 10)` | `public.current_user_hierarchy_level()`: 0 without a role, so roleless users read nothing |
| App permission list | `src/app/lib/auth/permissions.ts` | `rpc('get_my_permissions')`, keys built as `action.resource` for `app = 'stock'` |
| Role label | `src/app/lib/auth/user.ts` | `user_roles` → `roles(name)` for the user's own row (RLS: own row). No row: Stock shows "viewer" as a label only |
| Actor e-mail | `private.stock_actor` | `auth.jwt() ->> 'email'` (Supabase Auth) |
| Launcher entry | registration | `connected_apps` row `stock` |

## The permission keys

Verified against Stock's migrations, its app code and production's registry (read-only, 2026-12-19).

| Key | Default roles | Source |
|---|---|---|
| `stock.view.inventory` | super_admin, admin, editor, quality_assurance, approver, viewer | Access 001 |
| `stock.create.inventory` | super_admin, admin, editor | Access 001 |
| `stock.adjust_inventory.inventory` | super_admin, admin, editor, quality_assurance | Access 001; editor and QA added by Stock `20261212000001` |
| `stock.approve.inventory` | super_admin, admin, quality_assurance | Stock `20261212000001` |
| `stock.delete.inventory` | super_admin, admin | Access 001 |
| `stock.print.labels` | super_admin, admin, editor | Stock |
| `stock.scan.inventory` | super_admin, admin, editor | Stock |
| `stock.manage.racks` | super_admin, admin | Stock |

26 grants in total. `tests/fixtures/rhino-registry.expected.tsv` holds the exact production rows.

## Registration contract (tested)

- `tests/fixtures/modules/stock.sql`: Stock's registration through the API, replaying its real history. It yields exactly production's 26 Stock grants on a clean installation and, on the historical (production-shaped) database, changes nothing when run once or twice.
- `tests/registration.sql`: the Stock runtime contract on an Access-only installation (QA, editor with a denial, viewer with a grant, roleless user), plus the synthetic module and rejection cases. Docker, rolled into a throwaway database.
- **Cross-repository check (2026-12-19):** rhino-stock's own uncommitted Phase 1B files `supabase/module/checks/access-contract.sql` and `supabase/module/register.sql` were run unchanged, in one transaction, against a freshly provisioned disposable environment (`rhino-access-local-b`). The contract check passed and reported `access_ledger_version = 20261221000000`. The registration created the app (active, with the configured URL) and 8 permissions with exactly the 26 grants above. Nothing in rhino-stock was modified.

## What Phase 1B can rely on

1. A clean installation has Access at ledger version ≥ `20261221000000`, the six roles at level ≥ 10, and no `stock` registration.
2. The registration API behaves as in [module registration](module-registration.md): create-only, defaults only at creation, new apps inactive without a URL.
3. `product_codes` does **not** exist in a clean installation. Stock currently reads Rhino Code's `public.product_codes`. Its work in progress replaces that with a product interface (`private.stock_product`, `private.stock_product_search`), with a Rhino adapter and a standalone implementation. That interface is Stock's, not Access's.
4. `auth.jwt()`, `auth.uid()` and the API roles are present (Supabase).
5. Access's `tests/security.sql` fails on any function in `public`/`private` that it has not reviewed. A combined Access + Stock installation therefore needs Stock's own security check, not Access's, for Stock objects. Run Access's check before installing modules, or extend the reviewed list in a combined test.

## Open points for Phase 1B

- Stock's existing migrations insert directly into `permissions`/`role_permissions`. Keep them as Rhino history; the standalone module uses `register.sql` (the API).
- Decide whether `viewer` should keep `stock.view.inventory`, and whether the "level ≥ 10" read policies should become `stock.view.inventory` checks. Today they are equivalent only while every role has `view`.

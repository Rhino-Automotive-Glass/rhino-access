# Database ownership and module contracts

Every object in a customer database has exactly one owner, the module whose files create and change it. Other modules may **read** or **call** it only through the published contract. They never alter it.

## Modules

| Module | Repository | Database files | Ledger key |
|---|---|---|---|
| `access` | rhino-access | `supabase/baseline/access.sql`, then `supabase/migrations/<version>_*.sql` after the cut-off | `access` |
| `stock` (Phase 1B) | rhino-stock | its own `supabase/module/` | `stock` |
| other apps | their repositories | their own module files | their app key |

`supabase/module.json` is Access's manifest. It names the baseline and its cut-off, the migrations directory, the prerequisites (PostgreSQL ≥ 15, Supabase Auth's `auth.users`, `auth.uid()`, `auth.role()`, and the `anon`, `authenticated` and `service_role` roles), the shared provisioning ledger (`provisioningLedger`), and what it provides: tables, contract functions, the registration API and the bootstrap. No PostgreSQL extensions are required.

## What Access owns

| Kind | Objects |
|---|---|
| Schemas | `private`, shared with modules that keep their internals there (see naming). Access revokes every API role's access to it. |
| Tables | `public.roles`, `public.permissions`, `public.role_permissions`, `public.user_roles`, `public.user_permissions`, `public.connected_apps`, `public.audit_logs`, `private.pending_user_removals` |
| Ledger | `private.platform_migrations`. Defined once, in `supabase/provisioning/platform-migrations.sql` ([contract](phase-1c-handoff.md)). Created and written only by the provisioner, never by a module file. |
| Authorization contract | `public.user_has_permission`, `public.get_my_permissions`, `public.get_user_permissions`, `public.current_user_hierarchy_level`, `public.user_hierarchy_level` |
| Access app RPCs | `access_target_levels`, `get_user_override_snapshot`, `replace_user_permission_overrides(5 args)`, `prepare_user_removal`, `get_app_access_counts`, `search_audit_logs`, `search_access_audit`, and the service-role-only `pending_access_removals`, `access_removal_complete`, `record_access_auth_event` |
| Internals | `private.hierarchy_level`, `private.replace_user_permission_overrides(3 args)`, `private.guard_access_assignment`, `private.complete_user_removal`, `private.stamp_audit_actor`, trigger functions `public.update_updated_at`, `public.log_role_change`, `public.log_permission_override_change` |
| Registration API | `private.access_register_app`, `access_update_app`, `access_set_app_url`, `access_set_app_active`, `access_register_permission`, `access_grant_role_permissions` (plus helpers `access_assert_key`, `access_assert_roles`) |
| Provisioning | `private.access_bootstrap_first_administrator` |
| Triggers | `guard_role_assignment`, `guard_override_assignment`, `audit_user_role_changes`, `audit_user_permission_changes`, `stamp_audit_actor`, `set_*_updated_at`, and `complete_access_removal` on `auth.users` |

## What a module may do with Access

| Allowed | Not allowed |
|---|---|
| Call the contract functions in its policies, functions and app code | Create, alter or drop any Access table, column, index, policy, trigger or function |
| Read `public.roles` and `public.user_roles` through RLS, for display (as Stock does for the role name) | Insert, update or delete Access rows directly, including `permissions`, `role_permissions` and `connected_apps` |
| Register its application and permissions through the registration API, in its own migrations | Register or change `access.*` permissions; the `access` key is reserved |
| Add default grants for its **own** permissions with `access_grant_role_permissions` | Change other modules' permissions or any user's role or overrides |
| Keep its private functions in `private`, prefixed with its app key (`private.stock_*`) | Grant API roles access to `private` |

The production Rhino database predates this contract: rhino-stock's existing migrations insert into `permissions` and `role_permissions` directly with `ON CONFLICT DO NOTHING`, and rhino-plan's task-permission migration deletes two editor grants. Those statements remain valid history. New module code uses the API ([Phase 1B hand-off](phase-1b-handoff.md)).

## Keys and naming

| Item | Rule | Examples |
|---|---|---|
| App key | `^[a-z][a-z0-9_]{0,39}$`, unique, stable forever (it is stored in every permission) | `access`, `stock`, `landing_catalog` |
| Action | same pattern; a verb | `view`, `create`, `edit`, `delete`, `approve`, `adjust_inventory`, `print` |
| Resource | same pattern, or `NULL` for app-wide permissions; a noun | `inventory`, `labels`, `racks`, `tasks` |
| Permission key (written form) | `app.action[.resource]` | `stock.view.inventory`, `access.manage_users` |
| Uniqueness | `(app, action, resource)` for scoped permissions; `(app, action)` for unscoped ones (`permissions_unscoped_key`) | |
| Module tables | the app key as prefix or a dedicated schema; never a name Access owns | `product_stock`, `stock_pieces` |
| Module private functions | `private.<app>_*` | `private.stock_actor` |
| Audit `action` / `resource_type` | `action` is lowercase snake case (`audit_logs_action_check`) | actions `create`, `invite`; resource types `user_role`, `first_administrator` |

The validation is enforced by `private.access_assert_key`.

## Install order and dependencies

1. Supabase project with Auth (provided by Supabase).
2. The provisioning ledger (`supabase/provisioning/platform-migrations.sql`), unless the installation deliberately omits it. Then the `access` baseline (`20261220002000`) and every `access` migration after the cut-off, in version order.
3. Module files. Each first checks the Access contract it needs: required functions, signatures, and a ledger version at or above the registration API (`20261221000000`). Then it creates its own objects and registers through the API. rhino-stock's `supabase/module/checks/access-contract.sql` is the reference implementation.
4. Optional registration profiles (`supabase/registrations/<profile>.sql`), for installations that need a fixed set of apps, such as Rhino's.

A module declares the **minimum** Access version it needs. Access keeps every published contract signature and its meaning. A breaking change requires a new function name and a deprecation period, recorded in `supabase/module.json` (`schemaVersion`, `registrationApiSince`).

## Versioning and compatibility

- Access versions are the migration versions (`YYYYMMDDHHMMSS`). The baseline is recorded in the ledger under its cut-off version, so `max(version)` for module `access` is the installation's Access version.
- Ledger rows carry a sha256 of each file. The provisioner refuses a file that changed after it was applied, a file missing from the plan, and an applied file that follows a skipped one.
- Contract tests: `tests/registration.sql` (Docker) and `tests/integration/*.test.ts` (real stacks). rhino-stock's own contract check passes against a freshly provisioned installation (see `PHASE-1A-VERIFICATION.md`).

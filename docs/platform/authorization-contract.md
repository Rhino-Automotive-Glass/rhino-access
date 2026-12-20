# Authorization contract

What every app in a customer project may rely on. Everything is unchanged from Rhino production's behaviour, which was the starting point. Version: `access-authorization-v1`, available since the baseline (`20261220002000`).

## Model

- **Roles.** Six system roles, each with a hierarchy level: `super_admin` 100, `admin` 80, `editor` 60, `quality_assurance` 50, `approver` 40, `viewer` 10. A user has at most one role (`user_roles.user_id` is unique).
- **No role ≠ viewer.** A user without a `user_roles` row has level **0** and no role permissions. `viewer` is level 10 and gets whatever the modules grant `viewer` (on an Access-only installation, nothing). `/api/me/permissions` reports `role: null` for no role. Sign-up never assigns a role (no `on_auth_user_created` trigger). Apps that use "level ≥ 10" for read access (Stock) therefore refuse roleless users. Stock *displays* a roleless user as "viewer"; that is a display choice in Stock only.
- **Effective permissions** = role grants ∪ user grants − user denials. **A denial always wins**, even for `super_admin`.
- **Hierarchy.** An administrator assigns, changes, overrides and removes only users strictly below their own level, never themselves. Enforced in the database (`access_target_levels`, RLS on `user_roles`, the `guard_*_assignment` triggers), not only in the app.
- **Activation is not authorization.** `connected_apps.is_active` never changes the result of any function below.

## Functions (callable with the user's JWT)

| Function | Returns | Meaning |
|---|---|---|
| `public.user_has_permission(p_app text, p_action text, p_resource text)` | `boolean` | Does the **current** user effectively hold `app.action[.resource]`? Resource matching is exact; `NULL` matches only unscoped permissions. |
| `public.get_my_permissions()` | `TABLE(app, action, resource)` | The current user's effective permissions. Stock and Plan build `action.resource` keys from it. |
| `public.get_user_permissions(p_user_id uuid)` | `TABLE(app, action, resource)` | Same, for a user; another user only for level ≥ 80 or `service_role` |
| `public.current_user_hierarchy_level()` | `integer` | 0 without a role |
| `public.user_hierarchy_level(p_user_id uuid)` | `integer` | Masked: a caller below admin gets only their own level |

All are `SECURITY DEFINER` with a pinned `search_path`, executable by `authenticated` and `service_role` only (not `anon`, not `PUBLIC`). In RLS policies, wrap them as `(SELECT public.user_has_permission(...))` so PostgreSQL evaluates them once per statement.

Example (Stock):

```sql
CREATE POLICY "Stock: create pieces" ON public.stock_pieces FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.user_has_permission('stock', 'create', 'inventory')));
CREATE POLICY "Stock: read" ON public.product_stock FOR SELECT TO authenticated
  USING ((SELECT public.current_user_hierarchy_level()) >= 10);
```

## Tables apps may read

| Table | Who reads what (RLS) | Writes by clients |
|---|---|---|
| `roles`, `permissions`, `connected_apps` | every signed-in user, all rows | `super_admin` only |
| `role_permissions` | level ≥ 80 | `super_admin` only |
| `user_roles` | own row; level ≥ 80 all rows | INSERT/UPDATE by level ≥ 80 for targets below them (policy + guard trigger, `assigned_by` set to the caller). No DELETE privilege |
| `user_permissions` | own rows | none (override RPCs only) |
| `audit_logs` | `view_audit_logs` holders through `search_access_audit` | none |

Table privileges are exactly: `authenticated` SELECT on `roles`, `permissions`, `role_permissions`, `connected_apps`, `user_roles`, plus INSERT/UPDATE on `user_roles`. `anon` has nothing. `tests/security.sql` fails on any other grant, in a database created with broad legacy default privileges as well.

## Server-only functions (service role)

`pending_access_removals(uuid[])`, `access_removal_complete(uuid)`, `record_access_auth_event(actor, target, 'invite' | 'password_set', ...)`. The Access server calls them with the service-role key, which never reaches the browser.

## Audit

Role and override changes are written by triggers, from any client and any app. `stamp_audit_actor` overwrites `user_id`, `user_email` and `created_at` with the real caller for every signed-in write. Every new row has `server_recorded = true`. Clients cannot write `audit_logs`. Provisioning events (first administrator) are recorded with `user_id NULL` and `user_email = 'system:first-administrator'`.

## Stability

These signatures, result types, privileges and meanings are a published contract. A change that would break a consumer is made under a new name, with the old one kept until every module has moved. `checks/access-contract.sql` in rhino-stock verifies them before Stock installs; `tests/security.sql` and `tests/registration.sql` verify them here.

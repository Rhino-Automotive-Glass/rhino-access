# Dependency matrix

Audit of everything Access's database and app depend on, or create, as of 2026-12-19. It covers the historical migrations `001`–`014`, `20261219200122` and `20261220002000`, the bootstrap stand-ins, the app code, production's schema export of 2026-12-17 (`rhino-product-code-description/supabase/e2e/schema.sql`), and a read-only catalog query of production on 2026-12-19.

Classes:

1. **Core platform requirement.** Supabase or PostgreSQL itself.
2. **Access requirement.** Part of the clean baseline; every installation has it.
3. **Optional app integration.** Exists only when a module or profile registers it.
4. **Rhino-specific legacy dependency.** Needed for, or created by, the shared Rhino project only. Kept out of new installations.
5. **Candidate for future removal.** Kept for now; see the note.

## Database

| Object | Class | In new installations | Notes |
|---|---|---|---|
| `auth.users`, `auth.uid()`, `auth.role()`, `auth.jwt()` | 1 | from Supabase | The baseline checks for them before changing anything |
| Roles `anon`, `authenticated`, `service_role` | 1 | from Supabase | |
| `private` schema | 2 | yes | No API role has `USAGE` |
| `roles` + 6 system roles (100/80/60/50/40/10) | 2 | yes | Same names, levels and descriptions as production |
| `permissions` + 4 `access.*` permissions | 2 | yes | Plus `permissions_unscoped_key` (from `20261220002000`) |
| `role_permissions` + 6 grants (super_admin 4, admin 2) | 2 | yes | |
| `user_roles` (`id` PK, `user_id` UNIQUE) | 2 | yes | History stand-in had `user_id` as PK; production has the `id` shape and the baseline follows production |
| `user_permissions` | 2 | yes | Clients have SELECT on their own rows only; writes go through the override RPCs |
| `connected_apps` + the `access` row | 2 | yes, URL from installation | No other rows. New apps start inactive without a URL |
| `audit_logs` | 2 | yes | Production column types (`varchar(50)`/`varchar(255)`, `inet`), FK `ON DELETE SET NULL`, `server_recorded` |
| `audit_logs.resource_type DEFAULT 'product'` | 4 | no | Rhino Code's default; Access always names its resource type |
| `audit_logs_action_check` (fixed list incl. `toggle_verified`) | 4 | replaced by a format check `^[a-z][a-z0-9_]*$` | Rhino's list came from Rhino Code |
| `private.pending_user_removals` | 2 | yes | Two-phase removal |
| Contract functions (`user_has_permission`, `get_my_permissions`, `get_user_permissions`, `current_user_hierarchy_level`, `user_hierarchy_level`) | 2 | yes | Executable by `authenticated` and `service_role` only |
| Admin RPCs and internals (see [ownership](database-ownership.md)) | 2 | yes | Exact EXECUTE grants checked by `tests/security.sql` |
| Guard, audit and stamp triggers; `complete_access_removal` on `auth.users` | 2 | yes | |
| Registration API and first-admin bootstrap (`20261221000000`) | 2 | yes | Owner-only |
| `private.platform_migrations` | 2 | yes (provisioner) | Not in the Rhino project; Path B has no ledger |
| Rhino apps (catalog, landing_catalog, origin, plan, code, stock) + 32 permissions + their grants (`001`, `007`) | 3 / 4 | no | Opt-in Rhino profile `supabase/registrations/rhino.sql` |
| Production URLs `*.app.rhinoautoglass.mx` (`014`) | 4 | no | In the Rhino profile only |
| Stock's later permissions (approve, print, scan, manage) and grants | 3 | no | Stock's own registration ([Phase 1B](phase-1b-handoff.md)) |
| Plan's removal of editor `create`/`edit` on `plan.tasks` | 3 | no | rhino-plan `supabase-migration-task-permissions.sql`; stand-in `tests/fixtures/modules/plan-task-grants.sql` |
| `product_codes` table, its policies and `enforce_product_codes_verified_only_update` | 4 | no | Rhino Code's. Historical migrations `001`, `002`, `013` touch them; the bootstrap stand-ins supply a minimal table for replay only |
| `log_audit_event(...)` | 5 | no | Legacy client audit writer. Revoked from clients by `20261219200122`; still in production, executable by `service_role`; no SQL caller in production. Drop it in Rhino once no app references it |
| `on_auth_user_created` trigger (default viewer role) | 4 → removed | no | Production removed it (Rhino Code migration 018). Users start without a role |
| Event trigger `rhino_lock_down_new_functions` | 4 | no | Rhino Code 013. New installations get explicit `REVOKE`/`GRANT` per function instead, tested under broad default privileges |
| Duplicate indexes `idx_audit_logs_created_at`, `idx_user_roles_user_id` | 5 | no | Same columns as `audit_logs_created_at_desc_idx` and `user_roles_user_id_key` |
| Broad legacy table grants (anon/authenticated `ALL` on Access tables) | 5 | no | See [production compatibility](production-compatibility.md#unresolved-production-concerns) |
| Historical `002`, `003`, `006` abort guards; `013` validation of sibling policies | 4 | n/a | History only |

## Application code

| Dependency | Class | Effect on a non-Rhino installation | Owner / phase |
|---|---|---|---|
| `@rhino-automotive-glass/auth-ui` (screens, callback, proxy, cookie options) | 4 (shared package) | Works; Spanish copy and Rhino styling | Branding out of scope |
| `getAuthCookieOptions(host)`: zone cookie on `*.app.rhinoautoglass.mx` only | 4 | Host-only cookie elsewhere; no leak | Cookie domains out of scope |
| `INVITE_APP_URL = https://code.app.rhinoautoglass.mx` (`app/lib/auth/siteUrl.ts`) | 4 | Invites would ask for Rhino Code's callback. A customer project that does not list it in its Redirect URLs falls back to its own Site URL, so tokens stay with the customer, but the invite flow is Rhino-shaped. | Invite redirect redesign: out of scope, **must be done before the first customer deployment** |
| `next.config.ts` redirect from `rhino-access.vercel.app` | 4 | Inert: matches that host only | Rhino deployment |
| UI copy "Rhino Access", "Every Rhino app you have access to" | 4 | Cosmetic | Branding out of scope |
| `AppIcon` icons keyed by Rhino app keys | 3 | Unknown keys get the generic icon | |
| Launcher (`getLauncherApps`, `/api/me/permissions`) | 2 | **Fixed in 1A**: only registered and active apps get cards. Before, a deactivated app reappeared through the permission fallback, and a registry read error showed every app | |
| `/api/admin/apps` fallback for unregistered apps | 2 | Shown as inactive (fallback metadata is never active) | |
| `.env.local` → shared production project | 4 | Never used by the local environments or tests (`scripts/db/access-db.sh` takes no URL) | |

## Repository history vs production

The historical replay differs from production in ways the bootstrap stand-ins did not model before Phase 1A. The baseline follows production in every one of them, and the stand-ins now mirror production's shapes (`supabase/bootstrap/before_001.sql`, `before_013.sql`).

| Area | Old stand-in | Production (dump 2026-12-17, confirmed read-only 2026-12-19) |
|---|---|---|
| `user_roles` key | `user_id` PK | `id uuid` PK, `user_id` UNIQUE, `created_at` |
| `audit_logs` columns | `text` | `varchar(255)`/`varchar(50)`, plus `ip_address inet`, `user_agent text`; `created_at` nullable |
| `audit_logs.user_id` FK | `NO ACTION` | `ON DELETE SET NULL` |
| Extra indexes | none | `idx_audit_logs_action`, `_created_at`, `_resource_id`, `_user_id`, `idx_user_roles_user_id` |
| `user_has_permission` EXECUTE | `PUBLIC` | `authenticated`, `service_role` (revoked by Rhino Code 011/012) |
| Table privileges | as migrations grant | broad legacy grants to `anon`/`authenticated`/`service_role` |
| Admin RPC EXECUTE | `authenticated` | `authenticated` **and** `service_role` on `access_target_levels`, `get_user_override_snapshot`, `prepare_user_removal`, `replace_user_permission_overrides` |
| Registry | `001`/`007` grants | the same, plus Stock's registrations, minus Plan's two editor grants (137 grants) |

The full comparison is in [production compatibility](production-compatibility.md).

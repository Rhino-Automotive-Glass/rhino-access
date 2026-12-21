# Production compatibility (Path B: the existing Rhino project)

The shared Rhino Supabase project keeps working exactly as it does today. Phase 1A executed **nothing** against it except one read-only catalog query (below). Nothing was applied, repaired, pushed, reset or configured there.

## Principles

- Rhino keeps its migration history. The historical files in `supabase/migrations/` are not rewritten, and the remote `schema_migrations` table stays as it is: no `db push`, no `migration repair`.
- The clean baseline, the bootstrap stand-ins, the Rhino profile and the test fixtures are **never** applied to Rhino.
- Changes after the baseline cut-off (`20261220002000`) are ordinary numbered migrations. Rhino receives them **by hand**, one at a time, in the SQL editor, as before. New installations receive the same files from the provisioner. Each change is written once.
- Before any application, compare the live definitions read-only, and keep a rollback note.

## What Phase 1A changed for Rhino

| Change | Applies to Rhino? | Effect |
|---|---|---|
| `20261221000000_access_module_registry.sql` | **Not applied yet.** Apply by hand when Stock (Phase 1B) needs it | Adds owner-only functions in `private`. No table, policy, grant or data change. All `CREATE OR REPLACE`, so a re-run is harmless. No name clashes: production has no `private.access_*` function (checked 2026-12-19) |
| Launcher fix (`/api/me/permissions`, `getLauncherApps`) | With the next Access deployment | All seven production apps are registered and active, so production users see no difference. Only a deactivated or unregistered app now stays hidden |
| Tests, docs, runner, baseline, profile | No | Repository only |

### Applying `20261221000000` to Rhino later (not done)

1. Read-only check: `supabase db query --remote --read-only "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'private' AND p.proname LIKE 'access\_%'"` returns `0`.
2. Paste the whole file into the SQL editor and run it once (one transaction).
3. Verify: the nine functions exist, and `has_function_privilege('authenticated', 'private.access_register_app(text,text,text,text,integer)', 'EXECUTE')` is false.
4. Rollback, if ever needed: `DROP FUNCTION` the nine `private.access_*` functions. No data depends on them.

Do **not** run `access_bootstrap_first_administrator` on Rhino. It would refuse anyway, because administrators exist.

## Read-only comparison with live production (2026-12-19)

`tests/schema-snapshot.sql` ran once against production with `supabase db query --remote --read-only` (a read-only transaction). It reads only the catalog and the registry's reference tables (`roles`, `permissions`, `role_permissions`, `connected_apps`). It reads no user, assignment, override or audit row and no Auth data. The result was compared with a clean baseline plus the Rhino profile plus Stock's and Plan's registry changes, restricted to Access-owned objects: 189 production facts against 203 baseline facts.

**Identical:** every Access table's columns, types, defaults and constraints except the two below; all indexes except two duplicates; all 23 RLS policies; all triggers; every Access function body, `SECURITY DEFINER` flag, volatility and `search_path`; the private schema's privileges; and the registry data: 6 roles, 40 permissions, 7 apps with URLs and order, 137 grants.

**Differences, all reviewed:**

| Difference | Production | Baseline | Assessment |
|---|---|---|---|
| `audit_logs.resource_type` default | `'product'` | none | Rhino Code's legacy; harmless |
| `audit_logs_action_check` | fixed list | format check | Rhino list is a subset of the format |
| `log_audit_event` | exists, `service_role` EXECUTE | absent | Candidate for removal in Rhino |
| Indexes `idx_audit_logs_created_at`, `idx_user_roles_user_id` | exist | absent | Duplicates |
| Trigger functions' EXECUTE | granted to API roles | none | Never checked when a trigger fires |
| `service_role` EXECUTE on `access_target_levels`, `get_user_override_snapshot`, `prepare_user_removal`, `replace_user_permission_overrides` | yes | no | Supabase default privileges; harmless (each needs `auth.uid()`), but wider than needed |
| Table privileges on Access tables | `anon`/`authenticated`: most privileges, incl. INSERT/UPDATE/DELETE/TRUNCATE on `roles`, `permissions`, `role_permissions`, `connected_apps` | exact minimum | See concerns |
| Registry migration functions | absent | present | `20261221000000` not applied (expected) |
| Registry: editor `plan.create.tasks`, `plan.edit.tasks` | absent | present in the Rhino profile | Removed by rhino-plan's own migration. Modelled by `tests/fixtures/modules/plan-task-grants.sql`. The expected-registry fixture now reflects production as of 2026-12-19 (137 grants) |

The historical-replay comparison (`tests/database.sh`, "Schema equivalence") uses the same snapshot and the reviewed list in `tests/schema-equivalence.allow`.

## Unresolved production concerns

Phase 1A does not fix these, because production is read-only for this phase. Each needs its own reviewed migration and a check of every sibling app.

1. **Broad legacy table grants.** `anon` and `authenticated` hold INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES and MAINTAIN on Access reference tables. RLS blocks row access through PostgREST, which also exposes no TRUNCATE, so this is not exploitable through the API today. But TRUNCATE ignores RLS, and the grants depend on RLS staying correct. A follow-up migration should revoke everything except the baseline's grants, after checking that no app, including the public landing catalog, reads these tables as `anon`.
2. **`service_role` EXECUTE on the four admin RPCs.** Revoke for least privilege; no code path uses it.
3. **`log_audit_event`** still exists. Drop it once every sibling app is confirmed not to call it.
4. **Invite landing and branding are configuration.** Rhino's Vercel project (`rhino-access`) must set `INVITE_APP_URL=https://code.app.rhinoautoglass.mx` and `NEXT_PUBLIC_BRAND_PROFILE=rhino` for Production and Preview **before** the build that reads them is deployed. Without them Rhino works, but shows the neutral "Access" brand and invitations land in Rhino Access instead of Rhino Code (its callback is on the allowlist).
5. **Registry drift is invisible to Access's history.** Sibling apps change the shared registry with their own SQL (Stock inserts, Plan deletes). The expected-registry fixture must be refreshed from a read-only query whenever that happens. New modules should use the registration API.
6. **No ledger in Rhino.** Path B has no `private.platform_migrations`; which post-cut-off migrations are applied is tracked in this document and `CLAUDE.md`. Creating a ledger in Rhino would be a separate, reviewed step. Never run `supabase/provisioning/platform-migrations.sql` there: it also revokes every API role's privileges on the schema `private`.

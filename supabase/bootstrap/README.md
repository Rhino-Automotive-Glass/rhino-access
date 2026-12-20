# Rhino Access database setup

## What this folder is

`replay.sh`, `before_001.sql` and `before_013.sql` replay Access's **historical** migrations (`supabase/migrations/001`…) into an empty PostgreSQL database. Historical migrations assume the Rhino project's pre-existing objects (Rhino Code's `user_roles`, `audit_logs` and `product_codes`), so the two `before_*` files stand in for them. The stand-ins mirror the production shapes from the 2026-12-17 schema export.

Replay is a **test of history** only. `npm run test:db` runs it inside a throwaway, network-isolated container and compares the result with the clean baseline (`supabase/baseline/access.sql`). New installations never replay history: see [standalone provisioning](../../docs/platform/standalone-provisioning.md).

## Local development

- Database suite: `npm run test:db` (Docker; no network, synthetic Auth stand-in from `tests/legacy.sql`, which must never be loaded into Supabase).
- A disposable local Supabase installation: `npm run db:start`, then `npm run db:provision`. It uses the clean baseline, a provisioning ledger and its own ports (573xx for environment `a`, 574xx for `b`). It never pipes SQL to a port you type, so it cannot reach another project's database by mistake.
- First administrator: create the account through Supabase Auth, then `npm run db:first-admin -- --email … --user-id …`. See [first administrator](../../docs/platform/first-administrator.md). Do not insert a self-assigned `super_admin` row by hand.

## Existing shared database

**Never run the bootstrap script, historical replay, db push or migration repair against the shared project.** Its migration history also belongs to sibling apps.

For an installation already through `20261219200122_harden_access_mutations.sql`, review duplicate groups before applying the [permission migration](../migrations/20261220002000_reconcile_permission_keys_and_access_grants.sql).

```sql
SELECT app, action, array_agg(id ORDER BY created_at, id) AS ids_oldest_first
FROM public.permissions
WHERE resource IS NULL
GROUP BY app, action
HAVING count(*) > 1;
```

Review any IDs used outside foreign keys and confirm a backup is available. Apply only the new migration, once, as a single transaction in the SQL editor. It briefly blocks writes to the three permission tables, keeps the oldest definition per group, unions role grants and keeps the winning override with its attribution. A deny wins any conflict. Additional referencing tables cause the merge to abort for review. Existing scoped permissions retain their original constraint. Existing table privileges for sibling apps remain in place.

Repeat the query and expect no rows. Verify that `SELECT to_regclass('public.permissions_unscoped_key');` returns the new unique index. Reload any open permission editors before saving changes.

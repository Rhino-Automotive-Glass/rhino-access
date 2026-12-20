# Rhino Access database setup

## Local development

Run `npm run test:db` with Docker available. It starts disposable PostgreSQL 17 with networking disabled and uses synthetic Auth accounts. The suite replays the migrations twice, once without default table grants and once with legacy grants. It also tests a database with duplicate unscoped permissions and conflicting overrides.

For a new **disposable local Supabase** database, start with Auth installed, an empty application schema and the default Supabase roles. From the repository root, use the local database owner account. Check that the port below belongs to the disposable instance first.

```sh
set -o pipefail
bash supabase/bootstrap/replay.sh | psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 54322 -U postgres -d postgres
```

The script emits SQL in this order.

1. `before_001.sql` provides legacy role assignments, audit logs and a minimal product codes table. This baseline supports Access development only. The sibling application owns the full product schema.
2. Migrations run in filename order. Immediately before 013, `before_013.sql` supplies the sibling public-read, editor-create and audit-insert policies that 013 validates. Later migrations retire client audit writes.
3. The final grants let authenticated clients read roles, permissions, role grants, assignments and connected apps under RLS. Assignment inserts and updates still require the existing policies and trigger checks. Access uses RPCs for audit history and overrides.

Each migration commits separately. If replay fails, fix the prerequisite and start with another empty local database. The Docker suite supplies its own Auth stand-in from `tests/legacy.sql`. Never load that file into Supabase.

Create the first local test account through Auth, then assign its initial role as database owner. Replace the sample address and verify one row was inserted.

```sql
INSERT INTO public.user_roles (user_id, role_id, assigned_by)
SELECT u.id, r.id, u.id
FROM auth.users u CROSS JOIN public.roles r
WHERE u.email = 'admin@example.test' AND u.deleted_at IS NULL AND r.name = 'super_admin';
```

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

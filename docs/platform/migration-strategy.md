# Migration strategy

## One baseline, one stream of later migrations

```
supabase/migrations/001 … 014, 20261219200122, 20261220002000   history (Rhino only, never rewritten)
                          │
                          ▼ cut-off 20261220002000
supabase/baseline/access.sql                                     new installations: the same end state, clean
                          │
supabase/migrations/20261221000000_… and later                    BOTH paths
```

- **Path A (new installation):** baseline, then every migration numbered after the cut-off (`scripts/db/install-plan.sh`), each recorded in `private.platform_migrations` with its sha256. The ledger's own SQL (`supabase/provisioning/platform-migrations.sql`) is not a migration: it is not in the plan and never recorded.
- **Path B (Rhino):** history is already applied. Later migrations are applied by hand, unchanged.

A later migration is written once and must work on both: on a clean installation and on Rhino's production shape. Write it defensively (`CREATE OR REPLACE`, explicit `REVOKE`/`GRANT`, no dependency on objects only one path has), with exactly one `BEGIN;` line and one `COMMIT;` line, which the provisioner requires.

## Why a baseline instead of replaying history

History cannot build a clean database. `001` expects Rhino Code's `user_roles` and `audit_logs` to exist, and `001`/`002`/`013` create or validate `product_codes` policies. Replay therefore needs stand-ins for another app's tables (`supabase/bootstrap/before_*.sql`). The baseline is the end state of that history, minus other applications' objects and Rhino's data.

## How drift is prevented

`npm run test:db` builds, in a throwaway container with no network:

1. history (with the stand-ins, which mirror production's shapes), and
2. baseline + later migrations + the Rhino profile,

then compares deterministic catalog snapshots (`tests/schema-snapshot.sql`): relations, columns, constraints, indexes, policies, triggers (including on `auth.users`), normalised function bodies, function and table privileges, and the registry data. Every difference must match an entry in `tests/schema-equivalence.allow`, each with a reason. An unmatched difference fails, and so does an entry that no longer matches anything.

Current result: 401 facts compared, 27 differences, all covered by the 9 reviewed entries. Mutation checks confirmed that the comparison catches a changed function body, an added grant and a stale entry.

Because both builds include every post-cut-off migration, a later migration that behaves differently on the two paths shows up as a difference too.

The same snapshot, run read-only against production, found the drift listed in [production compatibility](production-compatibility.md).

## Rules

1. Never edit an applied migration or the baseline to change behaviour. The provisioner refuses a changed file (checksum). Add a migration.
2. Never fold a later migration into the baseline without moving the cut-off (below).
3. Never apply the baseline, the stand-ins, the Rhino profile or a test fixture to Rhino.
4. Keep `tests/schema-equivalence.allow` minimal. A new entry needs a reason a reviewer can verify.
5. Module migrations (Stock, …) live in their own repositories and ledgers (`module = <app key>`).
6. Never edit `supabase/provisioning/platform-migrations.sql` in place. Other repositories pin it; a change to the table is a new contract version ([Phase 1C hand-off](phase-1c-handoff.md#10-changing-the-contract)).

## Moving the cut-off later (re-baselining)

Only when the stream of post-cut-off migrations becomes long:

1. Build the current end state and regenerate `supabase/baseline/access.sql` from it, by hand, reviewed.
2. Set the new cut-off in `supabase/module.json`.
3. `npm run test:db` must pass with an equal or smaller allowlist.
4. Existing installations keep their ledgers: the old baseline row plus applied migrations up to the new cut-off already describe the same state. The provisioner must treat "ledger at or beyond the new cut-off" as up to date. Add that rule to `pending_plan` in the same change.

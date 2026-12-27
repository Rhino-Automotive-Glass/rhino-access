# Standalone provisioning (Path A: a new customer)

A new installation is built from this repository alone: no production dump, no sibling repository, no customer data, no Rhino registrations.

## Requirements

| Tool | Tested version | Used for |
|---|---|---|
| Docker | 29.7.1 | Local Supabase stacks and the database suite |
| Supabase CLI | 3.0.0 | `supabase start/stop`, `gen signing-key` |
| Node.js | 26.8.1 | Scripts, tests, Next.js |
| `jq` (1.7.1), `openssl`, `curl`, `shasum`, `lsof` | macOS system versions | Runner |
| PostgreSQL image | `public.ecr.aws/supabase/postgres:17.6.1.156` | Database suite and local stacks |

## What gets installed

`scripts/db/install-plan.sh` prints the plan, in order:

```
access|20261220002000|supabase/baseline/access.sql
access|20261221000000|supabase/migrations/20261221000000_access_module_registry.sql
```

The shared ledger comes first and is not part of the plan. Its only definition is `supabase/provisioning/platform-migrations.sql`, published by `supabase/module.json` as `provisioningLedger`. The provisioners check that contract (`scripts/db/ledger-contract.mjs`: version, table, path, content) before the first change, then run the file in one transaction if the ledger does not exist. Rules for other repositories: [Phase 1C hand-off](phase-1c-handoff.md).

The result is the Access core only: 7 tables in `public`, 1 in `private` (plus the ledger), 32 functions, 23 RLS policies, 9 triggers, 6 roles, the 4 `access.*` permissions, 6 role grants and one application row (`access`). There are no users, assignments, overrides or audit rows. `tests/baseline.sql` checks exactly that, in Docker and against a real stack.

## Local disposable environments

Two environments exist: `a` (ports 57320–57329, 57383) and `b` (57420–57429, 57483). Each is a separate Supabase project (`rhino-access-local-a` / `-b`) with:

- its own database volume, Auth server, Mailpit, PostgREST and Kong (Studio, Storage, Realtime, Edge Functions, analytics and the pooler are not started)
- its own **ES256 signing key** and **JWT secret**, generated at first start and kept in `.supabase-local/<env>/` (git-ignored, mode 600), so sessions and API keys of one environment are rejected by the other
- Auth with sign-up disabled, Site URL and allowed callback from `--access-url` (default `http://localhost:3000`), plus `<--stock-url>/auth/callback` when `--stock-url` (or `ACCESS_STOCK_URL`) is given at `db:start`/`db:rebuild`. Only `http://localhost:<port>` is accepted. A restart with other URLs keeps the data

```sh
npm run db:start                        # environment a; add -- --env b for b
npm run db:provision                    # install Access (idempotent)
npm run db:status                       # running? ledger contents
npm run db:verify                       # ledger checksums + security invariants
npm run test:security                   # security invariants only (read-only)
npm run db:register -- rhino            # optional: Rhino's app registry (profile)
npm run db:register -- path/to/module.sql   # a module's registration file
npm run db:seed:test                    # synthetic: demo module + seed-*@example.test accounts
npm run db:rebuild                      # destroy this environment's data, start, provision
npm run db:stop                         # stop, keep data
bash scripts/db/access-db.sh env        # app identity (local-<env>), API URL and keys as shell exports
bash scripts/db/access-db.sh activate stock --url https://stock.example.test
bash scripts/db/access-db.sh deactivate stock
bash scripts/db/access-db.sh psql
```

`--access-url URL` (or `ACCESS_APP_URL`) on `db:provision` sets Access's own launcher URL, and on `db:start` the Auth Site URL; the default is `http://localhost:3000`. Seeding is separate from provisioning: `db:provision` never creates accounts or test data.

To run the Access app against environment `a`:

```sh
eval "$(bash scripts/db/access-db.sh env)" && npm run dev
```

`env` also prints the Phase 2 identity the build needs (`NEXT_PUBLIC_CUSTOMER_ID=local-<env>`, `NEXT_PUBLIC_SITE_URL`/`NEXT_PUBLIC_ACCESS_URL` = the stack's Site URL, `NEXT_PUBLIC_STOCK_URL` when its callback is allowed) and unsets the cookie-mode and invite variables. Exported variables override `.env.local`, which points at the shared production project and must not be used for local testing; a variable that `env` does not set (a brand, for instance) can still come from `.env.local`. For a build that reads nothing from `.env.local`, use the local test entry point (`npm run test:app`, see [Access deployment](access-deployment.md)).

## Safety guards

The runner (`scripts/db/access-db.sh`) never accepts a database URL. It reaches a database only through `docker exec` into `supabase_db_rhino-access-local-<a|b>`, and only after checking all of these:

| Guard | Refuses when |
|---|---|
| Environment name | anything other than `a` or `b` |
| Container project label | `com.supabase.cli.project` is not `rhino-access-local-<env>` |
| Container workdir label | the stack was started from another checkout or directory |
| Published port | the database container is not on the environment's port |
| Database marker | the database comment is not `rhino-access disposable local environment rhino-access-local-<env>` (set once, at first start) |
| Port check at start | a port of the environment is already in use by something else |
| Empty target | there is no ledger and any table exists in `public`/`private`; nothing is changed |
| Ledger contract | `provisioningLedger` in `supabase/module.json` is missing or has another version or table, or its file is missing, empty, linked, outside the module directory, or not a plain ledger fragment. Checked before `rebuild` destroys anything |
| Ledger integrity | an applied file changed (sha256), is unknown to the plan, or follows a skipped one. Checked by `provision`, `verify`, `register`, `first-admin`, `activate` and `deactivate` |
| File shape | a file lacks exactly one `BEGIN;` line and one `COMMIT;` line |

`rebuild` and `stop --no-backup` act only on the project id written into the generated `config.toml` and check the marker first when the stack is running. Other local Supabase stacks (other projects) are never stopped or touched.

## Idempotency and determinism

- Each plan file runs in its own transaction **together with** its ledger row: a file and its record commit or fail together.
- `db:provision` on an up-to-date installation changes nothing (catalog snapshot identical before and after).
- A second baseline install over an existing one is refused by the baseline's own prerequisite check, before any change.
- Two builds produce identical catalog snapshots (`tests/database.sh`, "Rebuild determinism").
- Registrations are create-only and may run again; the ledger keeps the latest checksum (`registration:<file>` / `profile:<name>`).

## Distribution

`bash scripts/db/distribution.sh` lists every file that provisioning needs. `bash scripts/db/distribution.sh <empty directory>` copies them, and the copy provisions on its own: no Git history, `node_modules` or app code. It covers `access-hosted.sh` and every `access-db.sh` command except `integration`, which runs this repository's test suite. The list and its reasons: [Phase 1C hand-off](phase-1c-handoff.md#9-files-a-standalone-distribution-needs).

An installation without the ledger is still possible, on purpose only: `scripts/db/emit-install.sh` prints the plan as one stream.

## Hosted customer projects

`scripts/db/access-hosted.sh` (`npm run db:hosted`) applies the same plan, with the same ledger code (`scripts/db/lib/install.sh`), to a hosted customer project. It also sets the project's Auth settings from an installation file. Runbook: [customer installation](customer-installation.md).

Never apply the baseline, the bootstrap stand-ins or the Rhino profile to the existing Rhino project: that is [Path B](production-compatibility.md).

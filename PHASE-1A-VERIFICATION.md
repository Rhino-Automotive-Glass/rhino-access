# Phase 1A verification: standalone Access database foundation

State on 2026-12-20. Nothing is committed, pushed or deployed: every change is in this working tree for review. Production was only read (one read-only catalog query); nothing was applied there.

## 1. Acceptance checklist

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Fresh Supabase database provisioned from rhino-access alone | ✅ | `npm run db:rebuild` on empty local Supabase stacks; `tests/baseline.sql` passes against the real stack (§6.3) |
| 2 | No production schema dump needed | ✅ | Install plan = `supabase/baseline/access.sql` + `supabase/migrations/20261221000000_*`; no dump is read |
| 3 | No sibling repository needed | ✅ | Provisioning and every test read only this repository. The one cross-repository run (§6.6) is extra evidence, not a dependency |
| 4 | Access operates without Rhino Code | ✅ (see limitation L1) | Clean install has no `product_codes`; 22 integration tests and a browser sign-in run on it (§6.4, §6.7) |
| 5 | Access operates without Stock | ✅ | Same; `stock` is absent until something registers it (`tests/integration/isolation.test.ts`) |
| 6 | No dummy business tables in the baseline | ✅ | `tests/baseline.sql`: exactly the 8 Access relations; `product_codes`/`product_stock` absent |
| 7 | Core roles and permissions correct | ✅ | `tests/baseline.sql`: 6 roles and levels, 4 `access.*` permissions, 6 grants, only the `access` app, no Rhino URL |
| 8 | First administrator documented and tested | ✅ | `docs/platform/first-administrator.md`; `tests/first-admin.sql` (2 grant modes); integration bootstrap test |
| 9 | RLS, grants, functions, security invariants pass | ✅ | `tests/security.sql` in 5 Docker runs (incl. broad legacy default privileges) and on the real stack (`npm run test:security`) |
| 10 | Role/permission semantics compatible | ✅ | Existing `tests/access.sql` passes on history **and** on the clean baseline (both grant modes); schema equivalence (§6.2) |
| 11 | Optional apps register without modifying core | ✅ | Registration API (`20261221000000`); `tests/registration.sql`; synthetic module `tests/fixtures/modules/demo.sql`; launcher integration tests |
| 12 | Stock contract documented and tested | ✅ | `docs/platform/phase-1b-handoff.md`; `tests/fixtures/modules/stock.sql`; production's 26 Stock grants reproduced; rhino-stock's own contract check passes (§6.6) |
| 13 | Two environments show authentication and data isolation | ✅ | `tests/integration/isolation.test.ts`: 6 tests, real Auth + PostgREST (§7) |
| 14 | Second clean rebuild equivalent | ✅ | Identical snapshots of two builds (core 221 facts, with Rhino profile 379); repeated provisioning changes nothing |
| 15 | Existing regression tests pass | ✅ | 24 existing unit tests, existing DB suite, tsc, lint, build (§6) |
| 16 | Rhino production untouched | ✅ | Only `supabase db query --remote --read-only` with the catalog snapshot; no push, apply, repair or setting change |
| 17 | Reproducible from documentation | ✅ (by the author) | §3 lists the exact commands that produced §6. Not yet repeated by a second engineer: that is this review |
| 18 | Phase 1B can start without guessing | ✅ | Contract, keys, grants, registration rules and ledger version documented and exercised by Stock's own files (§6.6) |

## 2. Dependencies and versions

| Tool | Version used |
|---|---|
| Docker | 29.7.1 |
| Supabase CLI | 3.0.0 (newer 3.7.0 exists; not required) |
| PostgreSQL image | `public.ecr.aws/supabase/postgres:17.6.1.156` |
| Node.js | 26.8.1 |
| Next.js / React / supabase-js / @supabase/ssr | 16.5.3 / 19.2.3 / 2.94 / 0.8 |
| tsx | 4.23.16 |
| jq, openssl, curl, shasum, lsof | macOS system tools |

`npm install` needs `NPM_TOKEN` for `@rhino-automotive-glass/auth-ui` (see CLAUDE.md).

## 3. Exact commands

From the repository root, with Docker running:

```sh
npm test                    # unit tests (Supabase mocked)
npm run test:db             # Docker, no network: history, baseline, security, equivalence, registry
npm run test:integration    # rebuilds local stacks a and b, then real Auth + PostgREST tests
npm run test:security       # security invariants against local stack a (read-only)
npx tsc --noEmit
npm run lint
eval "$(bash scripts/db/access-db.sh env)" && npm run build   # build against local stack a, never .env.local
```

A local installation by hand:

```sh
npm run db:start                                   # stack rhino-access-local-a (ports 573xx)
npm run db:provision
bash scripts/db/access-db.sh auth-user --email owner@example.test     # prints user_id and a password
npm run db:first-admin -- --email owner@example.test --user-id <user_id>
npm run db:verify
eval "$(bash scripts/db/access-db.sh env)" && npm run dev             # sign in at http://localhost:3000
npm run db:stop
```

Add `-- --env b` for the second environment (ports 574xx).

## 4. Expected objects, roles and permissions (clean installation)

- Relations: `public.roles`, `permissions`, `role_permissions`, `user_roles`, `user_permissions`, `connected_apps`, `audit_logs`, `private.pending_user_removals`, plus the ledger `private.platform_migrations`.
- 32 functions (18 in `public`, 14 in `private`), 23 RLS policies, 9 triggers (one on `auth.users`), 19 indexes (incl. the ledger's).
- Roles: super_admin 100, admin 80, editor 60, quality_assurance 50, approver 40, viewer 10.
- Permissions: `access.manage_users`, `access.manage_roles`, `access.manage_permissions`, `access.view_audit_logs`.
- Grants: super_admin all 4; admin `manage_users`, `view_audit_logs`.
- Applications: `access` only (active, URL from `--access-url`, default `http://localhost:3000`).
- No Auth users, role assignments, overrides or audit rows.
- Ledger after provisioning:

  ```
  access 20261220002000 access.sql
  access 20261221000000 20261221000000_access_module_registry.sql
  ```

## 5. Expected test results

| Suite | Expected |
|---|---|
| `npm test` | 62 tests, 62 pass (29 at Phase 1A; 21 for hosted provisioning, invites and branding; 12 for the ledger contract) |
| `npm run test:db` | Every section prints "passed"; "401 facts compared, 27 reviewed differences, 9 allowlist entries"; "137 grants equal to production"; "All database suites passed."; "All provisioning ledger checks passed." |
| `npm run test:integration` | "Both install paths produced the same schema (229 facts)."; 25 tests, 25 pass |
| `npm run test:security` | "Security invariants: … passed." |
| tsc, lint, build | exit 0 |

## 6. Evidence (runs of 2026-12-19/20)

### 6.1 Unit (mocked Supabase)
`npm test`: **29/29 pass**: the 24 existing tests and 5 new (`tests/launcher.test.ts`). The 4 new launcher tests **fail on the previous code** (checked by swapping in the `HEAD` versions), proving the deactivated-app bug.

### 6.2 Database suite (Docker, `--network none`)
`npm run test:db`, all sections passed:

| Section | Files |
|---|---|
| Historical replay, restricted grants | history, `access.sql`, `duplicate-permissions.sql`, reconcile migration, `permission-keys.sql` |
| Historical replay, legacy default grants | history, `access.sql` |
| Clean installation, restricted | `baseline.sql`, `security.sql`, `first-admin.sql`, `registration.sql` |
| Clean + Rhino profile, restricted | `security.sql` ×2, `access.sql` |
| Clean + Rhino profile, legacy grants (tables, sequences, functions) | `security.sql` ×2, `first-admin.sql`, `access.sql` |
| Rebuild determinism | identical snapshots (221 / 379 facts); second install refused with no change |
| Schema equivalence | 401 facts, 27 differences, all in 9 reviewed allowlist entries |
| Registry | 137 grants equal to production on both paths; repeated Stock registration changed nothing |

Mutation checks (temporary copies): an extra `anon` grant fails `security.sql`; a changed function body fails the equivalence check; a stale allowlist entry fails; the suite exits 1.

### 6.3 Real local Supabase stack
- `db:provision` twice: the second run reports "up to date" and the catalog snapshot is unchanged (229 facts).
- `tests/baseline.sql` and `tests/security.sql` pass against `rhino-access-local-a`.
- Guards (each refused, exit 1, no change): `--env prod`; a copy of the repository in another directory (workdir label mismatch); an applied migration edited afterwards (checksum mismatch); provisioning a database that already had `public.product_codes` and no ledger (afterwards: no ledger, no `roles`).
- `db:rebuild`: about 16 s.
- `db:seed:test` twice (idempotent), `db:verify`.

### 6.4 Integration (real Auth + PostgREST + in-process routes)
`npm run test:integration`: **22/22 pass** (`access.test.ts` 11, `isolation.test.ts` 6, `launcher.test.ts` 5).

| File | Covers |
|---|---|
| `access.test.ts` | bootstrap (one assignment, audit row, refused a second time, unreachable via the API); anon refused (`42501`) on 7 tables, 4 functions and an insert; role assignment through the route; hierarchy (above, peer, superior, self refused); no role (level 0, `role: null`) vs viewer (level 10); self-promotion refused; overrides (grant, deny wins over role, stale revision 409); unauthorized route and RPC mutations refused; audit names the real actor; removal soft-deletes and blocks sign-in |
| `launcher.test.ts` | Access-only launcher empty; registered app inactive without URL; activation shows it; deactivation hides it while permissions still work; missing metadata enables nothing; re-registration restores the row inactive |
| `isolation.test.ts` | §7 |

Against the previous launcher code, 3 of the 5 launcher integration tests fail.

### 6.5 Static checks and build
`npx tsc --noEmit` 0, `npm run lint` 0, `npm run build` 0 (22 routes).

### 6.6 Stock compatibility (cross-repository, read-only use)
rhino-stock's uncommitted Phase 1B files `supabase/module/checks/access-contract.sql` and `register.sql` were run unchanged, in one transaction, on a freshly provisioned `rhino-access-local-b`. The contract check passed with `access_ledger_version = 20261221000000`. Registration created `stock` (active, configured URL) and 8 permissions with exactly production's 26 grants. rhino-stock was not modified.

### 6.7 Browser
`npm run dev` against `rhino-access-local-a`, Chrome, synthetic `seed-admin@example.test`:

- Sign-in worked.
- Home showed no app cards and the Administration tiles, with the demo module's permissions listed under "Permissions".
- After `activate demo_module`, its card appeared.
- `/apps` listed only Access and the demo module, with installation URLs.
- After `deactivate demo_module`, the card was gone.

### 6.8 Production (read-only)
`supabase db query --remote --read-only -f tests/schema-snapshot.sql` read the catalog and the four reference tables only. The Access-scoped comparison is in `docs/platform/production-compatibility.md`:

- Structure, policies, triggers and function bodies are identical to the baseline.
- The registry (6 roles, 40 permissions, 7 apps, 137 grants) is reproduced.
- The differences are listed and reviewed there.

## 7. Isolation steps and evidence

`npm run test:integration` rebuilds two installations, `rhino-access-local-a` and `-b`, each with its own database, Auth server, ES256 signing key and JWT secret. In each, `owner@example.test` is created through the Auth Admin API with a different random password and becomes the first administrator through `db:first-admin`. Then:

1. The same e-mail address has two different user ids. Tokens carry different `kid`s. A's password fails on B.
2. A's access token is rejected by B's Auth (`/auth/v1/user` → 401/403) and B's PostgREST (`/rest/v1/roles` → 401, RPC error), and B's token by A's. A's service key is rejected by B's PostgREST (401).
3. A route handler given A's session cookie against B returns 401, and vice versa.
4. `shared-<run>@example.test` exists in both: editor (level 60) in A, viewer (level 10) plus an `access.view_audit_logs` grant in B. Neither leaks into the other. B's admin sees no row for A's users.
5. Registering Stock in B leaves A without `stock`.
6. B's audit log contains no A user id.

## 8. Known limitations

- **L1 — Invite redirect** (resolved after Phase 1A: `INVITE_APP_URL` is now configuration and defaults to the installation's own callback; see `docs/platform/customer-installation.md`). `INVITE_APP_URL` pointed invites at Rhino Code. On a non-Rhino project, Supabase ignores the unlisted redirect and uses the project's Site URL, so the invite link does not reach `/auth/callback` unless the Site URL is set to it. The invite redesign was out of scope; it is needed before a customer deployment.
- **L2 — Rhino branding.** Resolved after Phase 1A for the app (name, logo, footer, sign-in background: `app/lib/branding.ts`, neutral by default). auth-ui's Spanish copy and its cookie-zone helper are unchanged; they are inert or cosmetic outside Rhino.
- **L3 — Access's `tests/security.sql`** rejects any unreviewed function in `public`/`private`. A combined Access + module installation needs the module's own security check for its objects.
- **L4 — Registration files re-run.** `access_grant_role_permissions` is additive on every run. Grant changes belong in versioned, ledger-tracked module migrations (documented).
- **L5 — The build left in `.next`** was made against local stack A. Run `npm run build` again with real values before `npm start`; Vercel builds independently.
- **L6 — Local only.** No hosted customer project was provisioned (Phase 1C; the hosted provisioner `scripts/db/access-hosted.sh` now exists and is tested against local stacks). The local stacks use the same Supabase images.
- The ChatGPT architecture link in the brief could not be read (sign-in required); the brief's restated decisions were followed.

## 9. Unresolved production concerns

Details are in `docs/platform/production-compatibility.md`. Nothing here was changed in production.

1. Broad legacy table privileges for `anon`/`authenticated` on Access reference tables, including TRUNCATE. Not exploitable through PostgREST; a reviewed revoke migration is needed.
2. Extra `service_role` EXECUTE on four admin RPCs.
3. `log_audit_event` still present.
4. Registry changes by sibling apps outside Access history (Plan removed two editor grants). The fixture was refreshed from production.
5. `20261221000000` not applied to Rhino yet. The runbook is in the same document.

## 10. Reviewer instructions

1. Confirm the working tree is uncommitted: `git status`. Nothing was pushed.
2. Read `docs/platform/architecture.md`, then `migration-strategy.md` and `module-registration.md`.
3. Run §3 "Exact commands". `test:integration` rebuilds `rhino-access-local-a` and `-b` only. It needs ports 57320–57329, 57383, 57420–57429 and 57483 free and does not touch other Supabase stacks.
4. Review `supabase/baseline/access.sql` against history using the allowlist (`tests/schema-equivalence.allow`); each entry has a reason.
5. Try the guards from §6.3. All should refuse without changing anything.
6. Optional, read-only: `supabase db query --remote --read-only -f tests/schema-snapshot.sql` and compare with §6.8. Never run `db push`, `migration repair`, the baseline, the bootstrap stand-ins or `supabase/registrations/rhino.sql` against production.
7. Clean up: `npm run db:stop` and `npm run db:stop -- --env b`. `.supabase-local/` holds only local keys and can be deleted after stopping.

## 11. Provisioning ledger contract (Phase 1C, 2026-12-20)

An independent retest found that moving the ledger SQL from `scripts/db/access-db.sh` to `scripts/db/lib/install.sh` broke its consumers: brilliant-platform-database failed with `Access ledger contract changed`, and rhino-stock's test harness silently installed without the shared ledger. Access now publishes the ledger as a versioned contract. Rules, fingerprint and consumer changes: `docs/platform/phase-1c-handoff.md`.

**What changed.** `supabase/provisioning/platform-migrations.sql` is the only definition (statements byte-identical to `3f107aa`). `supabase/module.json` publishes it as `provisioningLedger`. `scripts/db/ledger-contract.mjs` checks it before `lib/install.sh` runs it, for both provisioners. `scripts/db/distribution.sh` lists or copies a standalone distribution. `install-plan.sh`, `emit-install.sh`, the baseline and every migration are unchanged.

**A defect fixed on the way.** `verify`, `register`, `first-admin`, `activate` and `deactivate` accepted an installation whose applied file had been edited, or whose ledger held an unknown version: the refusal was printed inside a command substitution and then ignored. `verify` even reported "every applied file is unchanged". `provision` always refused correctly. The defect was already in `3f107aa`.

| Required check | Covered by |
|---|---|
| Manifest contract; canonical SQL valid; unsupported version; unsafe path; missing file | `tests/ledger-contract.test.ts`; the refusals again through the real installer in `tests/provisioning-ledger.sh` |
| Empty database provisioned; Access-only has no Stock object | `tests/provisioning-ledger.sh` with `tests/baseline.sql`; integration |
| Earlier ledger-aware installation upgraded | `tests/provisioning-ledger.sh` |
| Repeated initialization keeps Access, Stock and other modules' records | `tests/provisioning-ledger.sh` (whole rows, `applied_at` included) |
| Failed migration or failed record rolls both back | `tests/provisioning-ledger.sh` |
| Authorization and security invariants | `tests/security.sql` in every suite; `npm run test:security`; integration |
| Install plan and `emit-install.sh` output unchanged | `tests/ledger-contract.test.ts` |
| Clean distribution complete | `tests/ledger-contract.test.ts`; integration installs environment b from one |

Results: `npm test` 62/62; `npm run test:db` passed; `npm run test:integration` 25/25 with identical schemas from both install paths (229 facts); `npm run test:security`, `tsc`, `lint` and `build` passed. Mutation checks (temporary copies): a ledger initialization that is not atomic, a record written outside the migration's transaction, and a missing contract check each fail `tests/provisioning-ledger.sh`.

**Consumers, in patched copies outside their repositories** (Stock `c347c1c`, Platform `6d8042a`; new disposable stacks, removed afterwards; this work modified neither repository):

- Platform, only repinned: 50 of 51 tests, `Access ledger contract changed`. With the patch from the hand-off: type check and 51 of 51 tests, `test:clean`, and the live `integration` suite passed. Its three catalog hashes equal those of the earlier independent run (`161ba30d8fbf` Access only, `37f028684ab1` standalone, `f4b29b284b66` Rhino-compatible). The live `isolation` suite and `test:clean:live` were not run.
- Stock, harness patched, installer unmodified: a clean rebuild and its verification and security checks passed, with 2 Access and 3 Stock records in the shared ledger. With the ledger file removed from a copy of Access, the harness stopped instead of installing without it.

**Still open.** Both consumers need the changes in the hand-off, and Platform needs a reviewed repin. Until then Platform cannot build an Access installation from this branch, and Stock's harness installs without the shared ledger. No hosted project was used.

**Resolved since (checked 2026-12-26).** Both consumers adopted the contract: Platform `d1df2de`, with rhino-access `f1372c2` and the ledger file's sha256 pinned (merged in `7a588d0`), and Stock `b54a26c`. See `docs/platform/phase-1c-handoff.md`, §8.

# Phase 2A verification: Access deployment and customer identity

Status: **implemented and verified against the published
`@rhino-automotive-glass/auth-ui@0.10.0`** (see
[Release check](#release-check-2026-12-26)). Before the merge, Rhino's Vercel
project needs the two variables in
[Compatibility and rollback](#compatibility-and-rollback). The sections below
the release check record the original run, made before 0.10.0 was published,
in a disposable copy with the prerelease tarball.

Base: Access `f1372c2` (Phase 1C candidate), Platform `5a249bb`, auth-ui
`0.10.0-phase2c.1` (rhino-auth-ui PR #19, since merged and published as 0.10.0). Phase 1C independent approval
in Platform `PHASE-1C-VERIFICATION.md` is **PENDING** (empty reviewer table);
this work does not claim or change it.

## Release check (2026-12-26)

Repeated independently on the branch, with 0.10.0 from GitHub Packages:

- **Package:** the published 0.10.0 and the reviewed tarball (SHA-256
  `6e975ce2…18bde`) hold identical files except the `version` line of
  `package.json`. That line is why the lockfile integrity (`sha512-0gEbXXx6…`)
  differs from the tarball's. The lockfile resolves the registry; `npm ci` in a
  clean copy without `.env` files passes.
- **Checks:** `npm test` 107/107; lint and `tsc` clean; `npm run test:db`
  passed (401 facts, 137 grants equal to production, ledger checks);
  `npm run test:integration` 47/47 (229 facts); `npm run test:security` passed.
- **Builds:** customer-a, customer-b, customer-c, customer-hosted and rhino
  built. Refused as intended: no customer ID, a foreign `INVITE_APP_URL`, the
  `rhino` brand profile for a customer.
- **Browser smoke:** A 6/6 (peer B), B 6/6 (peer A), C 6/6 (Access only,
  peer A).
- **Rhino's key formats:** the installation and admin-client checks accept the
  keys in the local `.env.local` in `rhino-legacy` mode (offline, no request).
- **Fixed:** the smoke driver (`tests/browser/cdp.mjs`) could stall for minutes
  after the last test, waiting for Chrome's answer to `Browser.close`, and
  could delete the profile before Chrome had exited. Closing is now bounded and
  waits for the process. A 5/5 plus one skipped (no peer) and C 6/6 were run
  with the fix.
- Still not tested: the list under [Not tested](#not-tested).

## What changed

- **One validated installation identity** (`app/lib/installation.ts`), used
  by `next.config.ts`, both Supabase clients, the proxy, the callback, the
  auth screens, sign-out, invitations, the admin client and the launcher.
  Two modes:
  - *deployment* (every customer): `NEXT_PUBLIC_CUSTOMER_ID`, `NEXT_PUBLIC_SITE_URL` = `NEXT_PUBLIC_ACCESS_URL`,
    optional `NEXT_PUBLIC_STOCK_URL`; host-only cookies named per customer
    and site; host check in proxy and callback; sign-out scope `local`.
  - *rhino-legacy* (`NEXT_PUBLIC_CUSTOMER_ID=rhino`, `NEXT_PUBLIC_AUTH_COOKIE_MODE=rhino-legacy`):
    Rhino's 0.9.x behavior and an explicit trusted mapping of Rhino's seven
    app origins.
  Missing or conflicting settings fail the build; errors name the variable,
  never the value. Branding is validated separately and never decides
  access; customers cannot use Rhino's profile, images or domains.
- **Invitations** (`app/lib/auth/inviteTarget.ts`): this Access by default;
  `INVITE_APP_URL` only as the exact origin of an enabled app of the same
  installation. Otherwise the build fails and the route answers 500 before
  any mail or account.
- **Admin client** (`app/lib/supabase/admin.ts`): refuses to run in a
  browser, needs a valid installation, and checks that the service key is a
  service key of the same project as the anon key.
- **Launcher** (`app/lib/launcher/apps.ts`, `AppCard`, home, `/apps`,
  `/api/me/permissions`): cards only for installed, active apps the user holds
  a permission in, linking only to the installation's own origin; foreign
  stored URLs are dropped server-side and shown disabled; apps outside the
  installation are hidden. Authorization is unchanged.
- **Icon and metadata**: `app/favicon.ico` (Vercel's default triangle) moved
  to `public/favicon.ico` (Rhino profile icon); neutral `public/branding/icon.svg`
  for customers; a custom logo is also the tab icon.
- **Hosted generator** (`scripts/db/auth-config.mjs`): optional `customer_id`
  and `stock_url`; with `customer_id` the allowlist must be exactly the
  installation's callbacks; new `app-env` command prints each app's non-secret
  build settings. Phase 1 installation files remain valid.
- **Local stacks** (`scripts/db/access-db.sh`): `start`/`rebuild` take
  `--access-url` and `--stock-url` (loopback only) for Auth's Site URL and
  allowed callbacks; `env` also prints the app identity. Integration runs
  stack a as Access only (`local-a`) and b as Access + Stock (`local-b`).
- **Local test entry point** (`scripts/test/local-app.mjs`, `scripts/test/target.mjs`,
  `npm run test:app`) and **browser smoke suite** (`tests/browser/`).
- Docs: `docs/platform/access-deployment.md` (new), `customer-installation.md`,
  `standalone-provisioning.md`, `CLAUDE.md` (targeted lines; the existing
  uncommitted edits by others there are kept).

Phase 1C pinned inputs are byte-identical to `f1372c2` (checked with
`git diff --quiet HEAD --`): `scripts/db/install-plan.sh`,
`supabase/baseline/access.sql`, `supabase/migrations/20261221000000_access_module_registry.sql`,
`supabase/module.json`, `supabase/provisioning/platform-migrations.sql`,
`tests/baseline.sql`, `tests/first-admin.sql`, `tests/security.sql`. No
migration was added or edited. No database change is needed.

## How it was run

All app checks ran in a disposable copy, because the main checkout cannot
compile against 0.9.2 and holds a `.env.local` that must not be read:

1. Tarball `../rhino-auth-ui/.local/phase-2c/rhino-automotive-glass-auth-ui-0.10.0-phase2c.1.tgz`:
   SHA-256 `6e975ce2c0d8dfa1ed7903885e305bf5ead3297bb022960c0f980a9852218bde`
   (matches the Phase 2C report). Lockfile integrity after install:
   `sha512-RzHo6dx4O+v+QV2v2Iu2GwLjnRpI5Bl6x+HJMkpdD5J5O9syMgGIwxyeuImqGkNabfN/PJXQoSS4lccOvUvQ4w==`.
2. Copy: `rsync` of the working tree without `node_modules`, `.next`,
   `.env*`, `.git`, `.supabase-local`, `package.json`, `package-lock.json`;
   `cp -cR node_modules`; `npm install <tarball>` in the copy only.
3. Every command ran under `env -i PATH=… HOME=…` plus the listed variables,
   so nothing came from the shell or a `.env` file.
4. Disposable resources only: Access's own stacks `rhino-access-local-a/-b`
   (ports 573xx/574xx, guard + marker checked by `access-db.sh`); the stale
   stopped volumes of those two stacks from earlier runs were deleted first
   with `supabase stop --workdir .supabase-local/<env> --no-backup` (project
   id checked). Other projects' running stacks (rhino-stock-*, haab-*,
   plaza-volcanes-shop, Platform's) were not touched.

## Results

| Check | Command (in the copy) | Result |
| --- | --- | --- |
| Unit | `npm test` | **107/107** (Phase 1A: 62). access 41, audit 3, branding 4, hosted 10, installation 21, launcher 11, ledger-contract 12, local-app/target 5 |
| Lint | `npm run lint` | 0 problems |
| Types | `npx tsc --noEmit` | 0 errors |
| Builds | `next build` per `tests/fixtures/deployments/*.env` + synthetic anon key | customer-a, customer-b, customer-c, customer-hosted, rhino: **built** |
| Refused builds | same, one setting wrong | no identity → `NEXT_PUBLIC_CUSTOMER_ID: is required`; SITE ≠ ACCESS; foreign `INVITE_APP_URL`; brand profile `rhino` for a customer; customer on Rhino's project ref; Stock = Access: **all fail at next.config** |
| Integration | `npm run test:integration` | **47/47**, "Both install paths produced the same schema (229 facts)." (Phase 1A: 25) |
| Security | `npm run test:security` | passed |
| Database | `npm run test:db` | "401 facts compared, 27 reviewed differences, 9 allowlist entries.", "137 grants equal to production", "All database suites passed.", "All provisioning ledger checks passed." (same as Phase 1A) |
| Browser smoke A | `npm run test:app -- … customer-a … --smoke --peer <B>` | **6/6** |
| Browser smoke B | same for customer-b, peer A | **6/6** |
| Browser smoke C | customer-c on stack b (Access only), peer A | **6/6** |
| Main checkout | `npm test` with installed 0.9.2 | 34 pass, 3 files fail to load: `ERR_PACKAGE_PATH_NOT_EXPORTED` (`auth-ui/deployment`): the expected pending state |

Rendered output checked on the built pages: Rhino's login is "Rhino Access"
and keeps the `rhino-access.vercel.app` redirect; C's login is "Access" with
`/branding/icon.svg`, no Rhino text or image in the HTML and no redirect.

### Failed attempts and retries

- Integration run 1: 46/47. The email-change test expected both
  secure-change links to complete; the local Auth (Supabase CLI 3.0.0)
  completes the change on the first link and then refuses the second as
  expired. Reproduced directly against stack a, the test was corrected to
  assert what Access controls (both links target this installation's
  callback, the first lands on `/`, the change applies, the second gets a
  fixed login error). Runs 2 and final: 47/47.
- Smoke A, attempts 1–4 failed on test-suite issues, not app behavior: a wait
  on header text hidden in the headless viewport; an invite mail picked up as
  the recovery mail (now matched by link type); a wrong expectation (a
  recovery link opened on the peer's own host gets 307 to
  `/login?error=link_invalid` from the peer's Auth, not 400: the host check is
  correct there, and the token stayed usable); a sign-out click before the
  header rendered. Attempt 5: 6/6. B and C passed first time.
- First `next build` for C failed type-checking the old integration launcher
  test (fixed with the rest of the integration changes).
- Stopping a `--serve` run with the harness's task stop once left its
  temporary build directory; it was removed by hand (path checked). Ctrl-C
  and SIGTERM clean up.

### Real services vs mocks

| Scenario | Evidence | Kind |
| --- | --- | --- |
| Identity resolution and every refusal | `tests/installation.test.ts` | unit, no network |
| Invite targets, invite route never mails on a bad target | `tests/access.test.ts` | unit, Supabase mocked |
| Proxy/callback host checks, foreign cookie ignored | `tests/installation.test.ts` | unit, in-memory requests (fetch fails the test) |
| Launcher trust (enabled, disabled, unconfigured, foreign, outside the installation, Rhino mapping, roleless) | `tests/launcher.test.ts` | unit, Supabase mocked |
| Same, through `/api/me/permissions` and the registry RPCs | `tests/integration/launcher.test.ts` | real Auth + PostgREST |
| Invitation, recovery, expiry, used link, sign-out scope, Stock invite target, refused targets (no mail, no account), same address in two installations with different roles, email change | `tests/integration/deployment.test.ts`, `invite.test.ts` | real Auth + PostgREST + Mailpit; Next request context mocked |
| Login, branding, host-only cookie names, invitation and first password, recovery and new password, sign-out, launcher links, two installations in one browser (same address, separate sessions and roles, independent sign-out), link opened on the other installation | `tests/browser/smoke.test.mjs` via `scripts/test/local-app.mjs` | real production builds (`next start`), headless Chrome, real Auth + Mailpit |
| Platform owner evidence | `tests/local-app/target.test.ts` (synthetic); `--check` against Platform's running `customer-a` evidence: all ownership checks passed, stopped at the missing operator keys | unit + real read-only check |

### Not tested

- A hosted Supabase project, the Management API, real SMTP and Vercel
  (out of scope; no live customer project).
- Rhino's legacy mode in a browser against Rhino's project (production);
  covered by unit tests and the `rhino` build only. A browser check of Rhino
  must be done on a preview after the rollout below, by a person signed in to
  Vercel (never `vercel curl`).
- Shared-cookie mode for a customer in a browser (needs a real dedicated
  domain); unit-tested only.
- The smoke suite against a Platform customer (needs that customer's keys
  and an Access-compatible schema; Phase 2D).
- Stock itself: the Stock origins are only link targets here.

## Dependency

Done: `package.json` requires `^0.10.0` and the lockfile resolves the registry
package. See [Release check](#release-check-2026-12-26).

## Compatibility and rollback

- **Rhino production:** before merging, add `NEXT_PUBLIC_CUSTOMER_ID=rhino` and
  `NEXT_PUBLIC_AUTH_COOKIE_MODE=rhino-legacy` to Rhino's Vercel project
  (Production, Preview, Development). Without them the build fails safely and
  the current deployment keeps serving. Cookie names, the shared session,
  invites to Rhino Code, the vercel.app redirect and the shared Supabase
  settings stay as they are. Not done here.
- **Launcher for Rhino:** cards now link only when `connected_apps.url` is on
  Rhino's mapped origin for that key. Production's registry
  (`tests/fixtures/rhino-registry.expected.tsv`) matches the mapping, so no
  card changes; an app key outside the mapping would lose its card.
- **Customers built from Phase 1 settings** (no `NEXT_PUBLIC_CUSTOMER_ID`)
  fail to build until they get the Phase 2 variables (`auth-config.mjs app-env`).
- **Rollback:** redeploy the previous build; the new variables are ignored by
  older builds. No data or schema to revert.

## Hand-off

- **auth-ui (Phase 2C):** 0.10.0 is published and in use; nothing pending.
- **Platform (Phase 2D):** run `npm run test:app -- --target platform:<abs>/.local/<customer>/owner.json --customer <id> --origin http://localhost:<port> [--stock-url …] --smoke`
  with `ACCESS_TEST_ANON_KEY`, `ACCESS_TEST_SERVICE_ROLE_KEY`,
  `SMOKE_ADMIN_EMAIL`, `SMOKE_ADMIN_PASSWORD` (a synthetic administrator) set.
  The customer's Auth must allow `<origin>/auth/callback` (Site URL / redirect
  list in its `config.toml`), and the database must hold Access's schema.
  Platform's `test:apps` copy keeps working (unit tests import only `app`,
  `scripts/db`, `tests/fixtures`), but needs 0.10.0 installed in Access's
  `node_modules`. `tests/local-app/` is outside `tests/*.test.ts` on purpose.
- **Stock (Phase 2B):** the same identity variables; Stock's
  `NEXT_PUBLIC_SITE_URL` is its own origin, `NEXT_PUBLIC_ACCESS_URL` Access's.
  Access invites to Stock only with `INVITE_APP_URL` = that origin. Stock's
  cookie names must come from the same deployment (auth-ui), or sessions will
  not be shared nor isolated as tested here.
- **Rhino operations:** the two Vercel variables before merge.

## Files

Changed: `CLAUDE.md` (targeted), `app/(auth)/{forgot-password,login,signup}/page.tsx`,
`app/(dashboard)/{page,apps/page}.tsx`, `app/api/auth/signout/route.ts`,
`app/api/me/permissions/route.ts`, `app/auth/callback/route.ts`,
`app/components/launcher/AppCard.tsx`, `app/contexts/RoleContext.tsx`,
`app/layout.tsx`, `app/lib/auth/{actions,siteUrl}.ts`, `app/lib/branding.ts`,
`app/lib/launcher/apps.ts`, `app/lib/rbac/types.ts`,
`app/lib/supabase/{admin,client,server}.ts`, `docs/platform/{customer-installation,standalone-provisioning}.md`,
`next.config.ts`, `package.json` (scripts only), `proxy.ts`,
`scripts/db/{access-db.sh,auth-config.mjs}`, `tests/{access,branding,hosted,launcher}.test.ts`,
`tests/integration/{helpers,invite.test,launcher.test}.ts`.
Moved: `app/favicon.ico` → `public/favicon.ico`.
New: `app/lib/installation.ts`, `app/lib/auth/{inviteTarget,proxy}.ts`,
`docs/platform/access-deployment.md`, `public/branding/icon.svg`,
`scripts/test/{local-app,target}.mjs`, `tests/browser/{cdp.mjs,smoke.test.mjs}`,
`tests/fixtures/{installation.ts,brands/*,deployments/*,installations/customer-example.json}`,
`tests/installation.test.ts`, `tests/integration/deployment.test.ts`,
`tests/local-app/target.test.ts`, this file.
Pre-existing uncommitted changes by others, untouched: `AGENTS.md`,
`PHASE-1A-VERIFICATION.md`, `docs/platform/phase-1c-handoff.md`, and the
earlier hunks of `CLAUDE.md`.

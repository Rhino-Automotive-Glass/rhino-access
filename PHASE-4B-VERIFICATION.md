# Phase 4B verification: Access customer setup, first administrator and authentication

Date: 2026-12-28. Status: **implemented and verified locally**. No hosted project, provider or production setting was contacted during this work, and it needs no migration. What only a hosted project can show is listed under [Not tested](#not-tested).

Base revisions, checked before the first change:

| Repository | Revision | State |
|---|---|---|
| Access | `9a96531` (`main`, equal to `origin/main`) | clean |
| Access database inputs | `f1372c2` | present, no database file changed since |
| Auth UI | 0.10.2 (`17c5b98`) | read only |
| Platform | `cc22ae4` | read only. Its uncommitted Phase 4A work was read on 2026-12-28 |
| Stock | `f6c8d93` | read only, exported to a temporary directory for one rehearsal |

Contract, mapping, operator sequence and recovery: [`docs/platform/phase-4b-handoff.md`](docs/platform/phase-4b-handoff.md).

## What changed

- **Offline check and conversion**, `scripts/db/onboarding.mjs`: Platform deployment v1 to a JSON report and Access's installation file. Fixtures in `tests/fixtures/onboarding/` (5 hosted examples, 1 local, 50 refused).
- **`scripts/db/auth-config.mjs`:** optional keys for environment, first administrator, cookies, invitations, branding and custom API domain; stricter SMTP and host checks; commands `preflight`, `smtp-account`, `app-url`.
- **`scripts/db/access-hosted.sh`:**
  - `auth-apply` reads before it writes, and refuses another address's project, a project that allows Rhino, and a stored SMTP password for another account
  - database writes refuse the file of another address; `--replace-site-url` for a deliberate move
  - `activate` only at the installation's own address, and only once the app's permissions exist
  - `first-admin` only for the file's address
  - new read-only `readiness`; `verify` exits 3 beside another module instead of failing on its functions
- **`scripts/db/lib/install.sh`:** a lock and repeated checks inside each transaction, refusal of Platform's databases, a first administrator that needs a confirmed address and can be repeated safely, address and visibility in one transaction.
- **Tests:** see below. **Docs:** customer installation, first administrator, module registration, Access deployment, `CLAUDE.md`.

Unchanged: app code, dependencies, Auth templates, migrations, baseline, SQL functions, ledger contract. The 8 Access files in Platform's `release.lock.json` keep their hashes.

## Requirements

| # | Requirement | Evidence | New or kept |
|---|---|---|---|
| 1 | Offline, machine-readable check; compatible inputs | `tests/onboarding.test.ts`. Existing files and Platform's reduced file give identical `desired` and `app-env` results before and after (10 of 10) | new |
| 2 | Exact mapping, absent inputs, valid and refused examples | Hand-off section 2. For all 7 customer deployments in Platform's plan (4 committed, 3 draft), Access's build settings, callbacks and invitation target equal Platform's | new |
| 3 | Complete Auth setup checked before any write | `tests/onboarding.test.ts`, `tests/hosted.test.ts`. Cookie domains compared with Auth UI's own rules. Management API replaced by a loopback stand-in | extended |
| 4 | First administrator | `tests/onboarding-setup.sh`, `tests/integration/hosted.test.ts`, setup of environment b in `npm run test:integration`. No role at sign-up or creation: `tests/integration/invite.test.ts` | extended |
| 5 | Registry, launcher, Stock later, deny and restore | `tests/integration/later-stock.test.ts`, `tests/onboarding-setup.sh`, kept: `tests/integration/launcher.test.ts` | extended |
| 6 | Owners, one installer, one ledger | Hand-off section 3, `tests/onboarding-setup.sh` | new |

## Executed

All on the final code.

| Check | Result |
|---|---|
| `npx tsc --noEmit`, `npm run lint` | clean |
| `npm test` | 185 of 185 (107 before this phase) |
| `npm run test:db`, its three parts run side by side | passed: database suites, provisioning ledger, onboarding setup |
| `npm run test:integration` | 60 of 60 (47 in Phase 2A), both install paths give the same schema (229 facts) |
| `npm run test:security -- --env b` | passed |
| Branded builds and browser suite, two installations at once | a (Acme, Access and Stock) 6 of 6, b (Borealis, Access only) 6 of 6, each with the other as peer |

First integration run: 55 of 60. All five failures were wrong expectations in new tests (the order of two refusals, a trailing slash in a link, and Auth accepting another port on its own host). The expectations were corrected, not the code.

**Do the new database tests notice a missing guard?** Four guards were removed one at a time in temporary copies: the ledger lock, the Platform check inside the transaction, the first administrator's lock, and the single transaction of `activate`. The first two were noticed. The other two were not, so those tests were strengthened (attempts that provably overlap, a failure between the two changes) and now notice them.

### Rehearsed

- **Invitations, recovery, callbacks:** real Auth and captured mail: invitation to Access and to Stock, recovery, expired and used links, links opened on another app or installation, foreign addresses (another customer, look-alike hosts, credentials in the address, a private address), closed sign-up.
- **Logout and account changes:** sign-out ends only that browser's session; email change with both links; new password through recovery, in Chrome too.
- **First administrator:** wrong id, wrong address, deleted, unconfirmed, without a role, repeated, four attempts at once for one and for two people, interruption after the account was created, an administrator who already exists.
- **Interrupted setup:** API error, accepted but not applied, lost answer, and a run stopped halfway: no file left behind, `auth-check` tells the state, a repeat completes it.
- **Secrets:** no token or SMTP password in any output of those runs; no service key in either build; no `.env` file in the build copies.
- **Stock's real installer** (`f6c8d93`, standalone products) on an Access-only database with people in it: accounts, roles, overrides and audit rows identical before and after; hidden until `activate stock`; Access's `register` refused; Stock's own `verify` and `drift` clean after Access's procedures.
- **Builds:** each contains its own project, origin, brand and customer id, and none of the other's in browser files or server code. The other customer's id appeared only in a comment inside server source maps.

## Findings

1. **An account that never confirmed its address could become administrator.** The SQL function checks id and address, not confirmation. The runners now require it. The function is unchanged because its file is locked by Platform's release; in the SQL editor the gap remains. Use the runner.
2. **The dashboard's invitation does not work for Access.** It passes no callback, so the link opens the Site URL. Our runbook recommended it as an alternative; corrected. Platform's `docs/deployment.md` (step 5) and plan text still say "Invite or create the first account".
3. **Supabase Auth accepts more than the allowlist:** the Site URL's own host on any port and path, and loopback addresses (local stack, CLI 3.0.0). Other customers' addresses are refused. Access's host must serve nothing else.
4. **Platform's Phase 4A draft expects a second `first-admin` to be refused.** From this phase on it reports `unchanged` for the same person. See hand-off section 6.
5. **Stock's reads ignore a denied permission.** After denying `stock.view.inventory`, `user_has_permission` is false, but Stock's policy for `stock_pieces` tests role level 10 or higher. Stock's open item.
6. **Hosted Stock has no installer:** Stock's accepts local databases only, and Platform's hosted executor does not exist yet.

No defect was found in Auth UI 0.10.2, so there is no upstream report.

## Not tested

- The real Management API, SMTP login, sender DNS records and real delivery. Mail was captured by Mailpit: content and links are proven, delivery is not.
- DNS, certificates, Vercel settings and deployments, `Secure` cookies and shared cookie domains over HTTPS. The shared mode is covered by validation and unit tests only.
- A database that Platform really installed. The tests create its marker schema; the ledger format is the one agreed in Phase 1C.
- Finding 3 on the hosted Auth version.
- `kill -9` during `auth-apply`: it cannot be caught and may leave the private temporary directory (mode 700).

## Reproduce

Docker running, `node_modules` installed, no `.env` file needed.

```sh
npx tsc --noEmit; npm run lint; npm test
npm run test:db
npm run test:integration           # rebuilds the disposable stacks a and b
npm run test:security -- --env b
```

Browser suite: `docs/platform/access-deployment.md`, "Local testing". This run used origins 3311 and 3312, with 3211 as Stock's address, because 3201 and 3202 were in use by other work.

## Cleanup

- The two disposable stacks `rhino-access-local-a` and `-b` were stopped before this work and are stopped again. They were rebuilt: their volumes hold only synthetic accounts.
- Throwaway containers, builds, servers, passwords and temporary directories of this work are removed. The tests now remove their own temporary files.
- All 64 containers that existed before are still there, unchanged. Stacks that other work started meanwhile were left alone. Docker was off before and stays on, because that work uses it.
- Sibling repositories were only read.

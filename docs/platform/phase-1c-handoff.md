# Phase 1C hand-off: Access's provisioning contract

What rhino-stock and brilliant-platform-database need from Access to install into one customer database and share one migration ledger. It replaces reading SQL out of Access's shell scripts, which is no longer possible: no script contains the definition.

## 1. The contract

Access's manifest, `supabase/module.json`, has this top-level property:

```json
"provisioningLedger": {
  "version": 1,
  "file": "provisioning/platform-migrations.sql",
  "table": "private.platform_migrations"
}
```

| | |
|---|---|
| Canonical file | `supabase/provisioning/platform-migrations.sql` |
| Contract version | `1` (a JSON number) |
| SHA-256 of the file | `f70058152bc900c52ec043e46f964b6866b2cd128d00554ef20c47fd1b8cce7b` |
| Table | `private.platform_migrations` |

It is an **additive** extension: every other manifest property and its meaning is unchanged, and `schemaVersion` stays `1`. A manifest without `provisioningLedger` is an Access release from before this contract (`3f107aa` and earlier).

The statements in the file are byte-identical to the ones Access released in `3f107aa`. Only a comment header was added. Databases provisioned earlier need no change.

## 2. Path resolution

`file` is relative to **the directory that contains `module.json`** (`supabase/`), not to the repository root. Resolve it like this, and refuse anything else:

- a relative path of names that start with a letter, digit or underscore, separated by `/`, ending in `.sql` (so no absolute path, no `.` or `..` segment, no backslash, no URL)
- a regular file inside the manifest's directory, not reached through a symbolic link
- not empty

## 3. What a consumer checks before running it

1. `version` is exactly `1`. Refuse any other value: a change to the table or its meaning is a new version.
2. `table` is exactly `private.platform_migrations`.
3. The path rules above.
4. The file's checksum, if the consumer pins its inputs.

Never fall back to an installation without the ledger when a check fails. Omitting the ledger is a separate, explicit choice (§7).

Access makes the same checks with `scripts/db/ledger-contract.mjs`, and also refuses transaction control, psql commands, or any table but this one in the file. Consumers may run it (`check` prints the contract and checksum as JSON, `sql` prints the checked SQL), but the contract is the manifest and the file, not that script.

## 4. Transaction ownership

The file is a fragment. It contains no `BEGIN`, `COMMIT`, psql command, URL or credential. **The caller owns the transaction** and runs it as the database owner (`postgres`). Two uses are valid:

- in a transaction of its own (Access: `psql -1`)
- at the start of the transaction that installs the Access baseline (the platform)

It is idempotent: running it again changes no record and re-applies the same privileges.

It also runs `REVOKE ALL ON SCHEMA private` for `PUBLIC`, `anon`, `authenticated` and `service_role`. That is the rule in every Access installation. **Never run it against the existing Rhino project**, which has no ledger ([production compatibility](production-compatibility.md)).

## 5. The table and the records

| Column | Type | Meaning |
|---|---|---|
| `module` | `text`, not null | the module's key: `access`, `stock`, … |
| `version` | `text`, not null | the file's version inside that module |
| `name` | `text`, not null | the file name without its directory |
| `checksum` | `text`, not null | lowercase hex SHA-256 of the file's bytes as stored, never normalized |
| `applied_at` | `timestamptz`, not null, default `now()` | |

Primary key `(module, version)`. No privilege for `PUBLIC`, `anon`, `authenticated` or `service_role`, on the table or on the schema `private`.

Recording rules:

- A file and its record are written in **one transaction**. If either fails, neither stays.
- Plain `INSERT`. An existing record is a conflict, never something to overwrite.
- A module writes only its own rows and never changes another module's.
- An applied file never changes. A different checksum for a recorded version is refused.
- The ledger file itself is **not a migration**. It is not in `install-plan.sh` and never recorded.

| Module key | Version | Written by |
|---|---|---|
| `access` | `20261220002000` (the baseline, under its cut-off), then each later migration's version | Access's provisioners, the platform |
| `stock` | its cut-off, `product-source`, `registration`, then each later migration's version | Stock's installer, the platform |
| `registration:<file>`, `profile:<name>` | `current` (checksum and time refreshed when run again) | `access-db.sh` / `access-hosted.sh` `register` |

The last kind is the only one whose record is updated. The platform refuses unknown modules, so do not use `register` on a database the platform manages.

## 6. Order

1. Check the contract (§3). Nothing has changed yet.
2. Refuse a database that has tables in `public` or `private` but no ledger.
3. Run the ledger file, if the table does not exist.
4. Every line of `scripts/db/install-plan.sh` (`<module>|<version>|<path>`), oldest first, each with its record: the baseline, then later migrations.
5. `private.access_set_app_url('access', <url>)`.
6. Other modules (Stock), each file with its records in the same transaction.

## 7. Installations without the ledger

`scripts/db/emit-install.sh` still prints the baseline and later migrations as one stream **without** the ledger, byte for byte as before. That is a valid Access installation (Stock then keeps only its own ledger), but Access's provisioners and the platform do not manage it. Choose it explicitly, as Stock's `ACCESS_LEDGER=off` does.

## 8. What each consumer must change

**Both changes have landed (checked 2026-12-26).** brilliant-platform-database reads the contract since `d1df2de` and pins rhino-access `f1372c2`, ledger file sha256 included, in `development.lock.json` and `release.lock.json` (merged in `7a588d0`). rhino-stock's harness reads it through `tests/standalone/access-contract.mjs` since `b54a26c`. The rest of this section records what each needed.

This work modified neither repository. Both changes below were tested in copies outside them, made from Stock `c347c1c` and Platform `6d8042a` (see `PHASE-1A-VERIFICATION.md`, §11).

### brilliant-platform-database

At `6d8042a`, `src/migrations.ts` (`ledger`) matches a heredoc in `scripts/db/access-db.sh` and fails with `Access ledger contract changed`.

```ts
// src/registry.ts — type Access
provisioningLedger: { version: number; file: string; table: string };

// src/registry.ts — load(), instead of: if (id === "access") accessInputs.forEach(add);
if (id === "access") {
  accessInputs.forEach(add);
  const ledger = (m as Access).provisioningLedger;
  check(
    ledger?.version === 1 && ledger.table === "private.platform_migrations",
    "Unsupported Access provisioning ledger contract",
  );
  add(prefix + ledger.file); // add() already refuses unsafe, linked, missing and empty paths
}

// src/migrations.ts
function ledger(r: Registry) {
  return fragment(r.access.contents["supabase/" + r.a.provisioningLedger.file]);
}
```

Then:

1. Remove `scripts/db/access-db.sh` from `accessInputs`: nothing else reads it.
2. Review the source differences and run `node scripts/pin.ts development`. The lock then covers the ledger file. The current lock also predates Stock `c347c1c`.
3. Run `npm run test:all` and `npm run test:clean:live`.

### rhino-stock

rhino-stock adopted its own reader of this contract, `tests/standalone/access-contract.mjs` (merged in `b54a26c`), so the change below was not needed. It was the smallest equivalent, against `c347c1c`.

Only the test harness, `tests/standalone/env.sh` (`install_access`), is affected. The installer `scripts/stock-db.sh` works unchanged: it only asks whether the table exists. At `c347c1c` the harness finds no SQL in `access-db.sh` and **silently installs without the ledger**. Replace the `sed` extraction and the `if [ -z "$ledger" ] …` block, up to and including `q -o /dev/null <<<"$ledger"`, with:

```sh
  # Access publishes its ledger in its manifest (provisioningLedger, version 1:
  # docs/platform/phase-1c-handoff.md in rhino-access). No usable contract is
  # an error, never a silent install without the ledger.
  if [ "${ACCESS_LEDGER:-on}" = off ]; then
    say "installing Access without its provisioning ledger: its plan as one stream (emit-install.sh)"
    bash "$ACCESS_REPO/scripts/db/emit-install.sh" | q -o /dev/null
    return
  fi
  local ledger_file
  ledger_file="$(node -e '
    const fs = require("fs"), path = require("path");
    const dir = fs.realpathSync(process.argv[1]);
    const ledger = JSON.parse(fs.readFileSync(path.join(dir, "module.json"), "utf8")).provisioningLedger;
    if (ledger?.version !== 1 || ledger.table !== "private.platform_migrations") throw new Error("unsupported contract");
    const file = path.join(dir, ledger.file);
    if (!file.startsWith(dir + path.sep) || fs.realpathSync(file) !== file) throw new Error("unsafe path");
    if (!fs.readFileSync(file, "utf8").trim()) throw new Error("empty file");
    console.log(file);
  ' "$ACCESS_REPO/supabase" 2>/dev/null)" \
    || die "$ACCESS_REPO/supabase/module.json has no usable provisioningLedger contract (version 1)"
  q -1 -o /dev/null -f "$ledger_file"
```

The loop over `install-plan.sh` that follows stays as it is.

## 9. Files a standalone distribution needs

`bash scripts/db/distribution.sh` prints the list. `bash scripts/db/distribution.sh <empty directory>` copies the files there. Nothing else from this repository is needed to provision a customer database. The list follows `module.json` and the install plan, so later migrations are included without editing it.

| Files | For |
|---|---|
| `supabase/module.json` | the manifest |
| `supabase/provisioning/platform-migrations.sql` | the ledger |
| `supabase/baseline/access.sql`, `supabase/migrations/20261221000000_access_module_registry.sql` and every later migration | the install plan |
| `scripts/db/install-plan.sh`, `emit-install.sh`, `ledger-contract.mjs`, `distribution.sh`, `lib/install.sh` | plan, contract and install logic |
| `scripts/db/access-hosted.sh`, `auth-config.mjs`, `protected-projects`; `supabase/auth-templates/*.html`, `subjects.json` | hosted projects |
| `scripts/db/access-db.sh`, `tests/schema-snapshot.sql`, `tests/fixtures/modules/demo.sql` | local disposable stacks |
| `tests/security.sql`, `tests/baseline.sql`, `tests/first-admin.sql` | `verify` and the checks consumers run |
| `supabase/registrations/rhino.sql` | the manifest's `rhino` profile; local use only, refused for customer projects |
| `tests/fixtures/installations/example.json` | installation file template |

A copy has no `supabase/.temp/project-ref`, so the "linked project" guard has nothing to compare. The `protected-projects` guard, which names the shared Rhino project, travels with it.

`npm run test:integration` installs local environment b from such a copy, through `access-hosted.sh`, and compares the result with environment a.

## 10. Changing the contract

- Never edit the ledger file in place. `npm test` fails when its checksum is not the one in §1.
- A comment-only change keeps version 1, but consumers that pin the file must repin.
- Any change to the table, its privileges or its meaning needs a new `version`, a way to upgrade existing ledgers, and support in every consumer first.
- The manifest path may move within `supabase/`. Consumers read `file`; they do not hard-code it.

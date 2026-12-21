#!/usr/bin/env bash
# The provisioning ledger against a real PostgreSQL: runs the shared installer
# (scripts/db/lib/install.sh), from clean distribution copies, against
# databases in one throwaway container with no network and a name of its own.
# It never reaches a Supabase stack or project. Part of npm run test:db.
set -euo pipefail
cd "$(dirname "$0")/.."
export LC_ALL=C

work=$(mktemp -d)
container="rhino-access-ledger-test-$$-$(openssl rand -hex 4)"
trap 'status=$?; docker rm -fv "$container" >/dev/null 2>&1 || true; rm -rf "$work"; exit $status' EXIT

fail() { printf 'FAILED: %s\n' "$*" >&2; exit 1; }
section() { printf '\n== %s\n' "$1"; }
same() { [ "$2" = "$3" ] || fail "$1"$'\n'"expected: $2"$'\n'"actual:   $3"; }

docker run -d --rm --name "$container" --network none --user postgres --entrypoint bash \
  public.ecr.aws/supabase/postgres:17.6.1.156 -ec '
    export PGDATA=/tmp/ledger-db
    initdb -A trust --no-locale -E UTF8 >/dev/null
    exec postgres -k /tmp -c listen_addresses= -c logging_collector=off' >/dev/null

psql_in() { # psql_in <database> [psql args]
  local db=$1; shift
  docker exec -i -e PGHOST=/tmp -e PGOPTIONS='-c client_min_messages=warning' "$container" \
    psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"
}
for _ in $(seq 60); do psql_in postgres -c 'SELECT 1' >/dev/null 2>&1 && break; sleep 0.5; done
psql_in postgres -c 'CREATE DATABASE auth_template'
psql_in auth_template -o /dev/null < tests/legacy.sql   # the Auth stand-in only
fresh_db() { psql_in postgres -c "CREATE DATABASE $1 TEMPLATE auth_template"; }

# installer <distribution> <database> <function> [args]: one function of the
# shared installer, in its own process with the runners' shell options.
cat > "$work/installer.sh" <<'DRIVER'
set -euo pipefail
cd "$1"; target_label=$2 database=$2; shift 2
die() { printf 'installer: %s\n' "$*" >&2; exit 1; }
note() { printf '%s\n' "$*" >&2; }
sql() {
  docker exec -i -e PGHOST=/tmp -e PGOPTIONS='-c client_min_messages=warning' "$CONTAINER" \
    psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$database" "$@"
}
. scripts/db/lib/install.sh
"$@"
DRIVER
installer() { CONTAINER=$container bash "$work/installer.sh" "$@" > "$work/log" 2>&1; }
accepted() { installer "$@" || { cat "$work/log" >&2; fail "expected to succeed: ${*:2}"; }; }
refused() { # refused <message> <installer args>
  local message=$1; shift
  ! installer "$@" || { cat "$work/log" >&2; fail "expected to be refused ($message): ${*:2}"; }
  grep -qF -- "$message" "$work/log" || { cat "$work/log" >&2; fail "no message '$message'"; }
}
distribution() { mkdir "$work/$1"; bash scripts/db/distribution.sh "$work/$1"; }
url=http://localhost:3000

# Every ledger row, applied_at included, in a fixed order.
rows() { psql_in "$1" -At -c "SELECT p FROM private.platform_migrations p WHERE ${2:-true} ORDER BY module, version"; }
# The ledger's definition: columns, constraints, indexes, owner, privileges
# (table and schema), row security, comment.
definition() {
  psql_in "$1" -At <<'SQL'
SELECT 'column ' || attname || ' ' || format_type(atttypid, atttypmod) || CASE WHEN attnotnull THEN ' not null' ELSE '' END
  || COALESCE(' default ' || pg_get_expr(d.adbin, d.adrelid), '')
FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE attrelid = 'private.platform_migrations'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum;
SELECT 'constraint ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint
WHERE conrelid = 'private.platform_migrations'::regclass AND contype <> 'n' ORDER BY conname;
SELECT 'index ' || indexdef FROM pg_indexes WHERE schemaname = 'private' AND tablename = 'platform_migrations' ORDER BY indexdef;
SELECT 'table owner=' || pg_get_userbyid(relowner) || ' rls=' || relrowsecurity || ' comment=' || obj_description(oid, 'pg_class')
FROM pg_class WHERE oid = 'private.platform_migrations'::regclass;
SELECT 'privilege ' || r || ' table=' || has_table_privilege(r, 'private.platform_migrations', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  || ' schema=' || has_schema_privilege(r, 'private', 'USAGE, CREATE')
FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'public']) r;
SQL
}
version_1='column module text not null
column version text not null
column name text not null
column checksum text not null
column applied_at timestamp with time zone not null default now()
constraint platform_migrations_pkey PRIMARY KEY (module, version)
index CREATE UNIQUE INDEX platform_migrations_pkey ON private.platform_migrations USING btree (module, version)
table owner=postgres rls=false comment=Provisioning ledger: which module files were applied, with their sha256. Written only by the provisioner.
privilege anon table=false schema=false
privilege authenticated table=false schema=false
privilege service_role table=false schema=false
privilege public table=false schema=false'
canonical() { { echo 'BEGIN;'; cat supabase/provisioning/platform-migrations.sql; echo 'COMMIT;'; } | psql_in "$1" -o /dev/null; }
expected_access_rows() { # from the install plan and the files themselves
  bash scripts/db/install-plan.sh | while IFS='|' read -r module version path; do
    printf '%s|%s|%s|%s\n' "$module" "$version" "$(basename "$path")" "$(shasum -a 256 "$path" | cut -d' ' -f1)"
  done
}
access_rows() { psql_in "$1" -At -c "SELECT module, version, name, checksum FROM private.platform_migrations WHERE module = 'access' ORDER BY version"; }

distribution dist

section 'Empty database: ledger, Access and its records'
fresh_db empty
accepted "$work/dist" empty install_access "$url"
same 'ledger definition' "$version_1" "$(definition empty)"
same 'Access records' "$(expected_access_rows)" "$(access_rows empty)"
same 'only Access is recorded' "$(rows empty)" "$(rows empty "module = 'access'")"
psql_in empty -o /dev/null < tests/baseline.sql    # exactly Access's objects and registry
psql_in empty -o /dev/null < tests/security.sql
same 'no Stock object, permission or application' 0 "$(psql_in empty -At -c "
  SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public', 'private') AND c.relname LIKE '%stock%')
       + (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public', 'private') AND p.proname LIKE '%stock%')
       + (SELECT count(*) FROM public.permissions WHERE app = 'stock') + (SELECT count(*) FROM public.connected_apps WHERE key = 'stock')")"
echo 'Installed from a clean distribution; no Stock object.'

section 'Repeated initialization and provisioning keep every record'
# What Stock's installer and another module record, as they record it.
psql_in empty -o /dev/null <<'SQL'
INSERT INTO private.platform_migrations (module, version, name, checksum, applied_at) VALUES
  ('stock', '20261220000001', 'stock.sql', repeat('a', 64), '2026-01-02 03:04:05+00'),
  ('stock', 'product-source', 'standalone.sql', repeat('b', 64), '2026-01-02 03:04:05+00'),
  ('stock', 'registration', 'register.sql', repeat('c', 64), '2026-01-02 03:04:05+00'),
  ('other_module', '20270101000000', 'other.sql', repeat('d', 64), '2026-02-03 04:05:06+00'),
  ('registration:demo', 'current', 'demo.sql', repeat('e', 64), '2026-02-03 04:05:06+00');
SQL
before=$(rows empty)
canonical empty; canonical empty
same 'records after running the ledger SQL again' "$before" "$(rows empty)"
same 'definition after running the ledger SQL again' "$version_1" "$(definition empty)"
accepted "$work/dist" empty install_access "$url"
grep -q 'up to date' "$work/log" || fail 'a repeated installation was not reported as up to date'
accepted "$work/dist" empty require_installed
same 'records after provisioning again' "$before" "$(rows empty)"
echo "$(printf '%s\n' "$before" | wc -l | tr -d ' ') records of 4 modules unchanged, applied_at included."

section 'A ledger-aware installation from an earlier release is upgraded'
# As an earlier release left it: ledger and baseline, with Stock on top.
fresh_db earlier
canonical earlier
IFS='|' read -r module version name sum < <(expected_access_rows)
awk -v row="INSERT INTO private.platform_migrations (module, version, name, checksum) VALUES ('$module', '$version', '$name', '$sum');" \
  '$0 == "COMMIT;" { print row } { print }' supabase/baseline/access.sql | psql_in earlier -o /dev/null
psql_in earlier -c "INSERT INTO private.platform_migrations (module, version, name, checksum) VALUES ('stock', '20261220000001', 'stock.sql', repeat('a', 64))"
before=$(rows earlier)
refused 'has pending Access migrations' "$work/dist" earlier require_installed
accepted "$work/dist" earlier install_access "$url"
same 'the earlier records' "$before" "$(rows earlier "(module, version) IN (('access', '$version'), ('stock', '20261220000001'))")"
same 'the Access records' "$(expected_access_rows)" "$(access_rows earlier)"
echo 'Pending migrations applied; earlier Access and Stock records unchanged.'

section 'A failed migration leaves neither its changes nor its record'
distribution failing
late=20991231000000
printf 'BEGIN;\nCREATE TABLE private.half_done (id int);\nSELECT 1 / 0;\nCOMMIT;\n' > "$work/failing/supabase/migrations/${late}_fails.sql"
before=$(rows empty)
refused 'division by zero' "$work/failing" empty install_access "$url"
same 'records after a failed migration' "$before" "$(rows empty)"
same 'objects after a failed migration' t "$(psql_in empty -At -c "SELECT to_regclass('private.half_done') IS NULL")"
# The reverse: the record cannot be written, so the migration is undone.
printf "BEGIN;\nCREATE TABLE private.half_done (id int);\nINSERT INTO private.platform_migrations (module, version, name, checksum) VALUES ('access', '$late', 'x', 'x');\nCOMMIT;\n" \
  > "$work/failing/supabase/migrations/${late}_fails.sql"
refused 'duplicate key' "$work/failing" empty install_access "$url"
same 'records after a failed record' "$before" "$(rows empty)"
same 'objects after a failed record' t "$(psql_in empty -At -c "SELECT to_regclass('private.half_done') IS NULL")"
# Fixed, it applies, with its record.
printf 'BEGIN;\nCREATE TABLE private.half_done (id int);\nCOMMIT;\n' > "$work/failing/supabase/migrations/${late}_fails.sql"
accepted "$work/failing" empty install_access "$url"
same 'the new record' "$late" "$(psql_in empty -At -c "SELECT max(version) FROM private.platform_migrations WHERE module = 'access'")"
same 'the other records' "$before" "$(rows empty "version <> '$late'")"
# The ledger's own SQL is one transaction too.
distribution broken_sql
echo 'SELECT 1 / 0;' >> "$work/broken_sql/supabase/provisioning/platform-migrations.sql"
fresh_db half_ledger
refused 'division by zero' "$work/broken_sql" half_ledger install_access "$url"
same 'nothing is left of a failed initialization' t "$(psql_in half_ledger -At -c "SELECT to_regnamespace('private') IS NULL")"
echo 'Rolled back in both directions; the corrected migration then applied.'

section 'Changed, unknown and unrecorded history is refused'
distribution edited
echo '-- edited' >> "$work/edited/supabase/baseline/access.sql"
fresh_db history
accepted "$work/dist" history install_access "$url"
before=$(rows history)
for check in "install_access $url" require_installed 'register_target tests/fixtures/modules/demo.sql'; do
  # shellcheck disable=SC2086 # a function and its argument
  refused 'changed after it was applied' "$work/edited" history $check
done
psql_in history -c "INSERT INTO private.platform_migrations (module, version, name, checksum) VALUES ('access', '20270101000000', 'gone.sql', repeat('0', 64))"
for check in "install_access $url" require_installed; do
  # shellcheck disable=SC2086
  refused 'not in the install plan' "$work/dist" history $check
done
same 'records after the refusals' "$before" "$(rows history "version <> '20270101000000'")"
fresh_db unmanaged
psql_in unmanaged -c 'CREATE TABLE public.customer_data (id int)'
refused 'there is no provisioning ledger' "$work/dist" unmanaged install_access "$url"
same 'no ledger was added' t "$(psql_in unmanaged -At -c "SELECT to_regnamespace('private') IS NULL")"
echo 'Refused, nothing changed.'

section 'An unusable contract is refused before any change'
fresh_db untouched
broken() { # broken <message> <javascript that edits the contract c>
  rm -rf "$work/broken"; distribution broken
  (cd "$work/broken/supabase" && node -e "
    const fs = require('fs'), m = JSON.parse(fs.readFileSync('module.json', 'utf8')), c = m.provisioningLedger;
    $2; fs.writeFileSync('module.json', JSON.stringify(m))")
  refused "$1" "$work/broken" untouched install_access "$url"
  grep -q 'Nothing was changed' "$work/log" || fail 'the refusal does not say that nothing changed'
}
broken 'missing ledger file' "fs.rmSync(c.file)"
broken 'is empty' "fs.writeFileSync(c.file, '')"
broken 'unsupported provisioningLedger version 2' 'c.version = 2'
broken 'unsafe provisioningLedger file' "c.file = '../tests/security.sql'"
broken 'expected private.platform_migrations' "c.table = 'public.platform_migrations'"
broken 'no provisioningLedger contract' 'delete m.provisioningLedger'
same 'the database is still empty' 0 "$(psql_in untouched -At -c "SELECT count(*) FROM pg_namespace WHERE nspname = 'private'")"
# An installed database is not touched either.
refused 'no provisioningLedger contract' "$work/broken" earlier install_access "$url"
echo 'Six broken contracts refused.'

section 'An installation that omits the ledger stays valid'
fresh_db without_ledger
bash "$work/dist/scripts/db/emit-install.sh" | psql_in without_ledger -o /dev/null
same 'no ledger' t "$(psql_in without_ledger -At -c "SELECT to_regclass('private.platform_migrations') IS NULL")"
psql_in without_ledger -o /dev/null < tests/baseline.sql
psql_in without_ledger -o /dev/null < tests/security.sql
psql_in without_ledger -At < tests/schema-snapshot.sql > "$work/without"
fresh_db with_ledger
accepted "$work/dist" with_ledger install_access "$url"
psql_in with_ledger -c "SELECT private.access_set_app_url('access', NULL)" -o /dev/null
psql_in with_ledger -At < tests/schema-snapshot.sql > "$work/with"
difference=$(diff "$work/without" "$work/with" | grep '^[<>]' | grep -v 'platform_migrations' || true)
same 'the two installations differ only in the ledger' '' "$difference"
echo 'Same schema, only without the ledger.'

printf '\nAll provisioning ledger checks passed.\n'

#!/usr/bin/env bash
# Runs INSIDE the disposable, network-isolated container started by
# tests/database.sh, in a directory holding the bundle it prepared. Never run
# it against a real database: it creates and drops databases freely.
set -euo pipefail
export LC_ALL=C PGHOST=/tmp PGDATA=/tmp/suite-db PGOPTIONS='-c client_min_messages=warning'
initdb -A trust --no-locale -E UTF8 >/dev/null
pg_ctl -o "-k /tmp" -l /tmp/pg.log -w start >/dev/null

# Statements' result rows are discarded; \echo lines and errors still show.
run() { psql -X -q -v ON_ERROR_STOP=1 -o /dev/null "$@"; }
query() { psql -X -q -v ON_ERROR_STOP=1 -At "$@"; }
section() { printf '\n== %s\n' "$1"; }
# A database with the Auth stand-in and nothing else.
fresh_db() { run -d postgres -c "CREATE DATABASE $1 TEMPLATE auth_template"; }
snapshot() { query -d "$1" -f schema-snapshot.sql > "$2"; }
legacy_grants() {
  # What older Supabase projects did for objects created by the owner. Global
  # (every schema), and for tables, sequences and functions alike.
  run -d "$1" -c 'ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO anon, authenticated, service_role' \
    -c 'ALTER DEFAULT PRIVILEGES GRANT ALL ON SEQUENCES TO anon, authenticated, service_role' \
    -c 'ALTER DEFAULT PRIVILEGES GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role'
}
registry() {
  query -d "$1" -c "SELECT p.app || '.' || p.action || COALESCE('.' || p.resource, '') || E'\t' || r.name
    FROM public.role_permissions rp JOIN public.roles r ON r.id = rp.role_id
    JOIN public.permissions p ON p.id = rp.permission_id" | sort
}

run -d postgres -c 'CREATE DATABASE auth_template'
run -d auth_template -f legacy.sql

# 1. Historical replay (Path B history), unchanged from before Phase 1A.
section 'Historical replay, restricted default grants'
fresh_db historical
run -d historical -f historical.sql -f access.sql -f duplicate-permissions.sql \
  -f reconcile.sql -f permission-keys.sql

section 'Historical replay, legacy default grants'
fresh_db historical_legacy
legacy_grants historical_legacy
run -d historical_legacy -f historical.sql -f access.sql

# 2. Clean installation (Path A).
section 'Clean installation, restricted default grants'
fresh_db clean
run -d clean -f install.sql
run -d clean -f baseline.sql -f security.sql -f first-admin.sql
run -d clean -f registration.sql

section 'Clean installation with the Rhino profile, restricted default grants'
fresh_db clean_rhino
run -d clean_rhino -f install.sql -f security.sql -f rhino.sql -f security.sql -f access.sql

section 'Clean installation with the Rhino profile, legacy default grants'
fresh_db clean_legacy
legacy_grants clean_legacy
run -d clean_legacy -f install.sql -f security.sql \
  -f rhino.sql -f security.sql -f first-admin.sql -f access.sql

# 3. Repeatable installation: two builds are identical, with and without the
# Rhino profile, and re-running the profile changes nothing.
section 'Rebuild determinism'
for db in core_a core_b rhino_a rhino_b; do fresh_db "$db"; run -d "$db" -f install.sql; done
run -d rhino_a -f rhino.sql; run -d rhino_b -f rhino.sql
snapshot core_a /tmp/core_a; snapshot core_b /tmp/core_b
snapshot rhino_a /tmp/rhino_a; snapshot rhino_b /tmp/rhino_b
diff /tmp/core_a /tmp/core_b
diff /tmp/rhino_a /tmp/rhino_b
run -d rhino_b -f rhino.sql; snapshot rhino_b /tmp/rhino_b2
diff /tmp/rhino_a /tmp/rhino_b2
# An installation is refused on a database that already has Access.
if run -d core_a -f install.sql >/tmp/second-install.log 2>&1; then
  echo 'A second installation over an existing one was accepted'; exit 1
fi
grep -q 'already' /tmp/second-install.log
snapshot core_a /tmp/core_a2; diff /tmp/core_a /tmp/core_a2
echo "Identical snapshots: core $(wc -l < /tmp/core_a) lines, Rhino profile $(wc -l < /tmp/rhino_a) lines; second install refused, nothing changed."

# 4. Drift guard: history and the clean baseline describe the same Access.
section 'Schema equivalence: historical replay vs clean baseline + Rhino profile'
fresh_db eq_historical
run -d eq_historical -f historical.sql
snapshot eq_historical /tmp/h; cp /tmp/rhino_a /tmp/b
{ comm -23 /tmp/h /tmp/b | sed 's/^/historical\t/'; comm -13 /tmp/h /tmp/b | sed 's/^/baseline\t/'; } > /tmp/differences
awk -F'\t' '
  NR == FNR { if ($0 ~ /^#/ || $0 ~ /^[[:space:]]*$/) next; n++; side[n] = $1; re[n] = $2; next }
  { s = $1; line = substr($0, length(s) + 2); ok = 0
    for (i = 1; i <= n; i++) if ((side[i] == s || side[i] == "both") && line ~ re[i]) { used[i]++; ok = 1; break }
    if (ok) allowed++; else { print "Unexpected difference (" s " only): " line; bad = 1 } }
  END { for (i = 1; i <= n; i++) if (!used[i]) { print "Stale allowlist entry: " side[i] " " re[i]; bad = 1 }
        printf "%d facts compared, %d reviewed differences, %d allowlist entries.\n", total, allowed, n
        exit bad }' total="$(cat /tmp/h /tmp/b | sort -u | wc -l)" schema-equivalence.allow /tmp/differences

# 5. Registry: production's grants (read-only catalog export, 2026-12-19) are
# reproduced by the clean baseline plus the Rhino profile plus the changes
# Stock and Plan made themselves, and Stock's registration is idempotent and
# non-destructive on the historical (production-shaped) side.
section 'Registry compatibility with production'
for db in rhino_a eq_historical; do
  run -d "$db" -f fixtures/modules/stock.sql -f fixtures/modules/plan-task-grants.sql
  registry "$db" > "/tmp/registry_$db"
  diff fixtures/rhino-registry.expected.tsv "/tmp/registry_$db"
done
snapshot eq_historical /tmp/h_stock
run -d eq_historical -f fixtures/modules/stock.sql
snapshot eq_historical /tmp/h_stock2
diff /tmp/h_stock /tmp/h_stock2
echo "Both paths: $(wc -l < /tmp/registry_rhino_a) grants equal to production; repeated Stock registration changed nothing."

pg_ctl -w stop >/dev/null
printf '\nAll database suites passed.\n'

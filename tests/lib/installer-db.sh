# Harness of the suites that run the shared installer (scripts/db/lib/install.sh),
# from clean distribution copies, against databases in one throwaway
# container with no network and a name of its own. Sourced from the repository
# root with `set -euo pipefail`; removes its container and files on exit.
work=$(mktemp -d)
container="rhino-access-installer-test-$$-$(openssl rand -hex 4)"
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

# Every ledger row, applied_at included, in a fixed order.
rows() { psql_in "$1" -At -c "SELECT p FROM private.platform_migrations p WHERE ${2:-true} ORDER BY module, version"; }

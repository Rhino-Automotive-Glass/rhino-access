#!/usr/bin/env bash
# Disposable local Access environments (Supabase CLI stacks) for development
# and integration tests. Two environments exist, "a" and "b", each a separate
# Supabase project with its own database, Auth, signing keys and JWT secret.
#
#   access-db.sh <command> [--env a|b] [options]
#
#   start        Create the environment's config (once) and start its stack.
#                Auth's Site URL and allowed callback are --access-url (default
#                ACCESS_APP_URL, else http://localhost:3000); --stock-url URL
#                (or ACCESS_STOCK_URL) also allows that Stock's callback.
#                Both must be http://localhost:<port>. A restart keeps data.
#   stop         Stop the stack and keep its data.
#   status       Show whether it runs and what the ledger holds.
#   provision    Install Access (baseline + later migrations), idempotently.
#                --access-url URL sets Access's own launcher URL (default:
#                ACCESS_APP_URL, else http://localhost:3000).
#   register     Apply a registration: a profile name (rhino) or a .sql file.
#   seed-test    Synthetic test data: the demo module and test accounts.
#   auth-user    Create a confirmed Auth user through the Auth Admin API:
#                --email E [--password P]. Prints its id.
#   first-admin  Make an existing Auth user the first administrator:
#                --email E --user-id ID. Refused once any admin exists.
#   activate     Show a registered app in the launcher: <app> [--url URL].
#   deactivate   Hide a registered app from the launcher: <app>.
#   security     Run the security invariants (read-only).
#   verify       Ledger integrity, then the security invariants.
#   snapshot     Print the schema and registry snapshot.
#   rebuild      Destroy this environment's data and provision it again.
#   psql         Open psql in the environment's database container.
#   env          Print the environment's app identity, API URL and keys as
#                shell exports (eval "$(... env)" && npm run dev).
#   integration  Rebuild a and b, then run tests/integration against them.
#
# It never takes a database URL: every statement goes through `docker exec`
# into the container that `supabase start` created for this environment, and
# only after the container's project label, workdir label, port and database
# marker all match. It cannot reach the shared Supabase project.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"

die() { printf 'access-db: %s\n' "$*" >&2; exit 1; }
note() { printf '%s\n' "$*" >&2; }
# shellcheck source=lib/install.sh
. scripts/db/lib/install.sh

command=${1:-}
[ -n "$command" ] || { sed -n '2,36p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
shift

env_name=${ACCESS_ENV:-a}
access_url=${ACCESS_APP_URL:-http://localhost:3000}
stock_url=${ACCESS_STOCK_URL:-}
email='' user_id='' password='' target='' app_url=''
while [ $# -gt 0 ]; do
  case $1 in
    --env) env_name=${2:?--env needs a value}; shift 2 ;;
    --access-url) access_url=${2:?--access-url needs a value}; shift 2 ;;
    --stock-url) stock_url=${2:?--stock-url needs a value}; shift 2 ;;
    --email) email=${2:?--email needs a value}; shift 2 ;;
    --user-id) user_id=${2:?--user-id needs a value}; shift 2 ;;
    --password) password=${2:?--password needs a value}; shift 2 ;;
    --url) app_url=${2:?--url needs a value}; shift 2 ;;
    -*) die "Unknown option $1" ;;
    *) [ -z "$target" ] || die "Unexpected argument $1"; target=$1; shift ;;
  esac
done

configure_env() {
  env_name=$1
  case $env_name in
    a) base=573 ;;
    b) base=574 ;;
    *) die "Unknown environment '$env_name'. Only the disposable environments a and b exist." ;;
  esac
  project="rhino-access-local-$env_name"
  workdir="$ROOT/.supabase-local/$env_name"
  container="supabase_db_$project"
  target_label=$project
  marker="rhino-access disposable local environment $project"
  api_port=${base}21 db_port=${base}22 shadow_port=${base}20 studio_port=${base}23
  mail_port=${base}24 analytics_port=${base}27 pooler_port=${base}29 inspector_port=${base}83
}
configure_env "$env_name"

# ---------------------------------------------------------------- stack ---

# A disposable stack only ever trusts loopback app origins.
local_origin() {
  [[ $1 =~ ^http://localhost:[1-9][0-9]{0,4}$ ]] || die "$2 must be http://localhost:<port> for a disposable stack, not '$1'"
}

write_config() {
  local_origin "$access_url" 'Access URL'
  local redirects="\"$access_url/auth/callback\""
  if [ -n "$stock_url" ]; then
    local_origin "$stock_url" 'Stock URL'
    [ "$stock_url" != "$access_url" ] || die 'Stock URL must differ from the Access URL'
    redirects="$redirects, \"$stock_url/auth/callback\""
  fi
  mkdir -p "$workdir/supabase"
  chmod 700 "$ROOT/.supabase-local" "$workdir"
  # Per-environment secrets, generated once, never committed (.gitignore).
  if [ ! -s "$workdir/supabase/signing_keys.json" ]; then
    (cd "$workdir" && supabase gen signing-key --algorithm ES256 2>/dev/null) \
      | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const k=JSON.parse(s);if(k.kty!=="EC")throw new Error("unexpected key");process.stdout.write(JSON.stringify([k]))})' \
      > "$workdir/supabase/signing_keys.json"
    chmod 600 "$workdir/supabase/signing_keys.json"
  fi
  if [ ! -s "$workdir/jwt_secret" ]; then
    openssl rand -hex 32 > "$workdir/jwt_secret"
    chmod 600 "$workdir/jwt_secret"
  fi
  cat > "$workdir/supabase/config.toml" <<TOML
# Generated by scripts/db/access-db.sh for the disposable environment
# "$env_name". Do not edit: it is rewritten on every start.
project_id = "$project"

[api]
enabled = true
port = $api_port
schemas = ["public"]
extra_search_path = ["public", "extensions"]
max_rows = 1000

[db]
port = $db_port
shadow_port = $shadow_port
major_version = 17

[db.pooler]
enabled = false
port = $pooler_port

[db.migrations]
enabled = false

[db.seed]
enabled = false

[realtime]
enabled = false

[studio]
enabled = false
port = $studio_port

[local_smtp]
enabled = true
port = $mail_port

[storage]
enabled = false

[edge_runtime]
enabled = false
inspector_port = $inspector_port

[analytics]
enabled = false
port = $analytics_port

[auth]
enabled = true
site_url = "$access_url"
additional_redirect_urls = [$redirects]
jwt_expiry = 3600
jwt_secret = "$(cat "$workdir/jwt_secret")"
signing_keys_path = "./signing_keys.json"
enable_signup = false
minimum_password_length = 6

[auth.rate_limit]
sign_in_sign_ups = 1000
token_refresh = 1000
token_verifications = 1000
email_sent = 1000

[auth.email]
enable_confirmations = false

$(node scripts/db/auth-config.mjs local-toml Access "$workdir/supabase/templates")
TOML
}

container_running() {
  [ "$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null || true)" = true ]
}

# The container must be the one this script's config created, for this
# environment's workdir, published on this environment's port.
guard() {
  container_running || die "$project is not running. Start it with: npm run db:start -- --env $env_name"
  local label_project label_workdir port
  label_project=$(docker inspect -f '{{index .Config.Labels "com.supabase.cli.project"}}' "$container")
  label_workdir=$(docker inspect -f '{{index .Config.Labels "com.supabase.cli.workdir"}}' "$container")
  port=$(docker inspect -f '{{(index (index .HostConfig.PortBindings "5432/tcp") 0).HostPort}}' "$container")
  [ "$label_project" = "$project" ] || die "Container $container belongs to project '$label_project'"
  [ "$label_workdir" = "$workdir" ] || die "Container $container was started from '$label_workdir', not $workdir"
  [ "$port" = "$db_port" ] || die "Container $container publishes port $port, expected $db_port"
}

sql() {
  docker exec -i -e PGOPTIONS='-c client_min_messages=warning' "$container" \
    psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"
}
sql_admin() {
  docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres "$@"
}

current_marker() {
  sql -At -c "SELECT COALESCE(shobj_description(oid, 'pg_database'), '') FROM pg_database WHERE datname = 'postgres'"
}

# Marks the database as this disposable environment, once, at first start.
mark_database() {
  local current
  current=$(current_marker)
  if [ -z "$current" ] || [ "$current" = 'default administrative connection database' ]; then
    sql_admin -c "COMMENT ON DATABASE postgres IS '$marker'"
  elif [ "$current" != "$marker" ]; then
    die "Database comment is '$current', not this environment's marker. Refusing."
  fi
}

require_marker() {
  guard
  [ "$(current_marker)" = "$marker" ] || die "$project's database lacks its marker. Refusing."
}

start() {
  command -v supabase >/dev/null || die 'Supabase CLI not found'
  docker info >/dev/null 2>&1 || die 'Docker is not running'
  if ! container_running; then
    local port
    for port in $api_port $db_port $mail_port; do
      if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
        die "Port $port is in use by something else. Refusing to start $project."
      fi
    done
  fi
  write_config
  # Its output lists this environment's keys: kept in the private workdir.
  supabase start --workdir "$workdir" \
    -x realtime,storage-api,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor \
    > "$workdir/start.log" 2>&1 || { tail -20 "$workdir/start.log" >&2; die "supabase start failed for $project"; }
  guard
  mark_database
  supabase status --workdir "$workdir" -o json 2>/dev/null > "$workdir/status.json"
  chmod 600 "$workdir/status.json"
  note "$project is running: API http://127.0.0.1:$api_port, database port $db_port."
}

stop() {
  [ -f "$workdir/supabase/config.toml" ] || die "$project has never been started"
  supabase stop --workdir "$workdir"
}

destroy() {
  [ -f "$workdir/supabase/config.toml" ] || return 0
  if container_running; then require_marker; fi
  # --no-backup deletes this project's data volumes; the project id comes
  # from the generated config above and is always rhino-access-local-<a|b>.
  grep -qx "project_id = \"$project\"" "$workdir/supabase/config.toml" || die 'Unexpected project id in config'
  supabase stop --workdir "$workdir" --no-backup
}

status_value() {
  [ -s "$workdir/status.json" ] || die "No status for $project. Start it first."
  node -e 'const s=require(process.argv[1]);const v=s[process.argv[2]];if(!v)process.exit(1);process.stdout.write(v)' \
    "$workdir/status.json" "$1"
}

# ------------------------------------------------------------- provision ---
# The install logic itself is in lib/install.sh, shared with access-hosted.sh.

provision() {
  require_marker
  install_access "$access_url"
}

require_provisioned() {
  require_marker
  has_ledger || die "$project is not provisioned. Run: npm run db:provision -- --env $env_name"
  require_installed
}

register() {
  require_marker
  register_target "$target"
}

# ---------------------------------------------------------------- users ---

auth_admin() {
  local method=$1 path=$2 body=${3:-}
  local url key
  url=$(status_value API_URL) key=$(status_value SERVICE_ROLE_KEY)
  case $url in http://127.0.0.1:"$api_port"|http://localhost:"$api_port") ;; *) die "Unexpected API URL $url" ;; esac
  curl -sS -X "$method" "$url/auth/v1$path" -H "apikey: $key" -H "Authorization: Bearer $key" \
    -H 'Content-Type: application/json' ${body:+--data-binary "$body"}
}

create_auth_user() {
  local e=$1 p=$2 response
  response=$(auth_admin POST /admin/users "$(jq -n --arg e "$e" --arg p "$p" '{email:$e,password:$p,email_confirm:true}')")
  printf '%s' "$response" | jq -er '.id' 2>/dev/null || die "Auth refused $e: $(printf '%s' "$response" | jq -c '{code: (.error_code // .code), msg: (.msg // .message)}' 2>/dev/null)"
}

auth_user() {
  [ -n "$email" ] || die 'auth-user needs --email'
  require_marker
  local generated=0
  [ -n "$password" ] || { password=$(openssl rand -base64 18); generated=1; }
  local id
  id=$(create_auth_user "$email" "$password")
  echo "user_id=$id"
  [ "$generated" = 0 ] || echo "password=$password"
}

first_admin() {
  require_marker
  bootstrap_admin "$email" "$user_id"
}

set_active() {
  require_marker
  set_app_active "$target" "$1" "${app_url:-}"
}

seed_test() {
  require_provisioned
  target=tests/fixtures/modules/demo.sql
  register
  local users_file="$workdir/test-users.json" role e p id
  [ -f "$users_file" ] || echo '{}' > "$users_file"
  chmod 600 "$users_file"
  for role in admin editor viewer none; do
    e="seed-$role@example.test"
    if [ -n "$(sql -At -v e="$e" <<< "SELECT id FROM auth.users WHERE email = :'e'")" ]; then
      note "$e exists"; continue
    fi
    p=$(openssl rand -base64 18)
    id=$(create_auth_user "$e" "$p")
    jq --arg e "$e" --arg p "$p" --arg id "$id" '.[$e] = {id: $id, password: $p}' "$users_file" > "$users_file.tmp"
    mv "$users_file.tmp" "$users_file"
    chmod 600 "$users_file"
    if [ "$role" != none ]; then
      sql -o /dev/null -v id="$id" -v role="$role" <<'SQL'
INSERT INTO public.user_roles (user_id, role_id) SELECT :'id'::uuid, id FROM public.roles WHERE name = :'role';
SQL
    fi
  done
  note "Synthetic accounts (seed-*@example.test) and their passwords: $users_file"
}

# --------------------------------------------------------------- checks ---

verify() {
  require_provisioned
  note "Ledger matches the install plan and every applied file is unchanged."
  ledger_report
  security_check
}

case $command in
  start) start ;;
  stop) stop ;;
  status)
    if container_running; then guard; echo "$project running (API $api_port, database $db_port)"
      if has_ledger; then ledger_report
      else echo 'not provisioned'; fi
    else echo "$project stopped"; fi ;;
  provision) provision ;;
  register) register ;;
  seed-test) seed_test ;;
  auth-user) auth_user ;;
  first-admin) first_admin ;;
  activate) set_active true ;;
  deactivate) set_active false ;;
  security) require_marker; security_check ;;
  verify) verify ;;
  snapshot) require_marker; sql -At < tests/schema-snapshot.sql ;;
  rebuild) require_ledger_contract; destroy; start; provision ;; # nothing is destroyed for an install that cannot follow
  psql) require_marker; docker exec -it "$container" psql -U postgres -d postgres ;;
  env)
    require_marker
    # The app identity matches the Auth URLs the stack was started with:
    # customer local-<env>, Access on the Site URL, Stock when its callback is allowed.
    site=$(sed -n 's/^site_url = "\(.*\)"$/\1/p' "$workdir/supabase/config.toml")
    stock=$(sed -n 's/^additional_redirect_urls = \[.*, "\(http:[^"]*\)\/auth\/callback"\]$/\1/p' "$workdir/supabase/config.toml")
    local_origin "$site" 'Site URL'
    printf 'export NEXT_PUBLIC_CUSTOMER_ID=%q\n' "local-$env_name"
    printf 'export NEXT_PUBLIC_SITE_URL=%q\n' "$site"
    printf 'export NEXT_PUBLIC_ACCESS_URL=%q\n' "$site"
    if [ -n "$stock" ]; then printf 'export NEXT_PUBLIC_STOCK_URL=%q\n' "$stock"; else printf 'unset NEXT_PUBLIC_STOCK_URL\n'; fi
    printf 'unset NEXT_PUBLIC_AUTH_COOKIE_MODE NEXT_PUBLIC_AUTH_COOKIE_DOMAIN INVITE_APP_URL\n'
    printf 'export NEXT_PUBLIC_SUPABASE_URL=%q\n' "$(status_value API_URL)"
    printf 'export NEXT_PUBLIC_SUPABASE_ANON_KEY=%q\n' "$(status_value ANON_KEY)"
    printf 'export SUPABASE_SERVICE_ROLE_KEY=%q\n' "$(status_value SERVICE_ROLE_KEY)" ;;
  integration)
    # Two freshly provisioned installations. In each, the same e-mail address
    # becomes the first administrator through the supported path: an Auth
    # Admin API user, then first-admin. Passwords are random per run.
    # Environment a is installed by this runner; environment b through
    # access-hosted.sh, exactly as a hosted customer project is, from a clean
    # copy that holds only the files of scripts/db/distribution.sh. Both must
    # end up with the same schema and registry.
    owner_email=owner@example.test
    require_ledger_contract
    dist=$(mktemp -d)
    trap 'status=$?; rm -rf "$dist"; exit $status' EXIT
    bash scripts/db/distribution.sh "$dist"
    # a: Access only. b: Access and Stock (its callback is allowed too).
    # tests/integration/helpers.ts holds the matching app identities.
    access_url=http://localhost:3000
    for e in a b; do
      configure_env "$e"; destroy
      if [ "$e" = b ]; then stock_url=http://localhost:3001; else stock_url=''; fi
      start
      owner_password=$(openssl rand -base64 18)
      if [ "$e" = a ]; then
        provision
        owner_id=$(create_auth_user "$owner_email" "$owner_password")
        email=$owner_email user_id=$owner_id
        first_admin >/dev/null
      else
        hosted=(env "ACCESS_DB_URL=postgresql://postgres:postgres@127.0.0.1:$db_port/postgres"
          bash "$dist/scripts/db/access-hosted.sh")
        "${hosted[@]}" provision --config "$ROOT/tests/fixtures/installations/local-b.json" --confirm local-b
        owner_id=$(create_auth_user "$owner_email" "$owner_password")
        # Before the real one, attempts that must change nothing; then the real
        # one twice at the same time, as an impatient operator would.
        first=("${hosted[@]}" first-admin --config "$ROOT/tests/fixtures/installations/local-b.json" --confirm local-b)
        for wrong in "someone@example.test $owner_id" "$owner_email 00000000-0000-4000-8000-000000000001"; do
          ! "${first[@]}" --email "${wrong% *}" --user-id "${wrong#* }" >/dev/null 2>&1 || die "first-admin accepted: $wrong"
        done
        [ "$(sql -At -c 'SELECT count(*) FROM public.user_roles')" = 0 ] || die 'A refused first-admin assigned a role'
        "${first[@]}" --email "$owner_email" --user-id "$owner_id" > "$dist/first.1" & attempt=$!
        "${first[@]}" --email "$owner_email" --user-id "$owner_id" > "$dist/first.2"
        wait "$attempt"
        [ "$(cat "$dist"/first.? | jq -r .status | sort | tr '\n' ' ')" = 'created unchanged ' ] || die 'Two first-admin runs did not settle on one bootstrap'
      fi
      sql -At < tests/schema-snapshot.sql > "$workdir/snapshot.txt"
      upper=$(printf '%s' "$e" | tr a-z A-Z)
      export "ACCESS_IT_${upper}_URL=$(status_value API_URL)" "ACCESS_IT_${upper}_ANON=$(status_value ANON_KEY)" \
        "ACCESS_IT_${upper}_SERVICE=$(status_value SERVICE_ROLE_KEY)" "ACCESS_IT_${upper}_DB=$container" \
        "ACCESS_IT_${upper}_OWNER_ID=$owner_id" "ACCESS_IT_${upper}_OWNER_PASSWORD=$owner_password"
    done
    export ACCESS_IT_OWNER_EMAIL=$owner_email
    # The two install paths agree: same objects, privileges, functions and
    # registry.
    if ! diff -u "$ROOT/.supabase-local/a/snapshot.txt" "$ROOT/.supabase-local/b/snapshot.txt" >&2; then
      die 'The hosted provisioner and the local runner installed different schemas'
    fi
    note "Both install paths produced the same schema ($(wc -l < "$ROOT/.supabase-local/a/snapshot.txt" | tr -d ' ') facts)."
    # shellcheck disable=SC2086 # the default is a glob
    node --import tsx --test --test-concurrency=1 ${target:-tests/integration/*.test.ts} ;;
  *) die "Unknown command '$command'" ;;
esac

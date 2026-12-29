#!/usr/bin/env bash
# Installs, upgrades and configures Access in a hosted customer Supabase
# project (one project per customer). The disposable local stacks use
# scripts/db/access-db.sh; both share scripts/db/lib/install.sh.
#
#   access-hosted.sh <command> --config <installation.json> [options]
#
#   plan         Read-only: the target, its ledger and the files still to apply.
#   status       Read-only: ledger and registered applications.
#   readiness    Read-only: one JSON object with what is installed, by whom,
#                the first administrator and each app's launcher entry, and
#                what is still missing. Exits 3 while something is.
#   verify       Read-only: ledger integrity, then the security invariants
#                (in a transaction that is rolled back). They cover Access
#                alone: with another module installed it checks the ledger and
#                exits 3, because the installer's combined check must run.
#   provision    Install Access, or apply the migrations it lacks, and set
#                Access's URL from the file.                  --confirm REF
#   register     <profile|file.sql>: a module registration.   --confirm REF
#   first-admin  --user-id ID [--email E]: the first administrator (once; the
#                same person again reports "unchanged"). The address must be
#                the file's first_admin_email, if it has one. --confirm REF
#   activate     <app> [--url URL]: show a registered app. Only at the address
#                the file gives it (stock_url).               --confirm REF
#   deactivate   <app>: hide it from the launcher.            --confirm REF
#   auth-check   Read-only: compare the project's Auth settings (sign-ups,
#                Site URL, Redirect URLs, templates, SMTP, limits) with the file.
#   auth-apply   Set them, then check again.                  --confirm REF
#
# --replace-site-url URL lets "activate access" and auth-apply move an installation
# from its current address (URL) to the file's access_url. Without it, a
# project already set up for another address is refused: usually the file of
# another environment.
#
# Secrets come from the environment, never from arguments or files:
#   ACCESS_DB_URL          the project's direct connection
#                          (postgresql://postgres:…@db.<ref>.supabase.co:5432/postgres)
#                          or session pooler (postgres.<ref>@…pooler.supabase.com:5432)
#   SUPABASE_ACCESS_TOKEN  a Supabase personal access token (auth-*)
#   ACCESS_SMTP_PASSWORD   the SMTP password (auth-apply; kept if unset and
#                          SMTP is already configured)
#
# Guards, in order: the project must not be protected (scripts/db/protected-
# projects, the shared Rhino project, or the project this repo is linked to);
# every write needs --confirm with the project ref; the database URL must
# belong to the file's project; the project must not be set up for another
# address; a database that holds tables but no provisioning ledger is never
# provisioned, and one that Platform installs is left to Platform (provision
# and register). The installation file's
# project_ref may also be local-a / local-b: the disposable stacks, which the
# integration tests provision through this script.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"

die() { printf 'access-hosted: %s\n' "$*" >&2; exit 1; }
note() { printf '%s\n' "$*" >&2; }
# shellcheck source=lib/install.sh
. scripts/db/lib/install.sh

command=${1:-}
[ -n "$command" ] || { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 1; }
shift

config_file='' confirm='' email='' user_id='' app_url='' target='' replaced_url=''
while [ $# -gt 0 ]; do
  case $1 in
    --config) config_file=${2:?--config needs a file}; shift 2 ;;
    --confirm) confirm=${2:?--confirm needs the project ref}; shift 2 ;;
    --email) email=${2:?--email needs a value}; shift 2 ;;
    --user-id) user_id=${2:?--user-id needs a value}; shift 2 ;;
    --url) app_url=${2:?--url needs a value}; shift 2 ;;
    --replace-site-url) replaced_url=${2:?--replace-site-url needs the current address}; shift 2 ;;
    -*) die "Unknown option $1" ;;
    *) [ -z "$target" ] || die "Unexpected argument $1"; target=$1; shift ;;
  esac
done

case $command in
  plan|status|readiness|verify|provision|register|first-admin|activate|deactivate|auth-check|auth-apply) ;;
  *) die "Unknown command '$command'" ;;
esac

# ------------------------------------------------------------ the target ---

[ -n "$config_file" ] || die 'Every command needs --config <installation.json>'
[ -f "$config_file" ] || die "No installation file $config_file"
config=$(node scripts/db/auth-config.mjs validate "$config_file") || die "Invalid installation file $config_file"
ref=$(jq -r .project_ref <<< "$config")
access_url=$(jq -r .access_url <<< "$config")
target_label=$ref
local_env=''
if [[ $ref =~ ^local-([ab])$ ]]; then local_env=${BASH_REMATCH[1]}; fi

# Protected projects are refused before anything else, read-only commands too.
while read -r protected _; do
  [ -n "$protected" ] && [ "${protected:0:1}" != '#' ] || continue
  [ "$ref" != "$protected" ] || die "Project $ref is protected (scripts/db/protected-projects). Changes there are made by hand."
done < scripts/db/protected-projects
if [ -s supabase/.temp/project-ref ] && [ "$ref" = "$(tr -d '[:space:]' < supabase/.temp/project-ref)" ]; then
  die "Project $ref is the project this repository is linked to. Refusing."
fi

case $command in
  provision|register|first-admin|activate|deactivate|auth-apply)
    [ "$confirm" = "$ref" ] || die "$command changes $ref. Repeat the project ref: --confirm $ref" ;;
esac
# Everything the file can answer is refused before any connection.
case $command in
  plan|provision) require_ledger_contract ;;
  first-admin)
    named=$(jq -r '.first_admin_email // empty' <<< "$config")
    if [ -n "$named" ] && [ -n "$email" ] && [ "$(tr '[:upper:]' '[:lower:]' <<< "$email")" != "$(tr '[:upper:]' '[:lower:]' <<< "$named")" ]; then
      die "$config_file names another first administrator. Correct whichever is wrong."
    fi
    email=${email:-$named}
    [ -n "$email" ] && [ -n "$user_id" ] || die 'first-admin needs --user-id, and --email or first_admin_email in the file'
    [[ $user_id =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || die 'user id must be a UUID' ;;
  activate)
    app_url=$(node scripts/db/auth-config.mjs app-url "$config_file" "$target" "$app_url") || die "Refusing to activate '$target'" ;;
esac

# --------------------------------------------------------------- database ---

connect() {
  [ -n "${ACCESS_DB_URL:-}" ] || die 'Set ACCESS_DB_URL to the project database connection string'
  local parts host port user database
  parts=$(node -e '
    const u = new URL(process.env.ACCESS_DB_URL);
    if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error("not a postgres URL");
    console.log(JSON.stringify({ host: u.hostname, port: u.port || "5432", user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password), database: decodeURIComponent(u.pathname.slice(1)) || "postgres" }));
  ' 2>/dev/null) || die 'ACCESS_DB_URL is not a postgresql:// URL'
  host=$(jq -r .host <<< "$parts") port=$(jq -r .port <<< "$parts")
  user=$(jq -r .user <<< "$parts") database=$(jq -r .database <<< "$parts")
  [ "$database" = postgres ] || die "Expected database postgres, not $database"
  if [ -n "$local_env" ]; then
    local local_port
    case $local_env in a) local_port=57322 ;; b) local_port=57422 ;; esac
    [[ $host =~ ^(127\.0\.0\.1|localhost)$ && $port = "$local_port" && $user = postgres ]] \
      || die "$ref is a disposable local stack: expected postgres@127.0.0.1:$local_port"
    export PGSSLMODE=disable
  else
    if [ "$host" = "db.$ref.supabase.co" ]; then
      [ "$user" = postgres ] || die "Expected user postgres for the direct connection"
    elif [[ $host =~ ^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$ ]]; then
      [ "$user" = "postgres.$ref" ] || die "Pooler user $user does not belong to project $ref"
    else
      die "ACCESS_DB_URL host $host is not project $ref's database"
    fi
    [ "$port" = 5432 ] || die "Use port 5432 (direct or session pooler); the transaction pooler cannot run a migration's transaction"
    export PGSSLMODE=require
  fi
  export PGHOST=$host PGPORT=$port PGUSER=$user PGDATABASE=postgres
  PGPASSWORD=$(jq -r .password <<< "$parts")
  export PGPASSWORD
  export PGOPTIONS='-c client_min_messages=warning' PGCONNECT_TIMEOUT=15 PGAPPNAME=access-hosted
  if [ -n "$local_env" ]; then
    local marker="rhino-access disposable local environment rhino-access-local-$local_env"
    [ "$(sql -At -c "SELECT COALESCE(shobj_description(oid, 'pg_database'), '') FROM pg_database WHERE datname = 'postgres'")" = "$marker" ] \
      || die "$ref's database lacks its disposable-environment marker. Refusing."
  fi
}

sql() { psql -X -q -v ON_ERROR_STOP=1 "$@"; }

# The address this database's Access was set up for; empty before that.
recorded_access_url() {
  [ "$(sql -At -c "SELECT to_regclass('public.connected_apps') IS NOT NULL")" = t ] || return 0
  sql -At -c "SELECT COALESCE(url, '') FROM public.connected_apps WHERE key = 'access'"
}
# Refuses the file of another installation or environment: its project ref may
# be a typing error away from this one.
require_this_installation() {
  local recorded
  recorded=$(recorded_access_url)
  recorded=${recorded%/}
  [ -z "$recorded" ] || [ "$recorded" = "$access_url" ] || [ "$recorded" = "${replaced_url%/}" ] \
    || die "$ref is set up for $recorded, not $access_url. If this installation moves: activate access --replace-site-url $recorded"
}

# --------------------------------------------------------- Management API ---

api_base=${SUPABASE_MANAGEMENT_API:-https://api.supabase.com}
# Only the real API, or a loopback stand-in for tests.
[[ $api_base = https://api.supabase.com || $api_base =~ ^http://127\.0\.0\.1:[0-9]+$ ]] \
  || die "SUPABASE_MANAGEMENT_API must be https://api.supabase.com"

workspace=$(mktemp -d "${TMPDIR:-/tmp}/access-hosted.XXXXXX")
chmod 700 "$workspace"
# Keeps the exit status: a failure must never read as success.
trap 'status=$?; rm -rf "$workspace"; exit $status' EXIT

# api METHOD [BODY_FILE]: the project's Auth config endpoint.
api() {
  local method=$1 body=${2:-} status
  [ -n "${SUPABASE_ACCESS_TOKEN:-}" ] || die 'Set SUPABASE_ACCESS_TOKEN (a Supabase personal access token)'
  [ -z "$local_env" ] || die 'Local stacks take their Auth settings from scripts/db/access-db.sh'
  # The token goes in a private header file, never on the command line.
  printf 'Authorization: Bearer %s\n' "$SUPABASE_ACCESS_TOKEN" > "$workspace/auth-header"
  status=$(curl -sS -o "$workspace/response.json" -w '%{http_code}' -X "$method" \
    -H "@$workspace/auth-header" -H 'Content-Type: application/json' \
    ${body:+--data-binary "@$body"} "$api_base/v1/projects/$ref/config/auth") || die "No answer from the Management API to $method config/auth. Run auth-check to see what is set, then repeat."
  [[ $status =~ ^2 ]] || die "Management API answered $status for $method config/auth. Run auth-check to see what is set."
}

auth_check() {
  api GET
  if node scripts/db/auth-config.mjs diff "$config_file" "$workspace/response.json"; then
    note "Auth settings of $ref match $config_file."
  else
    die "Auth settings of $ref differ from $config_file (keys above). Run auth-apply."
  fi
}

auth_apply() {
  node scripts/db/auth-config.mjs desired "$config_file" > "$workspace/desired.json"
  # What the project has now decides whether it is this installation's at all.
  api GET
  node scripts/db/auth-config.mjs preflight "$config_file" "$workspace/response.json" "$replaced_url" \
    || die "Refusing to change the Auth settings of $ref. Nothing was changed."
  cp "$workspace/desired.json" "$workspace/body.json"
  if [ "$(jq -r '.smtp != null' <<< "$config")" = true ]; then
    if [ -n "${ACCESS_SMTP_PASSWORD:-}" ]; then
      jq --rawfile p <(printf '%s' "$ACCESS_SMTP_PASSWORD") '. + {smtp_pass: $p}' "$workspace/desired.json" > "$workspace/body.json"
    elif node scripts/db/auth-config.mjs smtp-account "$config_file" "$workspace/response.json"; then
      note 'ACCESS_SMTP_PASSWORD not set: keeping the SMTP password already configured.'
    else
      # Never sends the password of one mail account to another server.
      die 'First SMTP setup, or another SMTP account: set ACCESS_SMTP_PASSWORD. Nothing was changed.'
    fi
  fi
  api PATCH "$workspace/body.json"
  note "Applied the Auth settings of $config_file to $ref."
  auth_check
}

# -------------------------------------------------------------- readiness ---

# What the database says about this installation, for operators and Platform.
# No address, name or key of a person: only whether the first administrator
# exists.
readiness() {
  local state pending
  if ! has_ledger; then
    [ "$(sql -At -c "SELECT to_regnamespace('brilliant') IS NULL")" = t ] || die 'Platform has started installing this database, but there is no ledger. Recover it with Platform.'
    require_empty_or_ledger
    jq -n --arg ref "$ref" '{project: $ref, installed: false, ready: false, waiting: ["database"]}'
    return 3
  fi
  pending=$(pending_plan) || exit 1
  if [ -n "$pending" ]; then
    jq -n --arg ref "$ref" --arg pending "$pending" \
      '{project: $ref, installed: false, pending: ($pending | split("\n")), ready: false, waiting: ["database"]}'
    return 3
  fi
  state=$(sql -At <<'SQL'
SELECT jsonb_build_object(
  'installer', CASE WHEN to_regnamespace('brilliant') IS NULL THEN 'access' ELSE 'platform' END,
  'modules', (SELECT jsonb_agg(DISTINCT module ORDER BY module) FROM private.platform_migrations),
  'administrators', (SELECT count(*) FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id WHERE r.hierarchy_level >= 80),
  'bootstrapped', EXISTS (SELECT FROM public.audit_logs WHERE resource_type = 'first_administrator'),
  'apps', (SELECT jsonb_object_agg(a.key, jsonb_build_object('active', a.is_active, 'url', a.url,
     'permissions', (SELECT count(*) FROM public.permissions p WHERE p.app = a.key))) FROM public.connected_apps a));
SQL
)
  jq -n --argjson state "$state" --argjson config "$config" '
    def own(app; url): $state.apps[app] as $a | {
      registered: ($a != null and $a.permissions > 0), permissions: ($a.permissions // 0), active: ($a.active // false),
      url: ($a.url // null), expectedUrl: url, urlMatches: (($a.url // "" | rtrimstr("/")) == url)};
    {project: $config.project_ref, customer: $config.customer_id, environment: $config.environment, installed: true,
     installer: $state.installer, modules: $state.modules,
     firstAdministrator: (if $state.administrators == 0 then "missing" elif $state.bootstrapped then "done" else "existing" end),
     apps: ({access: own("access"; $config.access_url)}
       + (if $config.stock_url then {stock: own("stock"; $config.stock_url)} else {} end))}
    | .waiting = [
        (if .apps.access.urlMatches then empty else "access-url" end),
        (if .firstAdministrator == "missing" then "first-admin" else empty end),
        (if .apps.stock == null then empty
         elif .apps.stock.registered | not then "stock-registration"
         elif .apps.stock.active | not then "stock-activation"
         elif .apps.stock.urlMatches | not then "stock-url" else empty end)]
    | .ready = (.waiting == [])' > "$workspace/readiness.json"
  cat "$workspace/readiness.json"
  [ "$(jq -r .ready "$workspace/readiness.json")" = true ] || return 3
}

# --------------------------------------------------------------- commands ---

case $command in
  plan)
    connect
    if has_ledger; then ledger_report; else require_empty_or_ledger; echo 'empty: not provisioned'; fi
    pending=$(if has_ledger; then pending_plan; else bash scripts/db/install-plan.sh; fi)
    if [ -z "$pending" ]; then echo 'Access is up to date.'; else echo 'To apply:'; printf '  %s\n' $pending; fi ;;
  status)
    connect
    has_ledger || { echo "$ref: not provisioned"; exit 0; }
    ledger_report
    sql -At -F' ' -c "SELECT key, CASE WHEN is_active THEN 'active' ELSE 'inactive' END, COALESCE(url, '(no url)')
      FROM public.connected_apps ORDER BY sort_order, key" ;;
  verify)
    connect
    require_installed
    note 'Ledger matches the install plan and every applied file is unchanged.'
    ledger_report
    modules=$(sql -At -c "SELECT string_agg(DISTINCT module, ', ') FROM private.platform_migrations
      WHERE module <> 'access' AND module NOT LIKE 'registration:%' AND module NOT LIKE 'profile:%'")
    if [ -n "$modules" ]; then
      note "Security invariants NOT checked: tests/security.sql reviews Access alone, and this database also holds: $modules."
      note 'Run the combined security check of the installer that added it (Platform: security).'
      exit 3
    fi
    security_check ;;
  readiness) connect; readiness ;;
  provision) connect; require_this_installation; install_access "$access_url" ;;
  register)
    # The Rhino profile carries Rhino's addresses: never a customer's.
    [ "$target" != rhino ] || [ -n "$local_env" ] || die 'The rhino profile is for Rhino only. Register modules with their own files.'
    connect; require_this_installation; register_target "$target" ;;
  first-admin) connect; require_this_installation; bootstrap_admin "$email" "$user_id" ;;
  activate)
    connect; require_this_installation
    # An app without permissions would be a card nobody can use: its module is
    # not installed yet.
    [ "$(sql -At -v app="$target" <<< "SELECT EXISTS (SELECT FROM public.permissions WHERE app = :'app')")" = t ] \
      || die "$target has no registered permissions in $ref: install its module first."
    set_app_active "$target" true "$app_url" ;;
  deactivate) connect; require_this_installation; set_app_active "$target" false ;;
  auth-check) auth_check ;;
  auth-apply) auth_apply ;;
esac

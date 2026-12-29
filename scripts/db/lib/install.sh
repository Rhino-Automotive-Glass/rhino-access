# Installing and upgrading Access in one database: shared by
# scripts/db/access-db.sh (disposable local stacks) and
# scripts/db/access-hosted.sh (hosted customer projects).
#
# Sourced, not run. The caller defines, before calling anything here:
#   sql [psql args]   psql as the database owner, ON_ERROR_STOP on
#   die MESSAGE       print and exit 1
#   note MESSAGE      print to stderr
#   target_label      a name for messages ("rhino-access-local-a", a ref)
# and validates the target first. Run from the repository root.

# The shared ledger is defined once, in the file that supabase/module.json
# publishes as provisioningLedger. This loads that file's SQL after checking
# the contract (scripts/db/ledger-contract.mjs), so what runs is what was
# checked. It touches no database: call it before the first change.
ledger_sql=''
require_ledger_contract() {
  ledger_sql=$(node scripts/db/ledger-contract.mjs sql) \
    || die 'The provisioning ledger contract in supabase/module.json is not usable (above). Nothing was changed.'
}

# One installer per database. Platform (brilliant-platform-database) keeps its
# own checkpoint of what it applied, in the schema "brilliant": a file or a
# registration applied behind it would read as drift there. On its databases
# this runner only reads, bootstraps the first administrator and activates
# apps. The reverse holds too: Platform refuses a database without its
# checkpoint.
PLATFORM_INSTALLS='Platform installs this database (it has a brilliant schema). Apply Access files and registrations with Platform, never with this runner.'
require_own_installer() {
  [ "$(sql -At -c "SELECT to_regnamespace('brilliant') IS NULL")" = t ] || die "Refusing $target_label: $PLATFORM_INSTALLS"
}

# Taken by every transaction here that writes the ledger, so that two runs
# take turns.
LEDGER_LOCK="SELECT pg_advisory_xact_lock(hashtextextended('private.platform_migrations', 0));"

# Creates the ledger, in one transaction.
initialize_ledger() {
  [ -n "$ledger_sql" ] || require_ledger_contract
  printf '%s\n' "$LEDGER_LOCK" "$ledger_sql" | sql -1 -o /dev/null -f -
}

checksum() { shasum -a 256 "$1" | cut -d' ' -f1; }

has_ledger() {
  [ "$(sql -At -c "SELECT to_regclass('private.platform_migrations') IS NOT NULL")" = t ]
}

# Applies one file in its own transaction, recording it in the ledger inside
# that same transaction: the file and its ledger row commit or fail together.
# The checks made before are repeated inside it, under the ledger lock: another
# run, or Platform, may have started since.
apply_file() {
  local module=$1 version=$2 file=$3 on_conflict=${4:-} name sum guard
  name=$(basename "$file")
  [[ $module =~ ^[a-z0-9_:-]+$ && $version =~ ^[A-Za-z0-9_.-]+$ && $name =~ ^[A-Za-z0-9_.-]+$ ]] \
    || die "Unsafe ledger values for $file"
  [ "$(grep -c '^BEGIN;$' "$file")" = 1 ] && [ "$(grep -c '^COMMIT;$' "$file")" = 1 ] \
    || die "$file must contain exactly one 'BEGIN;' line and one 'COMMIT;' line"
  sum=$(checksum "$file")
  note "Applying $module $version ($name)"
  guard="$LEDGER_LOCK DO \$one_installer\$ BEGIN IF to_regnamespace('brilliant') IS NOT NULL THEN RAISE EXCEPTION '$PLATFORM_INSTALLS'; END IF;"
  [ -n "$on_conflict" ] || guard="$guard IF EXISTS (SELECT FROM private.platform_migrations WHERE module = '$module' AND version = '$version') THEN RAISE EXCEPTION '$module $version was just applied by another run. Nothing was applied twice: run this command again.'; END IF;"
  guard="$guard END \$one_installer\$;"
  awk -v guard="$guard" -v row="INSERT INTO private.platform_migrations (module, version, name, checksum) VALUES ('$module', '$version', '$name', '$sum') $on_conflict;" \
    '$0 == "COMMIT;" { print row } { print } $0 == "BEGIN;" { print guard }' "$file" | sql -o /dev/null
}

# Checks the ledger against the install plan. Prints the plan entries still
# to apply. Fails if an applied file changed, is unknown, or was skipped.
pending_plan() {
  local applied plan module version path recorded expected seen_gap=0
  applied=$(sql -At -F'|' -c "SELECT module, version, checksum FROM private.platform_migrations
    WHERE module = 'access' ORDER BY version") || die "Cannot read the ledger of $target_label"
  plan=$(bash scripts/db/install-plan.sh) || die 'No install plan'
  while IFS='|' read -r module version recorded; do
    [ -n "$module" ] || continue
    path=$(printf '%s\n' "$plan" | awk -F'|' -v v="$version" '$2 == v { print $3 }')
    [ -n "$path" ] || die "Ledger has access $version, which is not in the install plan. Refusing."
    expected=$(checksum "$path")
    [ "$recorded" = "$expected" ] || die "$path changed after it was applied (ledger $recorded, file $expected). Write a new migration instead."
  done <<< "$applied"
  while IFS='|' read -r module version path; do
    if printf '%s\n' "$applied" | grep -q "^access|$version|"; then
      [ "$seen_gap" = 0 ] || die "access $version is applied but an earlier file is not. Refusing."
    else
      seen_gap=1
      printf '%s|%s|%s\n' "$module" "$version" "$path"
    fi
  done <<< "$plan"
}

# Refuses a database that holds tables but no ledger: that is not an empty
# installation (the shared Rhino project is one). Prints nothing when empty.
require_empty_or_ledger() {
  has_ledger && return 0
  local tables
  tables=$(sql -At -c "SELECT string_agg(schemaname || '.' || tablename, ', ')
    FROM pg_tables WHERE schemaname IN ('public', 'private')")
  [ -z "$tables" ] || die "Refusing: $tables already exist in $target_label and there is no provisioning ledger. This is not an empty installation."
}

# Installs Access, or applies the migrations it lacks. Idempotent.
install_access() {
  local url=$1 pending
  require_ledger_contract
  require_own_installer
  require_empty_or_ledger
  has_ledger || initialize_ledger
  pending=$(pending_plan)
  if [ -z "$pending" ]; then
    note "Access is up to date in $target_label."
  else
    while IFS='|' read -r module version path; do
      apply_file "$module" "$version" "$path"
    done <<< "$pending"
  fi
  sql -o /dev/null -v url="$url" <<'SQL'
SELECT private.access_set_app_url('access', NULLIF(:'url', ''));
NOTIFY pgrst, 'reload schema';
SQL
  note "Provisioned $target_label. Access URL: $url"
}

require_installed() {
  local pending
  has_ledger || die "$target_label is not provisioned."
  # Its refusals (a changed, unknown or skipped file) end only the $( )
  # subshell: without this exit they would read as "nothing pending".
  pending=$(pending_plan) || exit 1
  [ -z "$pending" ] || die "$target_label has pending Access migrations. Provision it first."
}

# A registration: a profile name from supabase/registrations or a .sql file.
# Registrations are create-only and safe to repeat; the ledger keeps the
# latest checksum and time.
register_target() {
  local target=$1 file module
  [ -n "$target" ] || die 'register needs a profile name or a .sql file'
  require_own_installer
  require_installed
  if [[ $target =~ ^[a-z_]+$ ]] && [ -f "supabase/registrations/$target.sql" ]; then
    file="supabase/registrations/$target.sql" module="profile:$target"
  elif [ -f "$target" ] && [[ $target == *.sql ]]; then
    file=$target module="registration:$(basename "$target" .sql)"
  else
    die "No registration profile or file '$target'"
  fi
  # Stock's installer registers Stock and records it as module "stock". A
  # second record of the same registration here would never be checked there.
  if grep -q "'stock'" "$file" && [ "$(sql -At -c "SELECT count(*) FROM private.platform_migrations WHERE module = 'stock'")" != 0 ]; then
    die "Stock records its own registration in $target_label. Repeat it with Stock's installer, not here."
  fi
  apply_file "$module" current "$file" \
    'ON CONFLICT (module, version) DO UPDATE SET checksum = EXCLUDED.checksum, name = EXCLUDED.name, applied_at = now()'
  sql -o /dev/null -c "NOTIFY pgrst, 'reload schema'"
}

# Makes one existing Auth user the first administrator, through Access's own
# private.access_bootstrap_first_administrator, which matches the id and the
# address, locks out concurrent attempts, allows it once and writes the audit
# record. Added here, in the same transaction: the address must be confirmed,
# and repeating a bootstrap that already succeeded for this same person reports
# "unchanged" instead of failing, so a lost answer can be settled by running it
# again. Prints one JSON object with the status, created or unchanged.
bootstrap_admin() {
  local email=$1 uid=$2
  [ -n "$email" ] && [ -n "$uid" ] || die 'first-admin needs --email and --user-id'
  [[ $uid =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || die 'user id must be a UUID'
  require_installed
  sql -At -v email="$email" -v uid="$uid" <<'SQL'
BEGIN;
\o /dev/null
-- The function's own locks, taken first: what is read below stays true until it runs.
SELECT pg_advisory_xact_lock(hashtextextended('access.first_administrator', 0));
LOCK TABLE public.user_roles IN SHARE ROW EXCLUSIVE MODE;
\o
SELECT u.id IS NOT NULL AND u.email_confirmed_at IS NULL AS unconfirmed,
       u.id IS NOT NULL AND EXISTS (
         SELECT FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
         WHERE ur.user_id = u.id AND r.name = 'super_admin'
       ) AND EXISTS (
         SELECT FROM public.audit_logs a
         WHERE a.resource_type = 'first_administrator' AND a.resource_id::text = u.id::text
       ) AS done
FROM (SELECT 1) one LEFT JOIN auth.users u
  ON u.id = :'uid'::uuid AND lower(u.email) = lower(btrim(:'email')) AND u.deleted_at IS NULL \gset
\if :done
  SELECT jsonb_build_object('status', 'unchanged', 'user_id', :'uid'::uuid, 'role', 'super_admin');
\elif :unconfirmed
  DO $$ BEGIN RAISE EXCEPTION 'This person has not confirmed that e-mail address yet. Nothing was changed.'; END $$;
\else
  SELECT private.access_bootstrap_first_administrator(:'email', :'uid'::uuid) || jsonb_build_object('status', 'created');
\endif
COMMIT;
SQL
}

# Shows (true) or hides (false) a registered app; optionally sets its URL, in
# the same transaction.
set_app_active() {
  local key=$1 active=$2 url=${3:-} set_url=0
  [[ $key =~ ^[a-z][a-z0-9_]*$ ]] || die 'needs an application key'
  require_installed
  [ "$active" = false ] || [ -z "$url" ] || set_url=1
  sql -1 -At -v key="$key" -v active="$active" -v url="$url" -v set_url="$set_url" <<'SQL'
\o /dev/null
SELECT private.access_set_app_url(:'key', :'url') WHERE :'set_url' = '1';
SELECT private.access_set_app_active(:'key', :'active'::boolean);
\o
SELECT key || ' active=' || is_active || ' url=' || COALESCE(url, '(none)') FROM public.connected_apps WHERE key = :'key';
SQL
}

ledger_report() {
  sql -At -F' ' -c "SELECT module, version, name, left(checksum, 12), applied_at::timestamp(0)
    FROM private.platform_migrations ORDER BY applied_at, module, version"
}

# The security invariants, inside a transaction that is always rolled back:
# nothing they try can persist, even if an invariant is broken.
security_check() {
  { echo 'BEGIN;'; cat tests/security.sql; echo 'ROLLBACK;'; } | sql
}

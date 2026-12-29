#!/usr/bin/env bash
# Setting up one customer database, against a real PostgreSQL: the first
# administrator (wrong, repeated and concurrent attempts, an interrupted
# setup), one installer per database, and Stock added to an Access-only
# installation. Runs scripts/db/lib/install.sh, the code behind access-hosted.sh
# and access-db.sh. Part of npm run test:db; the same steps against real Auth
# are in tests/integration.
set -euo pipefail
cd "$(dirname "$0")/.."
export LC_ALL=C
. tests/lib/installer-db.sh
url=http://localhost:3000

# The Auth stand-in records no confirmation; Supabase Auth does.
psql_in auth_template -c 'ALTER TABLE auth.users ADD COLUMN email_confirmed_at timestamptz'
distribution dist
installed() { fresh_db "$1"; accepted "$work/dist" "$1" install_access "$url"; }
value() { psql_in "$1" -At -c "$2"; }
owner=00000000-0000-4000-8000-00000000000a
second=00000000-0000-4000-8000-00000000000b
people() { # the two people of the first administrator's tests
  psql_in "$1" -c "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    ('$owner', 'owner@customer.example', now()), ('$second', 'second@customer.example', now())"
}
# Everything the procedure may change: assignments and the audit trail.
state() { value "$1" "SELECT (SELECT count(*) FROM public.user_roles) || '|' || (SELECT count(*) FROM public.audit_logs)"; }
admins() { value "$1" "SELECT string_agg(ur.user_id || '=' || r.name, ',' ORDER BY ur.user_id) FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id"; }
bootstraps() { value "$1" "SELECT count(*) FROM public.audit_logs WHERE resource_type = 'first_administrator'"; }

section 'First administrator: only the confirmed person with that id and that address'
installed admin
people admin
psql_in admin -c "INSERT INTO auth.users (id, email, email_confirmed_at, deleted_at) VALUES
  ('00000000-0000-4000-8000-00000000000c', 'pending@customer.example', NULL, NULL),
  ('00000000-0000-4000-8000-00000000000d', 'gone@customer.example', now(), now())"
same 'accounts have no role of their own' '0|0' "$(state admin)"
refused 'No active Auth user' "$work/dist" admin bootstrap_admin owner@customer.example "$second"
refused 'No active Auth user' "$work/dist" admin bootstrap_admin other@customer.example "$owner"
refused 'No active Auth user' "$work/dist" admin bootstrap_admin owner@customer.example 00000000-0000-4000-8000-0000000000ff
refused 'No active Auth user' "$work/dist" admin bootstrap_admin gone@customer.example 00000000-0000-4000-8000-00000000000d
refused 'has not confirmed' "$work/dist" admin bootstrap_admin pending@customer.example 00000000-0000-4000-8000-00000000000c
refused 'must be a UUID' "$work/dist" admin bootstrap_admin owner@customer.example not-a-uuid
refused 'needs --email and --user-id' "$work/dist" admin bootstrap_admin '' "$owner"
same 'nothing changed' '0|0' "$(state admin)"
echo 'Seven refusals, no role and no audit row.'

section 'A setup that stops after creating the account is finished by the same command'
# The connection ends before the commit: the account exists, nothing else does.
psql_in admin -o /dev/null -c "BEGIN; SELECT private.access_bootstrap_first_administrator('owner@customer.example', '$owner'); ROLLBACK;"
same 'after the interruption' '0|0' "$(state admin)"
accepted "$work/dist" admin bootstrap_admin ' Owner@Customer.example ' "$owner"
grep -q '"status": "created"' "$work/log" || fail 'the result does not say created'
same 'the first administrator' "$owner=super_admin" "$(admins admin)"
same 'one bootstrap record' 1 "$(bootstraps admin)"
# The answer was lost: repeating it says so and changes nothing.
before=$(state admin)
accepted "$work/dist" admin bootstrap_admin owner@customer.example "$owner"
grep -q '"status": "unchanged"' "$work/log" || fail 'the result does not say unchanged'
same 'after repeating it' "$before" "$(state admin)"
refused 'administrator already exists' "$work/dist" admin bootstrap_admin second@customer.example "$second"
refused 'administrator already exists' "$work/dist" admin bootstrap_admin second@customer.example "$owner"
same 'after another person tried' "$before" "$(state admin)"
echo 'Created once, repeated safely, closed to everyone else.'

section 'An administrator who did not come from the bootstrap is not taken over'
installed existing
people existing
psql_in existing -c "INSERT INTO public.user_roles (user_id, role_id) SELECT '$owner', id FROM public.roles WHERE name = 'super_admin'"
before=$(state existing)
refused 'administrator already exists' "$work/dist" existing bootstrap_admin owner@customer.example "$owner"
refused 'administrator already exists' "$work/dist" existing bootstrap_admin second@customer.example "$second"
same 'nothing changed' "$before" "$(state existing)"
# A lower role is no obstacle, and is replaced.
installed lower
people lower
psql_in lower -c "INSERT INTO public.user_roles (user_id, role_id) SELECT '$owner', id FROM public.roles WHERE name = 'viewer'"
accepted "$work/dist" lower bootstrap_admin owner@customer.example "$owner"
same 'the viewer is the first administrator' "$owner=super_admin" "$(admins lower)"
echo 'Refused with an administrator, allowed for a lower role.'

section 'Concurrent attempts leave one administrator and one record'
# Holds the bootstrap's lock until four attempts wait at it, so that they
# really overlap; gives up after 20 s, and the suite with it.
hold_until_four_wait() {
  psql_in "$1" -o /dev/null <<'SQL'
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('access.first_administrator', 0));
DO $$
BEGIN
  FOR i IN 1..200 LOOP
    IF (SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())) = 4 THEN RETURN; END IF;
    PERFORM pg_sleep(0.1);
  END LOOP;
  RAISE EXCEPTION 'The four attempts never overlapped';
END $$;
COMMIT;
SQL
}
attempt() { CONTAINER=$container bash "$work/installer.sh" "$work/dist" "$1" bootstrap_admin "$2" "$3" > "$work/attempt.$4" 2>&1 && echo ok > "$work/result.$4" || echo refused > "$work/result.$4"; }
for round in different same; do
  installed "race_$round"
  people "race_$round"
  hold_until_four_wait "race_$round" & holder=$!
  pids=()
  for i in 1 2 3 4; do
    if [ "$round" = different ] && [ $((i % 2)) = 0 ]; then attempt "race_$round" second@customer.example "$second" "$i" & else attempt "race_$round" owner@customer.example "$owner" "$i" & fi
    pids+=($!)
  done
  wait "${pids[@]}"
  wait "$holder" || fail "$round: the attempts did not overlap"
  same "$round: one administrator" 1 "$(value "race_$round" 'SELECT count(*) FROM public.user_roles')"
  same "$round: one bootstrap record" 1 "$(bootstraps "race_$round")"
  same "$round: one attempt created it" 1 "$(cat "$work"/attempt.? | grep -c '"status": "created"')"
  if [ "$round" = same ]; then same 'same person: every attempt succeeded' 4 "$(cat "$work"/result.? | grep -c ok)"
  else same 'two people: the other one was refused' 2 "$(cat "$work"/result.? | grep -c refused)"; fi
done
echo 'Four attempts at once, twice.'

section 'Two runs of the installer never apply a file twice'
fresh_db twice
pids=()
for i in 1 2 3; do
  (CONTAINER=$container bash "$work/installer.sh" "$work/dist" twice install_access "$url" > "$work/run.$i" 2>&1 && echo ok > "$work/run.$i.result" || echo refused > "$work/run.$i.result") &
  pids+=($!)
done
wait "${pids[@]}"
grep -q ok "$work"/run.?.result || { cat "$work"/run.? >&2; fail 'no run finished'; }
for i in 1 2 3; do
  [ "$(cat "$work/run.$i.result")" = ok ] || grep -q 'by another run' "$work/run.$i" || { cat "$work/run.$i" >&2; fail 'a losing run does not say why'; }
done
accepted "$work/dist" twice install_access "$url"
same 'each file is recorded once' "$(bash scripts/db/install-plan.sh | wc -l | tr -d ' ')" "$(value twice 'SELECT count(*) FROM private.platform_migrations')"
psql_in twice -o /dev/null < tests/baseline.sql
psql_in twice -o /dev/null < tests/security.sql
echo 'One installation, whichever run won.'

section 'A database that Platform installs is left to Platform'
installed platform
people platform
psql_in platform -c 'CREATE SCHEMA brilliant; CREATE TABLE brilliant.checkpoint (singleton boolean)'
before=$(rows platform)
refused 'Platform installs' "$work/dist" platform install_access "$url"
refused 'Platform installs' "$work/dist" platform register_target tests/fixtures/modules/demo.sql
same 'its ledger' "$before" "$(rows platform)"
same 'no foreign registration' 0 "$(value platform "SELECT count(*) FROM public.connected_apps WHERE key <> 'access'")"
# Platform taking over between Access's check and its transaction is caught inside it.
fresh_db overtaken
psql_in overtaken -c 'CREATE SCHEMA brilliant'
refused 'Platform installs' "$work/dist" overtaken eval 'require_own_installer() { :; }; install_access http://localhost:3000'
same 'nothing was installed' t "$(value overtaken "SELECT to_regclass('public.roles') IS NULL")"
# What stays Access's: the first administrator and the launcher.
accepted "$work/dist" platform bootstrap_admin owner@customer.example "$owner"
accepted "$work/dist" platform require_installed
echo 'Schema and registration refused; the trusted procedures still run.'

section 'Stock, added later, loses nothing and stays hidden until it is activated'
stock_objects() { value "$1" "SELECT is_active || '|' || COALESCE(url, '') FROM public.connected_apps WHERE key = 'stock'"; }
kept() { value "$1" "SELECT md5(string_agg(x, E'\n' ORDER BY x)) FROM (
  SELECT 'user ' || u FROM auth.users u UNION ALL SELECT 'role ' || r FROM public.user_roles r UNION ALL
  SELECT 'override ' || o FROM public.user_permissions o UNION ALL SELECT 'audit ' || a FROM public.audit_logs a) t(x)"; }
psql_in admin -c "INSERT INTO public.user_roles (user_id, role_id) SELECT '$second', id FROM public.roles WHERE name = 'viewer';
  INSERT INTO public.user_permissions (user_id, permission_id, granted) SELECT '$second', id, true FROM public.permissions WHERE app = 'access' AND action = 'view_audit_logs'"
before=$(kept admin)
refused 'is not registered' "$work/dist" admin set_app_active stock true https://stock.customer.example
accepted "$work/dist" admin register_target "$PWD/tests/fixtures/modules/stock.sql"
same 'registered, hidden, without an address' 'false|' "$(stock_objects admin)"
same 'people, roles, overrides and audit' "$before" "$(kept admin)"
accepted "$work/dist" admin set_app_active stock true https://stock.customer.example
same 'active on its address' 'true|https://stock.customer.example' "$(stock_objects admin)"
accepted "$work/dist" admin set_app_active stock false
same 'hidden, address kept' 'false|https://stock.customer.example' "$(stock_objects admin)"
accepted "$work/dist" admin set_app_active stock true
same 'restored' 'true|https://stock.customer.example' "$(stock_objects admin)"
# Address and activation change together or not at all.
refused 'URL' "$work/dist" admin set_app_active stock true 'javascript:alert(1)'
same 'after a refused address' 'true|https://stock.customer.example' "$(stock_objects admin)"
# The second half fails after the first one succeeded.
psql_in admin <<'SQL'
UPDATE public.connected_apps SET is_active = false WHERE key = 'stock';
CREATE FUNCTION public.synthetic_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END $$;
CREATE TRIGGER synthetic_failure BEFORE UPDATE OF is_active ON public.connected_apps
  FOR EACH ROW WHEN (NEW.is_active) EXECUTE FUNCTION public.synthetic_failure();
SQL
refused 'synthetic failure' "$work/dist" admin set_app_active stock true https://moved.customer.example
same 'after an activation that failed halfway' 'false|https://stock.customer.example' "$(stock_objects admin)"
psql_in admin -c 'DROP TRIGGER synthetic_failure ON public.connected_apps; DROP FUNCTION public.synthetic_failure()'
accepted "$work/dist" admin set_app_active stock true
same 'people, roles, overrides and audit at the end' "$before" "$(kept admin)"
# Once Stock's own installer has recorded itself, its registration is not Access's to repeat.
psql_in admin -c "INSERT INTO private.platform_migrations (module, version, name, checksum) VALUES ('stock', 'registration', 'register.sql', repeat('c', 64))"
before=$(rows admin)
refused 'Stock records its own registration' "$work/dist" admin register_target "$PWD/tests/fixtures/modules/stock.sql"
same 'the ledger' "$before" "$(rows admin)"
echo 'Registered, activated, hidden and restored; every person, role, override and audit row kept.'

printf '\nAll onboarding setup checks passed.\n'

#!/usr/bin/env bash
# Run only in a disposable, network-isolated PostgreSQL cluster.
set -euo pipefail
cd "$(dirname "$0")/.."
{
  cat tests/legacy.sql
  echo 'CREATE DATABASE legacy_defaults TEMPLATE postgres;'
  echo "\echo 'Fresh database without default table grants'"
  bash supabase/bootstrap/replay.sh
  cat tests/access.sql
  cat tests/duplicate-permissions.sql
  cat supabase/migrations/20261220002000_reconcile_permission_keys_and_access_grants.sql
  cat tests/permission-keys.sql

  # Older projects gave clients broad access. Exercise the revocations too.
  cat <<'SQL'
\connect legacy_defaults
\echo 'Legacy default grants'
SET client_min_messages = warning;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO authenticated, anon, service_role;
SQL
  bash supabase/bootstrap/replay.sh
  cat tests/access.sql
} | docker run --rm -i --network none --user postgres --entrypoint bash \
  public.ecr.aws/supabase/postgres:17.6.1.156 -ec '
    export PGDATA=/tmp/test-db PGHOST=/tmp
    initdb -A trust --no-locale -E UTF8 >/dev/null
    pg_ctl -o "-k /tmp" -l /tmp/pg.log -w start >/dev/null
    psql -Xq -v ON_ERROR_STOP=1 postgres
  '

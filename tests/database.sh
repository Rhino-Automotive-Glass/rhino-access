#!/usr/bin/env bash
# Run only in a disposable, network-isolated PostgreSQL cluster.
set -euo pipefail
cd "$(dirname "$0")/.."
{
  cat tests/legacy.sql
  for file in supabase/migrations/*.sql; do
    if [[ "$file" == */013_* ]]; then
      cat <<'SQL'
CREATE POLICY "Allow public read access" ON product_codes FOR SELECT USING (true);
CREATE POLICY "Editors can create product codes" ON product_codes FOR INSERT TO authenticated
  WITH CHECK ((SELECT current_user_hierarchy_level()) >= 60);
CREATE POLICY "System can insert audit logs" ON audit_logs FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());
SQL
    fi
    cat "$file"
    echo
  done
  cat tests/access.sql
} | docker run --rm -i --network none --user postgres --entrypoint bash \
  public.ecr.aws/supabase/postgres:17.6.1.156 -ec '
    export PGDATA=/tmp/test-db PGHOST=/tmp
    initdb -A trust --no-locale -E UTF8 >/dev/null
    pg_ctl -o "-k /tmp" -l /tmp/pg.log -w start >/dev/null
    psql -Xq -v ON_ERROR_STOP=1 postgres
  '

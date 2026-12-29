#!/usr/bin/env bash
# Database suite. Everything runs inside a throwaway PostgreSQL container with
# no network (--network none): it never reaches the shared Supabase project or
# any local stack. tests/database-suite.sh lists the runs. The provisioning
# ledger suite (tests/provisioning-ledger.sh) then does the same in its own.
set -euo pipefail
cd "$(dirname "$0")/.."

bundle=$(mktemp -d)
trap 'rm -rf "$bundle"' EXIT
mkdir -p "$bundle/fixtures/modules"
cp tests/legacy.sql tests/access.sql tests/duplicate-permissions.sql tests/permission-keys.sql \
   tests/baseline.sql tests/security.sql tests/first-admin.sql tests/registration.sql \
   tests/schema-snapshot.sql tests/schema-equivalence.allow tests/database-suite.sh "$bundle/"
cp tests/fixtures/rhino-registry.expected.tsv "$bundle/fixtures/"
cp tests/fixtures/modules/*.sql "$bundle/fixtures/modules/"
# Path B: the full migration history through the bootstrap stand-ins.
bash supabase/bootstrap/replay.sh > "$bundle/historical.sql"
cp supabase/migrations/20261220002000_reconcile_permission_keys_and_access_grants.sql "$bundle/reconcile.sql"
# Path A: the clean baseline and the migrations after its cutoff.
bash scripts/db/emit-install.sh > "$bundle/install.sql"
cp supabase/registrations/rhino.sql "$bundle/rhino.sql"

tar -C "$bundle" -cf - . | docker run --rm -i --network none --user postgres --entrypoint bash \
  public.ecr.aws/supabase/postgres:17.6.1.156 -ec '
    mkdir /tmp/suite && cd /tmp/suite && tar -xf - && bash database-suite.sh
  '

bash tests/provisioning-ledger.sh
bash tests/onboarding-setup.sh

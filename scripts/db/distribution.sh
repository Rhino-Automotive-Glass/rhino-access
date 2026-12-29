#!/usr/bin/env bash
# The files a standalone distribution of the Access database module needs:
# everything access-hosted.sh, access-db.sh (except its integration command,
# which runs this repository's test suite), install-plan.sh and emit-install.sh
# read. Reads supabase/module.json, so a new migration, a moved baseline or
# ledger file is listed without editing this script.
#
#   distribution.sh          Prints the files, one path per line, sorted,
#                            relative to the repository root.
#   distribution.sh <dir>    Copies them into <dir>, which must be empty.
#
# Fails if a listed file is missing. Never connects to a database.
set -euo pipefail
cd "$(dirname "$0")/../.."
export LC_ALL=C

die() { printf 'distribution: %s\n' "$*" >&2; exit 1; }
[ $# -le 1 ] || die 'usage: distribution.sh [empty directory]'

node scripts/db/ledger-contract.mjs check >/dev/null
plan=$(bash scripts/db/install-plan.sh)
manifest_files=$(node -p "
  const m = require('./supabase/module.json');
  [m.provisioningLedger.file, ...Object.values(m.profiles)].map((f) => 'supabase/' + f).join('\n')")

files=$(sort -u <<EOF
scripts/db/access-db.sh
scripts/db/access-hosted.sh
scripts/db/auth-config.mjs
scripts/db/distribution.sh
scripts/db/emit-install.sh
scripts/db/install-plan.sh
scripts/db/ledger-contract.mjs
scripts/db/onboarding.mjs
scripts/db/lib/install.sh
scripts/db/protected-projects
supabase/auth-templates/confirmation.html
supabase/auth-templates/email_change.html
supabase/auth-templates/invite.html
supabase/auth-templates/magic_link.html
supabase/auth-templates/recovery.html
supabase/auth-templates/subjects.json
supabase/module.json
tests/baseline.sql
tests/first-admin.sql
tests/fixtures/installations/example.json
tests/fixtures/modules/demo.sql
tests/schema-snapshot.sql
tests/security.sql
$(cut -d'|' -f3 <<< "$plan")
$manifest_files
EOF
)
while IFS= read -r file; do
  [ -f "$file" ] || die "missing $file"
done <<< "$files"

if [ $# = 0 ]; then
  printf '%s\n' "$files"
else
  [ -d "$1" ] && [ -z "$(ls -A "$1")" ] || die "$1 must be an existing, empty directory"
  tar -cf - -T <(printf '%s\n' "$files") | tar -xf - -C "$1"
fi

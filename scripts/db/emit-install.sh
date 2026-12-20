#!/usr/bin/env bash
# Emit, as one SQL stream, everything a NEW Access installation runs: the
# clean baseline, then every migration after its cut-off. Never connects to a
# database. Used by the disposable Docker suite (tests/database.sh); real
# installations go through scripts/db/access-db.sh, which also records each
# file in the migration ledger.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
bash "$root/scripts/db/install-plan.sh" | while IFS='|' read -r _module _version path; do
  cat "$root/$path"
  echo
done

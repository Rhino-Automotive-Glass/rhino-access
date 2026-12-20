#!/usr/bin/env bash
# Print the ordered install plan for a NEW Access installation, one line per
# file: "<module>|<version>|<path relative to the repository root>".
# The clean baseline first, then every migration numbered after its cut-off.
# Reads supabase/module.json. Never connects to a database.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
export LC_ALL=C

cutoff="$(node -p "require('./supabase/module.json').baseline.cutoff")"
baseline="$(node -p "require('./supabase/module.json').baseline.file")"
[[ "$cutoff" =~ ^[0-9]+$ ]] || { echo "install-plan: invalid cutoff '$cutoff'" >&2; exit 1; }
[[ -f "supabase/$baseline" ]] || { echo "install-plan: missing supabase/$baseline" >&2; exit 1; }

# The baseline is recorded under its cut-off version: the database it builds is
# the database at that version, and max(version) stays the latest migration.
echo "access|$cutoff|supabase/$baseline"
for file in supabase/migrations/*.sql; do
  name="$(basename "$file")"
  version="${name%%_*}"
  [[ "$version" =~ ^[0-9]+$ ]] || { echo "install-plan: unnumbered migration $name" >&2; exit 1; }
  # Bash compares arbitrary-length digit strings safely as strings of equal
  # length; pad to 20 digits so 001 < 20261220002000.
  if [[ "$(printf '%020d' "$((10#$version))")" > "$(printf '%020d' "$((10#$cutoff))")" ]]; then
    echo "access|$version|$file"
  fi
done

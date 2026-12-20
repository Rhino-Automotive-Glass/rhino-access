#!/usr/bin/env bash
# Emit SQL for a fresh, disposable Access database. Never connects to a DB.
set -euo pipefail
cd "$(dirname "$0")"
export LC_ALL=C
cat before_001.sql
for file in ../migrations/*.sql; do
  if [[ "$file" == */013_* ]]; then
    cat before_013.sql
  fi
  cat "$file"
  echo
done

#!/usr/bin/env bash
# Creates the next numbered migration file in infra/migrations (T07).
set -euo pipefail

name="${1:-}"
if [ "$#" -ne 1 ] || ! [[ "$name" =~ ^[a-z][a-z0-9_]*$ ]]; then
  echo "usage: pnpm db:new <snake_case_name>" >&2
  exit 1
fi

cd "$(dirname "$0")/.."
dir=infra/migrations
mkdir -p "$dir"

existing=""
for f in "$dir"/[0-9][0-9][0-9][0-9]_"$name".sql; do
  [ -e "$f" ] && existing="$f"
done
if [ -n "$existing" ]; then
  echo "migration named $name already exists: $existing" >&2
  exit 1
fi

max=0
for f in "$dir"/[0-9][0-9][0-9][0-9]_*.sql; do
  [ -e "$f" ] || continue
  b=$(basename "$f")
  n=$((10#${b:0:4}))
  if [ "$n" -gt "$max" ]; then max=$n; fi
done
num=$(printf '%04d' $((max + 1)))
path="$dir/${num}_${name}.sql"
cat > "$path" <<SQL
-- Migration ${num}_${name}
-- Created $(date -u +%Y-%m-%d)
-- Never edit after merge: add a new migration instead. Update packages/db/src/schema.ts and TABLE_COLUMNS in the same PR.
SQL
echo "$path"

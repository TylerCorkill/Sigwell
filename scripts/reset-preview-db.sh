#!/usr/bin/env bash
# Drop every table in the PREVIEW D1 and re-apply migrations from main.
# Run from a clean, up-to-date checkout of main. Takes no arguments. Preview only.
set -euo pipefail

if [ "$#" -ne 0 ]; then
  echo "refusing: this script takes no arguments (preview only)" >&2
  exit 1
fi

cd "$(git rev-parse --show-toplevel)"

[ "$(git rev-parse --abbrev-ref HEAD)" = "main" ] || { echo "refusing: not on main" >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "refusing: working tree not clean" >&2; exit 1; }
git fetch --quiet
status_out="$(git status -uno)"
grep -q "Your branch is up to date" <<<"$status_out" || { echo "refusing: main is not up to date with origin" >&2; exit 1; }

W=(pnpm exec wrangler)
ARGS=(--remote --env preview -c apps/query/wrangler.toml)

list_tables() {
  "${W[@]}" d1 execute DB "${ARGS[@]}" --json --command \
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'" |
    jq -r '.[0].results[].name'
}

tables="$(list_tables)"
if [ -n "$tables" ]; then
  sql="PRAGMA defer_foreign_keys = on;"
  while IFS= read -r t; do
    sql+=" DROP TABLE IF EXISTS \"${t}\";"
  done <<<"$tables"
  "${W[@]}" d1 execute DB "${ARGS[@]}" --command "$sql"
fi

"${W[@]}" d1 migrations apply DB "${ARGS[@]}"

echo "preview tables now:"
list_tables

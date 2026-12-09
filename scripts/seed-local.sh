#!/usr/bin/env bash
# Seeds the LOCAL D1 only (T07). Takes no arguments so it can never touch a remote DB.
set -euo pipefail

if [ "$#" -ne 0 ]; then
  echo "seed-local.sh takes no arguments; it only seeds the local D1" >&2
  exit 2
fi

SEED_OWNER_USER_ID="${SEED_OWNER_USER_ID:-user_local_dev_owner}"
if ! [[ "$SEED_OWNER_USER_ID" =~ ^user_[A-Za-z0-9_]+$ ]]; then
  echo 'SEED_OWNER_USER_ID must match ^user_[A-Za-z0-9_]+$' >&2
  exit 2
fi

cd "$(dirname "$0")/.."
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
sed "s/__OWNER_USER_ID__/$SEED_OWNER_USER_ID/g" infra/seed/dev.sql > "$tmp"
pnpm exec wrangler d1 execute DB --local -c apps/query/wrangler.toml --persist-to .wrangler/state --file "$tmp"

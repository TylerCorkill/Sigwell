#!/usr/bin/env bash
# Idempotent bootstrap of the Cloudflare resources Sigwell needs (T03).
# Creates R2 buckets, D1 databases, R2 lifecycle rules and the Pages project.
# Does NOT deploy or set secrets. Never enables public access on a bucket.
# Requires `wrangler login` (or CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID).
set -euo pipefail

cd "$(dirname "$0")/.."
WRANGLER="pnpm exec wrangler"

# Run a wrangler command; tolerate "already exists" so re-runs exit 0.
create_if_missing() {
  local out
  if out=$("$@" 2>&1); then
    echo "$out"
  elif grep -qiE "already exists|already taken|name is already in use" <<<"$out"; then
    echo "  (already exists, skipping)"
  else
    echo "$out" >&2
    return 1
  fi
}

# "<bucket> <database>" per environment (no associative arrays: macOS ships bash 3.2).
for pair in "pulse-events-preview pulse-meta-preview" "pulse-events pulse-meta"; do
  set -- $pair
  bucket=$1
  db=$2
  echo "== R2 bucket $bucket"
  create_if_missing $WRANGLER r2 bucket create "$bucket"
  echo "== R2 lifecycle rules"
  $WRANGLER r2 bucket lifecycle set "$bucket" --file infra/r2-lifecycle.json
  echo "== D1 database $db"
  create_if_missing $WRANGLER d1 create "$db"
done

echo "== Pages project pulse-dashboard"
create_if_missing $WRANGLER pages project create pulse-dashboard --production-branch main

echo
echo "Paste these D1 database_ids into apps/collector/wrangler.toml and apps/query/wrangler.toml:"
$WRANGLER d1 list --json | node -e '
  const dbs = JSON.parse(require("fs").readFileSync(0, "utf8"));
  for (const name of ["pulse-meta-preview", "pulse-meta"]) {
    const d = dbs.find((x) => x.name === name);
    console.log(`  ${name}: ${d ? d.uuid : "NOT FOUND"}`);
  }
'

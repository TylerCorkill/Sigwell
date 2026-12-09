#!/usr/bin/env bash
# T32: starts both Workers (collector :8787, query :8788) on one local persist dir, after applying
# the D1 migrations and the e2e/load seed. Playwright's webServer runs this from the repo root.
#   CI: starts from a clean state. Locally the state in .wrangler/e2e-state is kept between runs.
set -euo pipefail
cd "$(dirname "$0")/../../.."

STATE=.wrangler/e2e-state
DB=pulse-meta-dev
CFG=apps/query/wrangler.toml

if [ -z "${E2E_CLERK_USER_ID:-}" ]; then
  echo "E2E_CLERK_USER_ID is empty: set it in tests/e2e/.env (the Clerk dev user's id, user_...)" >&2
  exit 1
fi
if ! [[ "$E2E_CLERK_USER_ID" =~ ^user_[A-Za-z0-9_]+$ ]]; then
  echo 'E2E_CLERK_USER_ID must match ^user_[A-Za-z0-9_]+$' >&2
  exit 1
fi

if [ -n "${CI:-}" ]; then rm -rf "$STATE"; fi
mkdir -p .wrangler

pnpm exec wrangler d1 migrations apply "$DB" --local -c "$CFG" --persist-to "$STATE"
sed "s/__E2E_CLERK_USER_ID__/$E2E_CLERK_USER_ID/g" tests/e2e/setup/seed-dev.sql > .wrangler/e2e-seed.sql
pnpm exec wrangler d1 execute "$DB" --local -c "$CFG" --persist-to "$STATE" --file .wrangler/e2e-seed.sql

PULSE_PERSIST_DIR="$STATE" exec pnpm dev:workers

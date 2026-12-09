#!/bin/sh
# Fails if generated/ differs from what `build` emits.
set -e
cd "$(dirname "$0")/.."
pnpm run build
if [ -n "$(git status --porcelain -- generated)" ]; then
  echo "generated/ is out of date: run 'pnpm --filter @analytics/query-spec build' and commit" >&2
  git status --short -- generated >&2
  exit 1
fi

#!/bin/sh
# Fails if schema/ or generated/ differ from what `build` emits (stale, untracked or deleted files).
set -e
cd "$(dirname "$0")/.."
pnpm run build
if [ -n "$(git status --porcelain -- schema generated)" ]; then
  echo "schema/ or generated/ is out of date: run 'pnpm --filter @analytics/spec build' and commit" >&2
  git status --short -- schema generated >&2
  exit 1
fi

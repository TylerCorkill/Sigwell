---
type: adr
project: "[[sigwell]]"
summary: "Each Worker has its own wrangler.toml (apps/collector, apps/query) instead of doc 00's single infra/wrangler.toml, with top-level = dev (-dev resource names) and every binding repeated in preview and production."
status: accepted
date: 2026-12-09
supersedes:
superseded_by:
---
# One wrangler config per Worker, with dev, preview and production environments

## Context
Doc 00 §6 proposed a single `infra/wrangler.toml`. Wrangler needs one config file per Worker, because each has its own `name` and `main`. Bindings aren't inherited by `[env.*]` blocks (T03, XTT-11).

## Decision
- `apps/collector/wrangler.toml` and `apps/query/wrangler.toml`.
- **Top level = dev,** with `-dev` resource names and no routes, so `wrangler dev` never touches production.
- `[env.preview]` and `[env.production]` each repeat every binding and set `name` explicitly.
- The real domain lives in those two files plus `infra/README.md`.

## Alternatives considered
- **A single `infra/wrangler.toml`.** Wrangler doesn't support it for two Workers.

## Consequences
- Every binding change is made three times per Worker.
- Deploys must always pass `--env` ([[0024-github-actions-and-wrangler-ci]]).

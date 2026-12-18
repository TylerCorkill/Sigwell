---
type: adr
project: "[[sigwell]]"
summary: "One GitHub Actions workflow runs lint, typecheck, test, build, D1 migrations and wrangler deploys; e2e is skipped until E2E_ENABLED=true and deploys until CLOUDFLARE_ACCOUNT_ID is set."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# GitHub Actions and wrangler for CI and deploys, gated by repo variables

## Context
CI and deploys need to cost $0 within free minutes ([08](../08-stack-decisions.md) #19). The repo was set up and CI-green before any Cloudflare or Clerk account existed.

## Decision
- One workflow, `.github/workflows/ci.yml`: test → build WASM → D1 migrations → deploy, with previews per PR.
- `wrangler deploy` always runs with `--env preview` or `--env production`; there is no bare `deploy` script.
- The **end-to-end job is skipped, not failed,** until the repo variable `E2E_ENABLED` is `true`. **Deploy jobs are skipped** until `CLOUDFLARE_ACCOUNT_ID` is set, and they never run for PRs from forks.

## Alternatives considered
- **Letting jobs fail until secrets exist.** CI would stay red on every push until the accounts were set up.
- For the CI tool itself, doc 08 records only the option chosen, which matched the recommendation. The other options offered in the stack decisions round aren't recorded.

## Consequences
- `main` is green without any accounts. Setting the variables is the switch that turns on the e2e and deploy jobs ([doc 11](../11-setup-guide.md) Parts 7 and 10).

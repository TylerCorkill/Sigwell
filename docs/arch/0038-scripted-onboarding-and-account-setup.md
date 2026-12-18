---
type: adr
project: "[[sigwell]]"
summary: "Local onboarding and the one-time account setup are idempotent, dependency-free Node scripts in scripts/setup (pnpm onboard, pnpm infra:*), sharing one Clerk dev instance whose secret key comes from the 1Password CLI or a hidden prompt, with secrets never written to disk."
status: accepted
date: 2026-12-10
supersedes:
superseded_by:
---
# Script onboarding and account setup instead of a manual guide

## Context

After v0 was merged, the only route from a fresh clone to a running app was [doc 11](../11-setup-guide.md), a 525-line manual checklist. It mixed two different jobs:

- **Every new team member, every time** (old Parts 0–3):
  - get Clerk keys;
  - hand-write four git-ignored env files (`apps/query/.dev.vars`, `apps/collector/.dev.vars`, `apps/dashboard/.env.local`, `tests/e2e/.env`);
  - reformat the Clerk JWT PEM onto one line with `\n` breaks;
  - copy their Clerk user id into the seed command;
  - migrate, seed, build the SDK and start two terminals.
- **The owner, once** (old Parts 4–11): Cloudflare resources and the `TODO(T03)` placeholders in both `wrangler.toml` files, Worker secrets, GitHub secrets and variables, the Clerk webhook, preview seeding, the CI e2e job and the load-test settings.

Each hand step was a chance for a silent mistake, and the "If something goes wrong" table existed because they happened. One example is a publishable key and secret key from different Clerk instances, which shows up only as `401`s after sign-in. Another is a multi-line PEM in `.dev.vars`. The goal is to make onboarding new team members fast and repeatable.

Writing the scripts also showed that the guide's own Part 4 command was wrong. Plain `wrangler types` regenerates the collector's bindings without the query config, which breaks the collector's typecheck. The packages' `cf-typegen` scripts are correct.

## Decision

Script everything that doesn't need a vendor's web dashboard. The scripts are in `scripts/setup/`, are run from the repo root through root `package.json` scripts, and are idempotent: a rerun changes only what is missing or wrong.

**Team members** (no Cloudflare access needed):
- `pnpm onboard`:
  - checks tools and ports;
  - gets the shared Clerk dev secret key;
  - fetches the JWT public key from Clerk's Backend API (`GET /v1/jwks`, converted from JWK to PEM) and checks it matches the publishable key's instance;
  - writes the env files;
  - finds the member's Clerk user by email;
  - migrates and seeds the local D1 and builds the SDK.
- `pnpm onboard:check`: read-only diagnosis that prints the fix for each problem.
- `pnpm onboard:e2e`: the Clerk test user and the e2e env files.
- `pnpm dev:all`: both Workers and the dashboard in one terminal.
- `pnpm team:invite <email>`: the owner adds a member. Sign-up on the dev instance stays Restricted.

**Owner, once:**
- `pnpm infra:cloudflare`: wraps `scripts/cf-bootstrap.sh`, then fills the T03 placeholders and runs `cf-typegen`.
- `pnpm infra:secrets <env>`.
- `pnpm infra:github [--e2e]`.
- `pnpm infra:preview-seed`.
- `pnpm infra:load-env`.

Steps that only a vendor dashboard can do are printed as checklists at the point they're needed, and [doc 11](../11-setup-guide.md) keeps the full manual steps as Appendix A.

Choices within the decision:

- **One shared Clerk development instance.**
  - Its `pk_test_` key is committed in `apps/query/wrangler.toml`. It is public by design, so members don't need to enter it.
  - The `sk_test_` key is read with the 1Password CLI from `op://Pulse/Clerk dev/secret key` (overridable with `PULSE_OP_CLERK_SK`), or pasted into a hidden prompt when `op` is unavailable.
  - The JWT key and user ids are derived from it, never copied by hand.
- **Owner secrets are prompted for each time** with hidden input and passed on stdin to `wrangler secret bulk` and `gh secret set`. They are never written to disk or printed.
  - The one exception is `scripts/load/.env`, which the existing load scripts read.
  - Non-secret answers (domain, account id, D1 ids) go in a git-ignored `.sigwell-setup.json` (an older `.pulse-setup.json` is still read).
- **Node built-ins only, plain `.mjs`**, so `pnpm onboard` can run before `pnpm install`. The pure helpers in `scripts/setup/lib.mjs` (env-file editing, PEM and JWK conversion, wrangler.toml patching) are unit-tested in `lib.test.mjs` against the real configs.
- **Safety defaults:**
  - `infra:*` scripts take `--dry-run`.
  - Without a terminal, every confirmation answers no unless `PULSE_YES=1` is set, so nothing optional happens unattended (for example a browser download or a remote D1 write).
  - `CLOUDFLARE_ACCOUNT_ID` is set last because it turns the deploy jobs on ([[0024-github-actions-and-wrangler-ci]]).
- **Names:** `onboard` and `onboard:check` rather than `setup` and `doctor`, because `pnpm setup` and `pnpm doctor` are built-in pnpm commands that would run instead of the repo's scripts.

## Alternatives considered

The user chose these options when the plan was made (2026-12-10):

- **Keep the manual guide and improve its wording.** This doesn't remove the error-prone steps: the PEM reformatting, user-id copying, and keys from mismatched instances.
- **Always prompt for the Clerk secret key, with no 1Password.** This is simpler, but the owner has to hand the key to every new member. 1Password is used when present, and the prompt remains the fallback.
- **A Clerk development instance per member.** This needs no shared secret, but adds a Clerk signup plus manual dashboard setup (sign-in options, Restricted mode, keys) for every person, which is the opposite of streamlining.
- **Keep the `pk_test_` key out of the repo** and have each member enter it. That's one more value per person for a key that isn't secret.
- **Read owner secrets from a git-ignored env file** for faster reruns. This was rejected because it leaves plain-text secrets on disk.
- **Script only member onboarding** and leave the account parts manual. This was rejected: the one-time setup has the most steps and its own copy-paste risks (placeholder ids, secret formats, the order of GitHub variables).

## Consequences

- **Onboarding a new member is now two commands.**
  - The owner runs `pnpm team:invite <email>`.
  - The member runs `pnpm onboard`, then `pnpm dev:all`.
  - The member needs repo access, Node 26 and either the 1Password vault or the key from the owner.
- **The scripts are now the source of truth for setup.** A change to env files, bindings or Clerk config has to update `scripts/setup` (and `onboard:check`), not just doc 11. The manual appendix can drift from the scripts.
- **The scripts depend on vendor APIs:**
  - Clerk Backend API endpoints (`/v1/jwks`, `/v1/users`, `/v1/invitations`);
  - `wrangler whoami --json`, `d1 list --json` and `secret bulk`;
  - `gh secret set` reading stdin.

  A change in any of these breaks the scripts rather than a human step.
- **Everyone shares one Clerk dev instance.** Its secret key reaches every member's laptop, so rotate it when someone leaves. Production keys are never in this path.
- **Test coverage is partial.**
  - The scripts were tested against a stub Clerk server and with fake `wrangler`/`gh` commands, so nothing reached real accounts.
  - The first real run against Clerk, Cloudflare and GitHub is the true end-to-end check.
  - The 1Password path and the hidden prompt were not exercised in automated tests.

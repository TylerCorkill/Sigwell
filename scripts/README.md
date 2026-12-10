# scripts

One-off scripts (e.g. `delete-user.sql`, v1). See doc 00 §6.

## setup

Onboarding and one-time account setup; the order is in `docs/11-setup-guide.md`. All are Node scripts with no dependencies, safe to rerun.

| Command                                    | Who      | What                                                                                                    |
| ------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------- |
| `pnpm onboard`                             | everyone | Local setup: env files, Clerk keys (1Password or prompt), your Clerk user, local DB and seed, SDK build |
| `pnpm onboard:check`                       | everyone | Read-only check of the local setup, with a fix for each problem                                         |
| `pnpm onboard:e2e`                         | everyone | Clerk test user and the e2e env files; asks before the Playwright download                              |
| `pnpm dev:all` / `pnpm dev:events`         | everyone | Start both Workers and the dashboard / send 15 test events locally                                      |
| `pnpm team:invite <email>`                 | owner    | Add a person to the Clerk dev instance (sign-up is restricted)                                          |
| `pnpm infra:cloudflare`                    | owner    | `cf-bootstrap.sh`, then fill the T03 placeholders, regenerate types, typecheck                          |
| `pnpm infra:secrets <preview\|production>` | owner    | Worker secrets via `wrangler secret bulk` on stdin; `--only NAME`                                       |
| `pnpm infra:github [--e2e]`                | owner    | GitHub variables and secrets; `CLOUDFLARE_ACCOUNT_ID` last                                              |
| `pnpm infra:preview-seed`                  | owner    | e2e and load projects into the preview D1 (asks first)                                                  |
| `pnpm infra:load-env`                      | owner    | `scripts/load/.env` for the load test                                                                   |

The `infra:*` scripts take `--dry-run`. Secrets can also come from `PULSE_SECRET_<NAME>` env vars, and the Clerk dev key from `PULSE_CLERK_SECRET_KEY` or the 1Password reference in `PULSE_OP_CLERK_SK` (default `op://Pulse/Clerk dev/secret key`). `PULSE_YES=1` answers yes to every question; without a terminal every question is answered no. Unit tests: `scripts/setup/lib.test.mjs`.

## merge-check

`pnpm merge-check` runs after every merge in a multi-agent build (see `docs/12-multi-agent-builds.md`). It runs four checks; name some to run only those:

- `typecheck`: lint and typecheck every package with `--force` (no Turbo cache).
- `todos`: fails on a `TODO(Tnn)` whose ticket is already merged. Accepted ones go in `merge-check-allow.txt` with a reason.
- `deps`: fails on two majors of `@clerk/*`, `@sentry/*` or `wrangler` in the lockfile, and on a deprecated direct dependency (queries npm). Known deprecations go in `merge-check-allow.txt`.
- `clean-test`: runs the tests in a fresh worktree of `HEAD`, so commit first. Extra Turbo args go after `--`, for example `pnpm merge-check clean-test -- --filter=!@analytics/charts` when the local ChromeDriver doesn't match Chrome.

CI runs `typecheck todos deps` on every push.

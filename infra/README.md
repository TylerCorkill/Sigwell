# infra

Cloudflare resources, wrangler config and runbook for Pulse (T03). D1 migrations live in `migrations/` (T07 adds the SQL).

## Status: provisioned (2026-12-10)

Pulse runs on the owner's Free-plan Cloudflare account on `zeep.ooo`. `pnpm infra:cloudflare` (`scripts/setup/cloudflare.mjs`, which runs `scripts/cf-bootstrap.sh`) created the buckets, D1 databases and Pages project and filled the real ids into both `wrangler.toml` files. Every route is enabled, and both environments are deployed by CI (T02).

Checked on 2026-12-10:

- `bash scripts/smoke.sh preview` and `production` (with `PUBLIC_DOMAIN=zeep.ooo`) pass all six checks.
- `pulse-events` and `pulse-events-preview` have the lifecycle rules (abort incomplete multipart uploads after 7 days, expire `incoming/` after 30 days).
- Pages custom domains `app.zeep.ooo` and `app-preview.zeep.ooo` serve the dashboard (the project's host is `pulse-dashboard-9bi.pages.dev`).
- Cloudflare Access is **not** set up: Zero Trust onboarding asks for a payment method (T04 C2). Previews are protected only by Clerk sign-in, and `PREVIEW_ACCESS_ENABLED=false`.

To set up a new account, follow `docs/11-setup-guide.md`.

## Resources

| Resource                | Binding                              | dev (local)                                               | preview                                                       | production                                            |
| ----------------------- | ------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------- |
| Collector Worker        | -                                    | `pulse-collector-dev` on `localhost:8787`                 | `pulse-collector-preview` on `ingest-preview.zeep.ooo`        | `pulse-collector` on `ingest.zeep.ooo`                |
| Query Worker            | -                                    | `pulse-query-dev` on `localhost:8788`                     | `pulse-query-preview` on `app-preview.zeep.ooo/api/*`         | `pulse-query` on `app.zeep.ooo/api/*`                 |
| R2 bucket (private)     | `EVENTS_BUCKET`                      | `pulse-events-dev` (local only)                           | `pulse-events-preview`                                        | `pulse-events`                                        |
| Durable Object          | `LIVE_DO` -> `LiveDO`                | collector `script_name = pulse-query-dev`                 | `pulse-query-preview`                                         | `pulse-query`                                         |
| Analytics Engine        | `EVENTS_AE`                          | `pulse_events_dev`                                        | `pulse_events_preview`                                        | `pulse_events`                                        |
| D1 database             | `DB`                                 | `pulse-meta-dev` (`00000000-0000-0000-0000-000000000000`) | `pulse-meta-preview` (`2f0a97dd-2e49-4cc8-86c9-59550f8aa870`) | `pulse-meta` (`538c30d6-36cd-4345-8ad3-cd7f8a933d87`) |
| Rate limiter, collector | `INGEST_RL_LOW` (10 / 10 s)          | ns `9003`                                                 | ns `1103`                                                     | ns `1003`                                             |
| Rate limiter, collector | `INGEST_RL_STANDARD` (100 / 10 s)    | ns `9001`                                                 | ns `1101`                                                     | ns `1001`                                             |
| Rate limiter, collector | `INGEST_RL_HIGH` (500 / 10 s)        | ns `9004`                                                 | ns `1104`                                                     | ns `1004`                                             |
| Rate limiter, collector | `INGEST_AUTH_RL` (60 / 10 s, per IP) | ns `9005`                                                 | ns `1105`                                                     | ns `1005`                                             |
| Rate limiter, query     | `API_RATE_LIMITER`                   | ns `9002`                                                 | ns `1102`                                                     | ns `1002` (300 / 60 s, placeholder, T17/T19)          |
| Pages project           | -                                    | Vite on `localhost:5173`                                  | branch `preview` -> `app-preview.zeep.ooo`                    | `pulse-dashboard`, branch `main` -> `app.zeep.ooo`    |

Rate-limit namespace ids are arbitrary and only need to be unique within the Cloudflare account. AE datasets are created on first `writeDataPoint`. Top-level wrangler config (no `--env`) is **dev**; never run `wrangler deploy` without `--env` (use `pnpm --filter @analytics/<app> deploy:preview` / `deploy:production`). Bindings are not inherited by `[env.*]`, so each env repeats them.

Account id: **TODO (`wrangler whoami`)**. `app.` routing option in use: **Worker route `app.zeep.ooo/api/*` (not yet verified)**; fallback if it does not win over Pages: a Pages Function `apps/dashboard/functions/api/[[path]].ts` forwarding to a service binding `QUERY` -> `pulse-query`.

## Local development

Supported: macOS, Linux, Windows via WSL (scripts need `sh`). Ports **8787, 8788, 9229, 9230 must be free**; a Worker on any other port is a setup error (stop the other process and restart).

```sh
pnpm dev:workers     # query on 8788, collector on 8787, shared state in .wrangler/state
curl localhost:8787/healthz
curl localhost:8788/api/healthz
curl localhost:8787/healthz/do   # {"ok":true,"do":"pong"} via the wrangler dev registry
```

`PULSE_PERSIST_DIR=.wrangler/e2e-state pnpm dev:workers` uses another state dir (relative to repo root, or absolute). Per-app `pnpm --filter @analytics/<app> dev` always uses `../../.wrangler/state`. Local D1 commands need the same flag, e.g. `wrangler d1 migrations apply pulse-meta-dev --local -c apps/query/wrangler.toml --persist-to .wrangler/state`.

Note: `dev:workers` starts the collector 6 s after the query Worker. Starting both `wrangler dev` processes at the same instant against a fresh shared state dir makes miniflare's shared SQLite files collide (`SQLITE_BUSY`) and one process dies. The two processes are still separate (no multi-config `-c a -c b`).

Secrets locally: copy `apps/<app>/.dev.vars.example` to `.dev.vars` (gitignored). Empty values are fine for the stubs.

## Secrets

Never put secret values in the repo. Set with `wrangler secret put <NAME> --env <preview|production> -c apps/<app>/wrangler.toml`.

| Secret                                                      | Worker           | Value now                         | Real value set by  |
| ----------------------------------------------------------- | ---------------- | --------------------------------- | ------------------ |
| `CLERK_JWT_KEY`, `CLERK_SECRET_KEY`, `CLERK_WEBHOOK_SECRET` | query            | literal `unset`                   | T17                |
| `SENTRY_DSN`                                                | collector, query | literal `unset`                   | T08                |
| `CF_AE_API_TOKEN`                                           | query            | real token (name `pulse-ae-read`) | this runbook, once |

Creating `CF_AE_API_TOKEN`: dashboard -> My Profile -> API Tokens -> Create Token -> Custom token, name `pulse-ae-read`, permission _Account -> Account Analytics -> Read_ only, resources _Include -> this account_, no IP filter, no TTL. Pipe the value straight into `wrangler secret put CF_AE_API_TOKEN` for both envs (same token is fine). If lost, roll it in the dashboard and put it again.

## Deploy order

Query before collector (the collector's `LIVE_DO` binding points at the query Worker's class):

```sh
pnpm exec wrangler deploy --env production -c apps/query/wrangler.toml
pnpm exec wrangler deploy --env production -c apps/collector/wrangler.toml
# same with --env preview
pnpm exec wrangler pages deploy infra/pages-placeholder --project-name pulse-dashboard --branch main
pnpm exec wrangler pages deploy infra/pages-placeholder --project-name pulse-dashboard --branch preview
```

## Domains

- `ingest.zeep.ooo` / `ingest-preview.zeep.ooo`: Worker custom domains (wrangler creates DNS on deploy once `routes` is enabled).
- `app.zeep.ooo`: Pages custom domain on `pulse-dashboard` (dashboard -> Workers & Pages -> Custom domains) plus the query Worker route `app.zeep.ooo/api/*`.
- `app-preview.zeep.ooo`: add as a Pages custom domain, point its DNS CNAME at the project's own `*.pages.dev` host (Cloudflare may add a suffix: this account's is `pulse-dashboard-9bi.pages.dev`) until it is Active, then change the target to `preview.<that host>`, proxied. Plus route `app-preview.zeep.ooo/api/*`.
- `clerk.zeep.ooo` DNS is T17.
- Buckets stay private: do not enable the `r2.dev` URL or attach a custom domain to a bucket.

## Cloudflare Access (preview only)

One Access application for `app-preview.zeep.ooo` and `*.pulse-dashboard-9bi.pages.dev`, policy Allow / Emails / owner's login email. The owner does Zero Trust onboarding. It needed a payment method, so it was skipped: previews protected only by Clerk sign-in. `ingest-preview` stays public. Production has no Access.

## R2 lifecycle

`r2-lifecycle.json`: `incoming/` deleted after 30 d, `rejected/` after 90 d, abort multipart after 7 d. `archive/` is kept forever. Applied by the bootstrap script with `wrangler r2 bucket lifecycle set` (available in the pinned wrangler 4.x).

## CI/CD (T02)

One workflow, `.github/workflows/ci.yml`, with shared setup in `.github/actions/setup/action.yml`. Jobs: `ci` (every PR and push to `main`: format, `turbo run lint typecheck test build`, wrangler dry-run for both Workers), `deploy-preview` (same-repo PRs; fork PRs are skipped), `deploy-production` (push to `main`). Both deploy jobs need `ci` and are skipped while the repo variable `CLOUDFLARE_ACCOUNT_ID` is unset, so the workflow is green before any Cloudflare setup. Production order: D1 migrations, query Worker, collector Worker, dashboard (skipped until `apps/dashboard/vite.config.ts` exists), `scripts/smoke.sh production`. Rust steps are skipped until `packages/charts/rust-toolchain.toml` exists (T23).

### GitHub secrets and variables (repo level, no Environments)

| Name                                                                    | Kind      | Value                                                                     |
| ----------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`                                                  | secret    | token `pulse-ci-deploy` (below)                                           |
| `CLOUDFLARE_ACCOUNT_ID`                                                 | variable  | account id; setting it turns the deploy jobs on                           |
| `PUBLIC_DOMAIN`                                                         | variable  | real domain, no scheme or subdomain                                       |
| `PREVIEW_ACCESS_ENABLED`                                                | variable  | `true` if Access protects previews, else `false`                          |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`                        | secrets   | service token `pulse-ci-preview`; only when `PREVIEW_ACCESS_ENABLED=true` |
| `PREVIEW_VITE_CLERK_PUBLISHABLE_KEY`, `PROD_VITE_CLERK_PUBLISHABLE_KEY` | variables | empty until T17/T27                                                       |
| `PREVIEW_VITE_SENTRY_DSN`, `PROD_VITE_SENTRY_DSN`                       | variables | empty until T08                                                           |

Set with `gh secret set CLOUDFLARE_API_TOKEN` (paste at the prompt) and `gh variable set CLOUDFLARE_ACCOUNT_ID --body <id>`.

`pulse-ci-deploy` (My Profile -> API Tokens -> Custom token, no TTL): Account: Workers Scripts Edit, D1 Edit, Cloudflare Pages Edit, Account Settings Read; Zone (project zone only): Workers Routes Edit, DNS Read; User: User Details Read. On `Authentication error [code: 10000]` add the permission the wrangler log names, never "All".

`pulse-ci-preview` (only with Access): Zero Trust -> Access -> Service Auth -> Create service token, non-expiring; add a Service Auth policy including it to the preview Access application.

### Branch protection

Not set up (needs the owner's repo and a paid plan on private repos). Try `gh api -X PUT repos/<owner>/<repo>/branches/main/protection` with `{"required_status_checks":{"strict":false,"contexts":["ci"]},"enforce_admins":false,"required_pull_request_reviews":null,"restrictions":null}`. If GitHub answers 403 "Upgrade to GitHub Pro or make this repository public", leave it: branch protection is unavailable on the current plan; production deploy still requires the `ci` job to pass (`needs: ci`).

### Scripts

- `bash scripts/smoke.sh <preview|production>`: checks `/healthz`, `/healthz/do` and `/api/healthz`; needs `PUBLIC_DOMAIN` (plus the Access variables for preview with Access).
- `bash scripts/reset-preview-db.sh`: drops all preview D1 tables and reapplies migrations. Only from a clean, up-to-date `main`; takes no arguments; preview only.

### Rollback

- Workers: `pnpm exec wrangler rollback --env production -c apps/<app>/wrangler.toml`. D1 migrations are forward-only: fix with a new migration.
- Pages: dashboard -> `pulse-dashboard` -> Deployments -> "Rollback to this deployment".

### Budget

GitHub Free: 2,000 Actions minutes per month for private repos. Targets: `ci` under 8 min warm, deploy jobs under 4 min. If usage passes 1,500 min, add `paths-ignore: ['docs/**', 'tickets/**', '**/*.md']` (docs-only PRs then need a no-op `ci` job if branch protection is on).

First 5 run durations: not recorded yet (no workflow has run).

## Observability (T08)

Status (2026-12-18): **done.** Sentry org `sigwell`, projects `sigwell-workers` and `sigwell-dashboard` (display names `pulse-workers` / `pulse-dashboard`), free Developer plan. All six account steps below pass:

1. Projects and settings: Data Scrubber, Use Default Scrubbers and Prevent Storing of IP Addresses on in both projects; Spike Protection on; alert rule "A new issue is created" emails the owner in both projects; `sigwell-dashboard` filters browser-extension and legacy-browser errors. CI token `sigwell-ci` (organization token). Secrets and variables as in the table below; the preview `SENTRY_DEBUG_TOKEN` was regenerated on 2026-12-18 and is in the owner's password manager.
2. Preview debug errors (PR #18): source-mapped frames `apps/query/src/index.ts:56` and `apps/collector/src/index.ts:19`, tags `service`, `environment: preview`, `release` = commit. The event JSON has no cookie, authorization, debug header or user; after IP storage was turned off, no `user.ip_address` either (only a country-level `geo`).
3. LiveDO (PR #19, closed unmerged): a throw in LiveDO's `fetch` was reported as `service: live-do`, but a throw in an RPC method only as `service: query`, because `@sentry/cloudflare` wraps Durable Object RPC methods only with `enableRpcTracePropagation`. PR #21 sets it for `live-do` (with `rpcTracePropagationBindings: []`); after it, the RPC throw is reported as `service: live-do` at `src/live/live-do.ts:66`.
4. Production: both debug URLs answer `404`.
5. Workers Logs: the collector logged only `POST /v1/batch`; PR #20 added one `request` line per request. A preview batch line found by `requestId` holds `service`, `env`, `requestId`, route and counts, and no IP, cookie, authorization or write key (only `writeKeyId`).
6. After merging PR #18: the production deploy uploaded Worker and dashboard source maps under release `82f881c`; dashboard `.map` URLs are not served (the SPA fallback answers instead). Sentry lists a release only once an event arrives for it.

### Workers Logs

Both Workers have `[observability] enabled = true`, `head_sampling_rate = 1` and `invocation_logs = false` in the top-level block and in each `[env.*]` block (not inherited). `invocation_logs = false` because Cloudflare's automatic per-request log can carry headers and the `cf` object (client IP). Our own structured line from `@analytics/obs` replaces it (format and rules: `packages/obs/README.md`).

Find logs: dashboard -> Workers & Pages -> `pulse-collector-preview` (or `pulse-query-preview`, `pulse-collector`, `pulse-query`) -> Logs. Filter on a JSON key: `requestId = <X-Request-Id response header>` follows one request; `batchKey = <key>` follows a batch from the collector line to the LiveDO line; `projectId`, `service`, `env`, `status` also work.

After the first preview deploy, open one request in the Logs UI and check that no field holds an IP, `cookie`, `authorization` or a write key. If one does, fix the cause and note it here. Workers Logs on Workers Free (read 2026-12-18 from Cloudflare's Workers Logs limits and Observability pricing pages): 0.5 GB of Observability ingestion per day per account, shared across Observability products; at the limit new events are dropped until 00:00 UTC; 7 days retention. Workers Paid: 50 GB per billing cycle included, 7 days retention.

### Sentry

Two projects in one org (free Developer plan): `sigwell-workers` (platform Cloudflare Workers; both Workers and LiveDO, told apart by the `service` tag `collector` / `query` / `live-do` and by `environment`) and `sigwell-dashboard` (platform React). In each: Security & Privacy -> Data Scrubber on, Use Default Scrubbers on, Prevent Storing of IP Addresses on; Spike Protection on; alert rule "A new issue is created" -> email the owner; on `sigwell-dashboard` also Inbound Filters for browser extensions and legacy browsers. Quota (read 2026-12-18 from sentry.io/pricing): 5,000 errors per month on the free Developer plan.

Errors only: `tracesSampleRate: 0`, transactions dropped. Events pass through `scrubEvent` (no user, cookies, body, query string, most headers, frame vars; write keys replaced with `[key]`).

### Secrets and variables

| Where                                                   | Name                                                      | Value                                                              |
| ------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------ |
| `pulse-collector`, `pulse-query` (preview + production) | `SENTRY_DSN` (Worker secret, replaces `unset`)            | DSN of `sigwell-workers` (same for both Workers)                   |
| `pulse-collector`, `pulse-query` (**preview only**)     | `SENTRY_DEBUG_TOKEN` (Worker secret)                      | `openssl rand -hex 16`; keep in the password manager               |
| Worker var, set by the deploy scripts                   | `SENTRY_RELEASE`                                          | `${GITHUB_SHA:-local}` via `wrangler deploy --var`                 |
| GitHub variables                                        | `PREVIEW_VITE_SENTRY_DSN`, `PROD_VITE_SENTRY_DSN`         | DSN of `sigwell-dashboard` (DSNs are public by design)             |
| GitHub secret / variable                                | `SENTRY_AUTH_TOKEN` / `SENTRY_ORG`                        | Sentry organization token `sigwell-ci` (scope `org:ci`) / org slug |
| local `apps/*/.dev.vars`                                | `SENTRY_DSN=` (empty = Sentry off), `SENTRY_DEBUG_TOKEN=` |                                                                    |

Set a Worker secret with `pnpm exec wrangler secret put SENTRY_DSN --env <env> -c apps/<app>/wrangler.toml`. If `sentry-cli sourcemaps upload` returns 403 with the organization token, create a personal token with scopes `project:releases` and `project:write`, store it in the same secret, and note here which kind is used.

### Debug endpoints

`GET /__debug/sentry` (collector) and `GET /api/__debug/sentry` (query) throw `Error('sentry debug')` only when `ENVIRONMENT !== 'production'`, the secret `SENTRY_DEBUG_TOKEN` is set and the request header `x-pulse-debug` equals it; otherwise `404`. Set the secret on preview only, so the public preview URL cannot burn the Sentry quota and production is always `404`.

```
curl -H "x-pulse-debug: $SENTRY_DEBUG_TOKEN" https://ingest-preview.<domain>/__debug/sentry   # 500 + a Sentry issue
```

### CI

Each Worker's `deploy:<env>` script builds with `wrangler deploy --dry-run --outdir dist-deploy` (`upload_source_maps = true` in the wrangler files makes it write the `.map` files), runs `sentry-cli sourcemaps inject dist-deploy` to add Sentry debug IDs, then deploys that same bundle with `--no-bundle`, so the running code and the uploaded maps match by debug ID (query and collector both emit `index.js`, so name-based matching would collide). The deploy jobs then run `SENTRY_PROJECT=$SENTRY_ORG/sigwell-workers sentry-cli sourcemaps upload --release $GITHUB_SHA apps/<app>/dist-deploy` (skipped while `SENTRY_AUTH_TOKEN` is empty). Dashboard (once `vite.config.ts` exists): built with `VITE_SENTRY_RELEASE=$GITHUB_SHA` and `build.sourcemap: 'hidden'`, maps uploaded to `sigwell-dashboard`, then `dist/**/*.map` deleted before `wrangler pages deploy`.

### Account steps (T08, all done 2026-12-18)

1. Create the two Sentry projects and apply the settings above; create `sigwell-ci` token; set the GitHub secret/variables and the Worker secrets.
2. Deploy preview; run both debug curls; check tags `service` / `environment`, `release` = commit, source-mapped stack trace, and that the event JSON has no cookie, authorization, IP or user.
3. Temporarily make a LiveDO method throw on preview, confirm the `service: live-do` issue, revert.
4. Deploy production; both debug URLs answer `404`.
5. Check the Workers Logs UI (filter by `requestId`; no IP / cookie / authorization / key in any field); record the Workers Logs and Sentry quotas.
6. After a merge: release named after the commit SHA with source maps in `sigwell-workers`; `curl -I https://app.<domain>/assets/<any>.js.map` is 404 once the dashboard exists.

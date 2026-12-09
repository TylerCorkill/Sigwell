# 11 — Setup guide: from placeholders to a running v0

The v0 code is merged and CI is green, but nothing is connected to a real account yet. This guide takes you through every account step in order. Each part ends with a check so you know it worked before you move on.

Parts 1–3 need only a free Clerk account and run everything on your laptop. Parts 4–9 put Pulse on Cloudflare. Parts 10–12 are the measurements and hardware checks that close the v0 tickets.

More detail on each area lives in `infra/README.md` (Cloudflare, CI, Sentry), `packages/auth/README.md` (Clerk), `tests/e2e/README.md` and `scripts/load/README.md`. This guide puts them in one order.

**Never commit** `.dev.vars`, `.env`, `.env.local`, `.env.e2e.local` or any key, token or PEM. They are all git-ignored; keep it that way.

---

## Part 0 — Before you start

1. Pick the domain you will use (called `<domain>` below, for example `pulse.dev`). You need to be able to change its nameservers.
2. Tools on your machine: `pnpm install` done, `gh auth status` logged in to the repo's account. Docker Desktop is only needed for Part 12.
3. Stop the old Vite process left from development, if it is still running: `kill 46775`.

---

## Part 1 — Clerk development instance

This is enough to sign in locally and to run every end-to-end test.

1. Sign up at clerk.com and create an application named **Pulse**.
2. **Sign-in options** (development instance): turn on **GitHub** and **Google**. Also turn on **Email → verification code**: the automated tests sign in with it. Turn off password and username. (Production in Part 9 stays GitHub + Google only.)
3. **Restrictions → Sign-up mode: Restricted.** Strangers can't create accounts; you add people yourself.
4. **Users → Create user** twice:
   - yourself, with the GitHub or Google email you will sign in with;
   - the test user `e2e+clerk_test@example.com`. Emails containing `+clerk_test` sign in on development instances with the fixed code `424242`; no email is sent.

   Copy both user ids (`user_…`) from the Users list.
5. **API keys** page: copy
   - the **publishable key** (`pk_test_…`);
   - the **secret key** (`sk_test_…`);
   - the **JWT public key** ("Show JWT public key", PEM format). Save it as a file, e.g. `~/pulse-keys/clerk-dev-jwt.pem`, outside the repo.

**Check:** the Users list shows both users.

---

## Part 2 — Run the whole app locally with real sign-in

1. Query Worker secrets: `cp apps/query/.dev.vars.example apps/query/.dev.vars` and fill in:
   ```
   CLERK_PUBLISHABLE_KEY=pk_test_…
   CLERK_SECRET_KEY=sk_test_…
   CLERK_JWT_KEY=-----BEGIN PUBLIC KEY-----\nMIIB…\n-----END PUBLIC KEY-----
   ```
   The PEM goes on one line, with each line break written as `\n`. Leave the other names empty.
2. In `apps/query/wrangler.toml`, replace the placeholder `CLERK_PUBLISHABLE_KEY` in the top-level `[vars]` and in `[env.preview.vars]` with your `pk_test_…` key. It isn't secret, so this file is committed.
3. Collector secrets: `cp apps/collector/.dev.vars.example apps/collector/.dev.vars` (empty values are fine).
4. Dashboard: `cp apps/dashboard/.env.example apps/dashboard/.env.local`, set `VITE_CLERK_PUBLISHABLE_KEY=pk_test_…` and `VITE_INGEST_HOST=http://localhost:8787`.
5. Seed the local database with a project you own (use **your** user id from Part 1):

   ```bash
   SEED_OWNER_USER_ID=user_xxx bash scripts/seed-local.sh
   ```
6. Build the web SDK once (the Members & keys page serves its script file), then start everything in two terminals:

   ```bash
   pnpm --filter @analytics/sdk-web build
   ```
   ```bash
   pnpm dev:workers
   ```
   ```bash
   pnpm --filter @analytics/dashboard dev
   ```
7. Open http://localhost:5173 and sign in.

**Check:**
- You land on the **Local dev** project. Overview, Live events, Insights and Members & keys all open with no error box.
- Members & keys shows the write key `wk_test_localdev…` and an install snippet.
- Send events: open the Live events page, then run `node scripts/send-test-batches.mjs` with `PULSE_INGEST_URL=http://localhost:8787` and `PULSE_WRITE_KEY=wk_test_localdev00000000000000000`. Rows should appear within 2 seconds.

Expected local gaps:
- Analytics Engine does nothing under `wrangler dev`, so the Overview trend tiles and Insights stay empty or show an "Analytics Engine" error. They need Part 7.
- "Add member by email" only finds people whose details the Clerk webhook has stored. Webhooks can't reach your laptop without a tunnel, so test that on preview (Part 8).

---

## Part 3 — End-to-end tests locally

1. Install the Playwright browser (a one-time ~150 MB download):

   ```bash
   pnpm --filter @analytics/e2e exec playwright install chromium
   ```
2. `cp tests/e2e/.env.example tests/e2e/.env` and fill in:
   - `E2E_WRITE_KEY`: the `display_key` of the `e2e` project in `tests/e2e/setup/seed-dev.sql`;
   - `E2E_CLERK_USER_ID`: the test user's id from Part 1;
   - `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `CLERK_JWT_KEY`: the development keys.
3. Run the pipeline test (SDK → collector → live tile → R2) and the archive test:

   ```bash
   pnpm --filter @analytics/e2e test
   ```
4. Dashboard browser tests: create `apps/dashboard/.env.e2e.local` with `CLERK_PUBLISHABLE_KEY`, `VITE_CLERK_PUBLISHABLE_KEY` (both `pk_test_…`) and `CLERK_SECRET_KEY`. Then run them once with `--update-snapshots` to create the Overview screenshot baseline, look at the PNG, and commit it:

   ```bash
   pnpm --filter @analytics/dashboard exec playwright test --update-snapshots
   ```

**Check:** both runs are green. The pipeline test prints 5 latencies, each under 2,000 ms. Paste them into `docs/10-v0-load-test.md`.

---

## Part 4 — Cloudflare account, domain and resources

1. Create a Cloudflare account on the **Free** plan; don't add a payment method. If enabling R2 asks for a card, stop: the design assumes the Free plan.
2. **Add a site** → `<domain>` → Free plan, then change the nameservers at your registrar to the two Cloudflare gives you. Wait until the zone shows **Active**.
3. Log in and create the buckets, databases, lifecycle rules and the Pages project:

   ```bash
   pnpm exec wrangler login
   ```
   ```bash
   bash scripts/cf-bootstrap.sh
   ```
   It prints two D1 ids at the end. Running it again is safe.
4. Edit the config (one commit for all of it):
   - Both `apps/collector/wrangler.toml` and `apps/query/wrangler.toml`: replace each `database_id` marked `TODO(T03)` — `pulse-meta-preview`'s id under `[env.preview]`, `pulse-meta`'s under `[env.production]`. Leave the top-level dev id of zeros alone.
   - `apps/query/wrangler.toml`: set `CF_ACCOUNT_ID` in all three blocks to your account id (`pnpm exec wrangler whoami`).
   - Replace `example.com` with `<domain>` in both `wrangler.toml` files and in `packages/sdk-web/src/config.ts` (`DEFAULT_HOST`). Then uncomment the four `routes = …` lines.
   - Regenerate the binding types: `pnpm --filter @analytics/collector exec wrangler types` and the same for `@analytics/query`.
   - `apps/query/wrangler.toml` `[env.production.vars]`: leave the `pk_live_` placeholder until Part 9.

**Check:**
- `grep -rn "example.com" apps/*/wrangler.toml packages/sdk-web/src/config.ts` prints nothing.
- `pnpm exec wrangler r2 bucket lifecycle list pulse-events` shows three rules.
- `pnpm turbo run typecheck` passes.

---

## Part 5 — API tokens and Worker secrets

Create these in Cloudflare under **My Profile → API Tokens → Create Token → Custom token**. Store each value in your password manager.

| Token | Permissions | Used for |
| --- | --- | --- |
| `pulse-ae-read` | Account → Account Analytics → Read | The query Worker reading Analytics Engine; also the load scripts |
| `pulse-ci-deploy` | Account: Workers Scripts Edit, D1 Edit, Cloudflare Pages Edit, Account Settings Read. Zone (`<domain>` only): Workers Routes Edit, DNS Read. User: User Details Read | GitHub Actions deploys |

Set the query Worker secrets for **preview** (the commands prompt for the value; the PEM is read from the file):

```bash
pnpm exec wrangler secret put CF_AE_API_TOKEN --env preview -c apps/query/wrangler.toml
```
```bash
pnpm exec wrangler secret put CLERK_SECRET_KEY --env preview -c apps/query/wrangler.toml
```
```bash
pnpm exec wrangler secret put CLERK_JWT_KEY --env preview -c apps/query/wrangler.toml < ~/pulse-keys/clerk-dev-jwt.pem
```

Preview uses the **development** Clerk keys. `CLERK_WEBHOOK_SECRET` comes in Part 8; production secrets in Part 9.

`wrangler secret put` only works once the Worker exists. If it says the script is missing, do Part 7's first deploy, then come back.

---

## Part 6 — Sentry (optional, recommended)

Errors are only collected if a DSN is set; everything works without one.

1. At sentry.io (free Developer plan) create two projects: `pulse-workers` (platform *Cloudflare Workers*) and `pulse-dashboard` (platform *React*).
2. In each, under **Security & Privacy**: turn on Data Scrubber, default scrubbers and "Prevent storing of IP addresses". Turn on Spike Protection.
3. Copy both DSNs. Create an organization token `pulse-ci` (scope `org:ci`) for source-map uploads.
4. Put the `pulse-workers` DSN into both Workers for preview (and production later):

   ```bash
   pnpm exec wrangler secret put SENTRY_DSN --env preview -c apps/query/wrangler.toml
   ```
   ```bash
   pnpm exec wrangler secret put SENTRY_DSN --env preview -c apps/collector/wrangler.toml
   ```

---

## Part 7 — GitHub secrets and variables, then the first deploy

Set these at the repo level. Secrets prompt for the value; variables take `--body`.

```bash
gh secret set CLOUDFLARE_API_TOKEN
```
```bash
gh variable set PUBLIC_DOMAIN --body <domain>
```
```bash
gh variable set PREVIEW_VITE_CLERK_PUBLISHABLE_KEY --body pk_test_…
```
```bash
gh variable set PREVIEW_ACCESS_ENABLED --body false
```

Optional, with Sentry: `PREVIEW_VITE_SENTRY_DSN` and `PROD_VITE_SENTRY_DSN` (variables, the `pulse-dashboard` DSN), `SENTRY_ORG` (variable, org slug) and `SENTRY_AUTH_TOKEN` (secret, the `pulse-ci` token).

**Last**, turn the deploy jobs on. They stay skipped until this variable exists:

```bash
gh variable set CLOUDFLARE_ACCOUNT_ID --body <account id>
```

Push the Part 4 config commit to `main`. CI then applies the D1 migrations and deploys the query Worker, the collector and the dashboard to **production**. Open a pull request from a branch to get a **preview** deploy.

Then attach the custom domains in the Cloudflare dashboard (**Workers & Pages → pulse-dashboard → Custom domains**):
- `app.<domain>`;
- `app-preview.<domain>`. Afterwards, edit that DNS record's CNAME target to `preview.pulse-dashboard.pages.dev` (proxied).

The `ingest.` and `ingest-preview.` domains are created automatically by the Worker deploy.

**Check:**

```bash
bash scripts/smoke.sh preview
```
```bash
curl -sI https://app.<domain>/api/projects
```

The first should pass. The second should answer `401` (from the Worker, not a Pages HTML page).

---

## Part 8 — Preview: webhook, seed data and a real sign-in

1. **Clerk webhook** (development instance → **Webhooks → Add endpoint**):
   - URL `https://app-preview.<domain>/api/webhooks/clerk`;
   - events `user.created`, `user.updated`, `user.deleted`, `session.revoked`, `session.ended`.

   Copy the signing secret and set it:

   ```bash
   pnpm exec wrangler secret put CLERK_WEBHOOK_SECRET --env preview -c apps/query/wrangler.toml
   ```
   Then use Clerk's **Send test event** to check it returns `200`.
2. **Seed the preview database** with the `e2e` and `load` test projects. The load test needs these.

   ```bash
   sed "s/__E2E_CLERK_USER_ID__/user_xxx/g" tests/e2e/setup/seed-dev.sql > .wrangler/e2e-seed.sql
   ```
   ```bash
   pnpm exec wrangler d1 execute DB --remote --env preview -c apps/query/wrangler.toml --file .wrangler/e2e-seed.sql
   ```
   Use the e2e test user's id in the `sed` command.
3. Open `https://app-preview.<domain>`, sign in, and create a project. You land on Members & keys. Copy the Script-tag snippet into a blank HTML page served from another port, open it, and watch the `$page` event arrive on Live events.
4. About a minute later, open Insights: the event should be counted. This is the first check of Analytics Engine.

**Check:** sign-in works, events show live, Insights shows counts, and adding the e2e test user by email on Members & keys succeeds (the webhook stored their email).

**Optional — Cloudflare Access on previews:**
1. In Zero Trust (free; skip if it asks for a card), create one Access application for `app-preview.<domain>` and `*.pulse-dashboard.pages.dev` that allows only your email.
2. Add a **Bypass** policy for the path `/api/webhooks/clerk`, or Clerk's webhook calls will be blocked.
3. Create a service token `pulse-ci-preview` and add a Service Auth policy for it.
4. Set the secrets `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`, and the variable `PREVIEW_ACCESS_ENABLED=true`.

---

## Part 9 — Clerk production instance (at launch)

1. In Clerk, create the **production** instance with domain `app.<domain>`.
2. Add the DNS records Clerk lists in Cloudflare exactly as given. The `clerk` CNAME must be **DNS only (grey cloud)**: Clerk's check fails behind the proxy. The records can take up to 48 hours.
3. Create your own GitHub OAuth app and Google OAuth client. Paste the callback URLs from Clerk into them, and their client id and secret into Clerk.
4. Sign-in options: GitHub and Google only. Sign-up mode **Restricted**; create your own user.
5. Webhook endpoint `https://app.<domain>/api/webhooks/clerk` with the same five events.
6. Set the production values:
   - in `apps/query/wrangler.toml` `[env.production.vars]`: `CLERK_PUBLISHABLE_KEY = "pk_live_…"` (commit);
   - `gh variable set PROD_VITE_CLERK_PUBLISHABLE_KEY --body pk_live_…`;
   - production secrets on the query Worker: `CF_AE_API_TOKEN`, `CLERK_SECRET_KEY`, `CLERK_JWT_KEY`, `CLERK_WEBHOOK_SECRET`, and optionally `SENTRY_DSN` (the same commands as Parts 5–8 with `--env production` and the `pk_live`/`sk_live` values).
7. Push to `main` to redeploy.

**Check:** `bash scripts/smoke.sh production` passes, you can sign in at `https://app.<domain>`, and the debug URLs answer `404` in production.

---

## Part 10 — Turn on the end-to-end job in CI

```bash
gh secret set E2E_WRITE_KEY
```
```bash
gh secret set E2E_CLERK_USER_ID
```
```bash
gh secret set CLERK_PUBLISHABLE_KEY
```
```bash
gh secret set CLERK_SECRET_KEY
```
```bash
gh secret set CLERK_JWT_KEY < ~/pulse-keys/clerk-dev-jwt.pem
```
```bash
gh variable set E2E_ENABLED --body true
```

All five are the **development** values from Parts 1 and 3.

**Check:** the next push to `main` runs the `e2e` job, and it passes.

---

## Part 11 — Load test on preview (two days)

This fills in the measured-vs-budget table in `docs/10-v0-load-test.md`. Full commands are in `scripts/load/README.md`.

1. Make an R2 API token (**R2 → Manage API tokens**) with **Object Read** on `pulse-events-preview` only.
2. `cp scripts/load/.env.example scripts/load/.env` and fill in:
   - `LOAD_INGEST_URL=https://ingest-preview.<domain>`;
   - `LOAD_WRITE_KEY` (the `load` project's `display_key` in `seed-dev.sql`);
   - `CF_ACCOUNT_ID`;
   - `CF_ANALYTICS_TOKEN` (the `pulse-ae-read` value);
   - `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`.
3. Check the metrics queries once: run `cf-metrics` for any recent one-hour window (command below). Each dataset reports its own error. For one that fails, run it again with `--introspect <TypeName>` (see the comment at the top of `scripts/load/cf-metrics.ts`) and fix the field names in that file.
4. **Day 1, between 00:30 and 22:30 UTC** — run A:

   ```bash
   pnpm --filter @analytics/scripts load -- --minutes 60
   ```
   Then run `pnpm --filter @analytics/scripts cf-metrics -- --from <start> --to <end>` for its window (ISO times from the results JSON). That evening, leave this running until 01:30 UTC:

   ```bash
   pnpm exec wrangler tail pulse-query-preview --env preview --format json >> scripts/load/results/<day>-alarm-tail.jsonl
   ```
5. **Day 2, after 01:30 UTC:** run `alarm-cpu` and `verify-archive` for run A. Then do run B: the same load command plus `--burst-multiplier 10 --burst-minutes 5`.
6. **Day 3:** repeat step 5's checks for run B. Paste every output into doc 10 sections 4–5, and update doc 00 §8 and §10.

The Free-plan limits are per account, so run it at a quiet time and at most once a day.

---

## Part 12 — Hardware checks

1. **Chart speed on a real GPU** (Apple M1 / Intel Iris Xe or better):

   ```bash
   pnpm --filter @analytics/charts demo
   ```
   Open the printed URL with `?renderer=webgpu`, then `?renderer=webgl2`. Click **Stress** in the Line and Bars sections. The targets are ≤ 16.7 ms per frame (lines, 20 × 130K points) and ≤ 4 ms (10,000 bars). Put the numbers on XTT-29 and XTT-34.
2. **Chart browser tests:** `pnpm --filter @analytics/charts test`. The `wasm-pack test --headless --chrome` step downloads chromedriver the first time.
3. **Visual snapshot baselines** (Docker Desktop running):

   ```bash
   pnpm --filter @analytics/charts test:visual:update
   ```
   Look at the PNGs in `packages/charts/demo/e2e/__screenshots__/` and commit them. For the Insights page snapshot, run `INSIGHTS_VISUAL=1 pnpm --filter @analytics/dashboard exec playwright test --update-snapshots`, and commit `apps/dashboard/e2e/__screenshots__/`.

---

## Part 13 — Close the tickets

Every merged v0 ticket in Linear is **In Review**, with a comment listing what was still unverified. Once the part that covers a ticket passes, move it to **Done**:

| Part | Tickets it verifies |
| --- | --- |
| 2–3 | T27 dashboard scaffold, T28 Overview, T29 Live events, T30 Insights, T31 Members & keys, T20 `/api/live`, T21 projects/members/keys |
| 7–8 | T02 CI/deploy, T03 infra, T08 observability, T11 durable sinks, T12 Analytics Engine writer, T16 archive, T17 auth, T19 `/api/query` |
| 10–11 | T32 end-to-end/load test |
| 12 | T24 lines, T25 bars, T26 overlay and states |

T04 (free-tier verification spike) also needs the real account for its remaining "verify" items; see `docs/10-free-tier-verification.md`.

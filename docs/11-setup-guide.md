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

You will end up with three programs running on your laptop:

| Program                   | Address               | What it does                                   |
| ------------------------- | --------------------- | ---------------------------------------------- |
| Query Worker              | http://localhost:8788 | The API the dashboard calls; checks sign-in    |
| Collector Worker          | http://localhost:8787 | Receives events from the SDK                   |
| Dashboard (Vite)          | http://localhost:5173 | The web app you open in the browser            |

Both Workers share one local database and storage folder, `.wrangler/state`. Nothing in this part touches Cloudflare.

All commands run from the repo folder (`cd ~/code/analytics`). You need the three Clerk values from Part 1 step 5 and **your own** user id from Part 1 step 4.

### 2.1 Check your tools

```bash
node --version
```

It must print `v26` or higher. Then:

```bash
pnpm --version
```

It must print `10.x`. If either is wrong, install Node 26 (e.g. `nvm install 26`) and run `corepack enable`. Then install the packages, if you haven't since the last pull:

```bash
pnpm install
```

Run `pnpm install` again after every `git pull`, then restart anything already running (2.9). A dashboard started before an update keeps the old packages until it restarts. For example, the Clerk Core 3 upgrade (`@clerk/react` 6) only takes effect after a restart.

### 2.2 Free the three ports

If an old process holds a port, the server picks another one or fails. Check:

```bash
lsof -nP -iTCP:5173,8787,8788 -sTCP:LISTEN
```

If it prints anything, stop those processes with `kill <PID>`, using the number in the PID column. (The leftover Vite from development, pid 46775, is one of them.)

### 2.3 Give the query Worker its Clerk keys

The query Worker reads local secrets from `apps/query/.dev.vars`. Git ignores this file.

1. Create it from the template:

   ```bash
   cp apps/query/.dev.vars.example apps/query/.dev.vars
   ```
2. Open `apps/query/.dev.vars` in your editor. Fill in two lines:
   ```
   CLERK_PUBLISHABLE_KEY=pk_test_…
   CLERK_SECRET_KEY=sk_test_…
   ```
3. The JWT key is several lines long, but `.dev.vars` needs it on one line, with each line break written as the two characters `\n`. This command prints it that way, using the file you saved in Part 1. (If you haven't saved it yet: run `mkdir -p ~/pulse-keys`, then paste the key from Clerk's API keys page into a new file `~/pulse-keys/clerk-dev-jwt.pem`, all lines from `-----BEGIN` to `-----END PUBLIC KEY-----`.)

   ```bash
   awk '{printf "%s\\n", $0}' ~/pulse-keys/clerk-dev-jwt.pem; echo
   ```
   It prints one long line starting `-----BEGIN PUBLIC KEY-----\nMII…` and ending `-----END PUBLIC KEY-----\n`. Copy all of it and paste it after `CLERK_JWT_KEY=`.
4. Leave `CLERK_WEBHOOK_SECRET`, `SENTRY_DSN`, `CF_AE_API_TOKEN` and `SENTRY_DEBUG_TOKEN` empty. Save the file.

The finished file looks like this (values shortened):

```
CLERK_JWT_KEY=-----BEGIN PUBLIC KEY-----\nMIIBIjAN…\n-----END PUBLIC KEY-----\n
CLERK_PUBLISHABLE_KEY=pk_test_Y2xlcmsu…
CLERK_SECRET_KEY=sk_test_abc…
CLERK_WEBHOOK_SECRET=
SENTRY_DSN=
CF_AE_API_TOKEN=
SENTRY_DEBUG_TOKEN=
```

No quotes and no spaces around `=`.

### 2.4 Put the publishable key in the query Worker config

Open `apps/query/wrangler.toml`. Find the two lines that start with `CLERK_PUBLISHABLE_KEY = "pk_test_` and carry the comment `TODO(T17)`: one under `[vars]` (about line 33) and one under `[env.preview.vars]` (about line 70). Replace the value inside the quotes in **both** with your `pk_test_…` key, and delete the `# TODO(T17)…` comment.

Locally the value in `.dev.vars` wins anyway. The `[env.preview.vars]` copy is what the preview deploy in Part 7 uses. This key isn't secret, so this file is committed. Leave the `pk_live_` line under `[env.production.vars]` alone until Part 9.

### 2.5 Give the collector its local file

The collector needs no keys locally, but `wrangler dev` expects the file:

```bash
cp apps/collector/.dev.vars.example apps/collector/.dev.vars
```

Leave both values empty.

### 2.6 Configure the dashboard

1. Create the dashboard's local settings file (git-ignored):

   ```bash
   cp apps/dashboard/.env.example apps/dashboard/.env.local
   ```
2. Open `apps/dashboard/.env.local` and change two lines:
   ```
   VITE_CLERK_PUBLISHABLE_KEY=pk_test_…
   VITE_INGEST_HOST=http://localhost:8787
   ```
   The first is the same publishable key. The second tells the install snippet on Members & keys to send events to your local collector.
3. Leave `VITE_SENTRY_DSN` and `VITE_SENTRY_RELEASE` empty. Leave `VITE_API_PROXY_TARGET=http://localhost:8788` as it is: Vite forwards the dashboard's `/api` calls to the query Worker on that port.

### 2.7 Create the local database and your project

1. Create the tables in the local database:

   ```bash
   pnpm db:migrate:local
   ```
   If it asks "Ok to proceed?", answer `y`. It ends with a table of migrations, each marked ✅.
2. Add a project that you own, plus a write key for it. Put your own Clerk user id from Part 1 after the `=`:

   ```bash
   SEED_OWNER_USER_ID=user_xxx bash scripts/seed-local.sh
   ```
   This creates the project **Local dev** with the write key `wk_test_localdev00000000000000000`. Running it again changes nothing.

You only do 2.7 once. To start over with an empty database later, run `pnpm db:reset:local` with the same `SEED_OWNER_USER_ID=user_xxx` in front.

### 2.8 Build the web SDK

The Members & keys page serves the SDK's script file, so build it once (and again after you change `packages/sdk-web`):

```bash
pnpm --filter @analytics/sdk-web build
```

### 2.9 Start everything

Open two terminal tabs, both in the repo folder.

**Terminal 1, the two Workers:**

```bash
pnpm dev:workers
```

The log lines start with `[query]` (blue) and `[collector]` (green). The collector starts 6 seconds after the query Worker, on purpose. Wait until you have seen both `Ready on http://localhost:8788` and `Ready on http://localhost:8787`. Leave it running.

**Terminal 2, the dashboard:**

```bash
pnpm --filter @analytics/dashboard dev
```

Wait for `Local: http://localhost:5173/`. Leave it running.

To stop either one, press Ctrl+C in its tab.

### 2.10 Sign in

1. Open http://localhost:5173 in your browser. You are sent to the Clerk sign-in page.
2. Sign in with GitHub or Google, using the account whose user id you seeded in 2.7.
3. You land in the **Local dev** project, on the Overview page.

**Check the pages.** Use the sidebar to open each one; none should show a red error box:
- **Live events**: an empty event list, waiting for events.
- **Members & keys**: you listed as Owner; the key `wk_test_localdev…`; an install snippet that points at `http://localhost:8787`.
- **Overview** and **Insights**: see "Expected local gaps" below.

### 2.11 Send events and watch them arrive

1. Keep the **Live events** page open in the browser.
2. In a third terminal tab, send 3 small batches to your local collector:

   ```bash
   PULSE_INGEST_URL=http://localhost:8787 PULSE_WRITE_KEY=wk_test_localdev00000000000000000 node scripts/send-test-batches.mjs --size 5 --count 3
   ```
   It prints the HTTP status counts. Every request should be `200`.
3. The events appear on Live events within about 2 seconds.

Instead of the script, you can also test the real SDK: copy the Script-tag snippet from Members & keys into an HTML file, serve it (for example `npx serve` in that folder), open it, and watch the `$page` event arrive.

### Expected local gaps

- **Overview trend tiles and Insights stay empty or show an "Analytics Engine" error.** Analytics Engine has no local version under `wrangler dev`; you see real numbers once deployed (Part 8). The live tiles on Overview do work.
- **"Add member by email" says the user was not found.** It only finds people whose details the Clerk webhook has stored, and Clerk can't reach your laptop. Test it on preview (Part 8).

### If something goes wrong

| What you see | What to do |
| --- | --- |
| Clerk's sign-in box says "This app uses an outdated version of Clerk" | The dashboard is still running the old Clerk SDK (`@clerk/clerk-react` 5). Run `git pull` and `pnpm install`, then stop terminal 2 with Ctrl+C and start it again. If it persists, run `rm -rf apps/dashboard/node_modules/.vite` before restarting. |
| A blank page, or a console error about the Clerk publishable key | `VITE_CLERK_PUBLISHABLE_KEY` in `apps/dashboard/.env.local` is missing or wrong. Fix it, then stop and restart terminal 2. |
| You sign in, but every page shows an error, and terminal 1 logs `401` for `/api/…` requests | The query Worker can't check your sign-in. Check `CLERK_JWT_KEY` and `CLERK_SECRET_KEY` in `apps/query/.dev.vars` come from the **same** Clerk instance as the publishable key, and that the JWT key is one line. Restart terminal 1 after any `.dev.vars` change. |
| You sign in, but there are no projects (you are sent to "Create project") | The seed used a different user id. In Clerk → Users, copy the id of the account you signed in with, and run 2.7 step 2 again with it. Or just create a project on that page. |
| `no such table` in terminal 1 | Step 2.7 step 1 was skipped. Run `pnpm db:migrate:local`. |
| The script prints `401` or `403` | The write key is wrong, or the seed hasn't run. |
| `Address already in use`, or Vite says it is using port 5174 | Something else holds the port. Go back to 2.2. |
| Pages fail with a network error or 502 | Terminal 1 isn't running, or crashed. Look at its last lines. |
| Terminal 2 warns `[pulse-sdk-script] … not found`, or the snippet's script returns 404 | Do 2.8, then restart terminal 2. |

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

# @analytics/auth

Clerk session verification, per-project roles, the Clerk webhook and the middleware the Query Worker (`apps/query`) puts on every `/api/*` route (T17; doc 06 sections 3 to 6).

## API

```ts
import {
  authenticate,
  resolveRole,
  roleRank,
  requireOrigin,
  requireAuth,
  requireRole,
  projectFromParam,
  projectFromQuery,
  projectFromArchivePath,
  handleClerkWebhook,
} from '@analytics/auth'
```

| Export                                                                                      | What                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `authenticate(request, env)`                                                                | Networkless Clerk check (`jwtKey` + `authorizedParties: [APP_ORIGIN]`), `__session` cookie or `Authorization: Bearer <JWT>`. Returns `{ kind: 'session', userId, sessionId }` or `null`. `pat_` tokens: `null` (T43). |
| `resolveRole(db, userId, projectId)`                                                        | One query on `members` (joined with a live `projects` row). `'owner' \| 'admin' \| 'viewer' \| null`. No cache.                                                                                                       |
| `roleRank(role)`                                                                            | viewer 1 < admin 2 < owner 3.                                                                                                                                                                                         |
| `checkOrigin(request, env)`, `checkRateLimit(env, userId)`                                  | Framework-free guards, `Response \| null`.                                                                                                                                                                            |
| `requireOrigin()`                                                                           | **Global** middleware: non-GET `/api/*` (except the webhook) needs `Origin === APP_ORIGIN`, else 403 `origin_not_allowed`.                                                                                            |
| `requireAuth({ rateLimit? })`                                                               | 401 `unauthorized` without a valid session, then the per-user limiter (`API_RATE_LIMITER`, key `user:<id>`): 429 `rate_limited`, `Retry-After: 60`. Sets `ctx.state.auth`.                                            |
| `requireRole(minRole, (request, params) => projectId \| null)`                              | After `requireAuth`. 400 `invalid_project` (missing or not `^prj_[0-9A-Za-z]{10,40}$`), 403 `forbidden` (not a member, unknown or deleted project, role too low). Sets `ctx.state.project = { projectId, role }`.     |
| `projectFromParam(params)`, `projectFromQuery(request)`, `projectFromArchivePath(pathname)` | The three v0 conventions: `:projectId`, `?project=`, `/api/archive/project_id=prj_.../...`. The project id comes from the URL, never the body.                                                                        |
| `handleClerkWebhook(request, env, ctx)`                                                     | `POST /api/webhooks/clerk` (see below).                                                                                                                                                                               |

Wiring (`apps/query/src/index.ts`), in this order on every `/api/*` route:

```ts
const app = new Router<Env, AuthState>()
app.use(requireOrigin()) // 1. Origin (non-GET)
app.get('/api/me', requireAuth(), (ctx) => json({ ok: true, userId: ctx.state.auth?.userId })) // 2 + 3
app.get(
  '/api/query',
  requireAuth(),
  requireRole('viewer', (req) => projectFromQuery(req)), // 4
  handler,
)
app.post(WEBHOOK_PATH, (ctx) =>
  handleClerkWebhook(ctx.request, ctx.env, ctx.exec as ExecutionContext),
)
```

Error bodies are `@analytics/http`'s shape (`{ ok: false, error: { code, message, retryable } }`). Every authentication failure is the same 401 `sign in required`; the reason (`token-expired`, ...) goes to the debug log, never the token.

### Webhook

Verified with `verifyWebhook` from `@clerk/backend/webhooks` (Svix headers, 5 minute tolerance). Bad signature: 400 `invalid_signature`, nothing written. Then:

- `user.created` / `user.updated`: upsert `user_cache` (primary email lower-cased, `name`, `image`); a row with `deleted_at` set is never touched.
- `user.deleted`: one D1 batch (delete memberships, revoke the user's `pat` keys, anonymise `user_cache` or insert a tombstone); only after it succeeds, `LIVE_DO.get(idFromName(projectId)).revoke(userId)` per former project via `ctx.waitUntil`. Projects left without an owner log `warn project_without_owner`. A D1 failure is a 500, so Svix retries.
- `session.revoked` / `session.ended`: `revoke(userId)` on every project the user is a member of, no D1 writes.
- anything else: `200 { ok: true, ignored: true }`.

## Env

| Name                                | Kind                                | Where                                                                                     |
| ----------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------- |
| `CLERK_SECRET_KEY`                  | secret                              | `wrangler secret put` / `.dev.vars`                                                       |
| `CLERK_JWT_KEY`                     | secret (PEM public key)             | same. Literal `\n` sequences in the value are accepted                                    |
| `CLERK_WEBHOOK_SECRET`              | secret (`whsec_...`)                | same                                                                                      |
| `CLERK_PUBLISHABLE_KEY`             | var (`pk_test_...` / `pk_live_...`) | `apps/query/wrangler.toml` in every env block (placeholders until the Clerk app exists)   |
| `APP_ORIGIN`                        | var, no trailing slash              | `apps/query/wrangler.toml` (T03). Clerk `authorizedParties` and the only allowed `Origin` |
| `DB`, `LIVE_DO`, `API_RATE_LIMITER` | bindings                            | `apps/query/wrangler.toml` (T03)                                                          |

Gotchas from T04 (`docs/10-free-tier-verification.md`): a `pk_test_` key makes Clerk want a dev-browser cookie for cookie sessions (Bearer tokens are fine); with a `pk_live_` key the `__session` cookie also needs a `__client_uat` cookie older than the token's `iat` (the browser SDK sets both). `@clerk/backend` runs in Workers without `nodejs_compat`.

## Clerk setup checklist (the project owner does this; the engineer needs only the dev-instance keys)

Do 1 to 3 and 5 to 7 on the **development** instance now; production is done at launch with the real domain.

1. Create the Clerk application "Pulse". Sign-in options: **GitHub** and **Google** only; turn off email/password, email codes and username.
2. Production instance only: our own GitHub OAuth app and Google OAuth client, callback URLs copied from the Clerk dashboard (doc 08 #14).
3. Restrictions: sign-up mode **Restricted** ("Invite-only"). The allow-list is a paid-plan feature on production (T04 B2); add the owner via an invitation or create the user in the Clerk dashboard.
4. Domains (production): `app.example.com`. Add the DNS records Clerk lists for `clerk.example.com` in Cloudflare exactly as listed; the `clerk` CNAME must be **DNS only** (grey cloud), Clerk's DNS check fails behind the Cloudflare proxy (T04 B4). Records can take up to 48 h.
5. Copy the keys: Secret key to `wrangler secret put CLERK_SECRET_KEY --env <env> -c apps/query/wrangler.toml`; JWT public key (API keys, "Show JWT public key", PEM) to `CLERK_JWT_KEY` the same way; publishable key into `CLERK_PUBLISHABLE_KEY` in `apps/query/wrangler.toml`. For local runs put the dev-instance values in `apps/query/.dev.vars` (gitignored; template `.dev.vars.example`).
6. Webhooks: endpoint `https://app.example.com/api/webhooks/clerk`, events `user.created`, `user.updated`, `user.deleted`, `session.revoked`, `session.ended`; the signing secret is `CLERK_WEBHOOK_SECRET`.
7. Local webhooks: Clerk dashboard "Send test event" against a `cloudflared` tunnel to `http://localhost:8788`, or just the unit tests.

### Dev token (the dashboard, T27, is not built yet)

Sign in once on the dev instance's hosted sign-in page (Clerk dashboard, Account Portal) so the user has an active session, put `CLERK_SECRET_KEY` and `CLERK_JWT_KEY` in `apps/query/.dev.vars`, run `pnpm dev` in `apps/query` (port 8788), then:

```sh
curl -H "Authorization: Bearer $(pnpm -s --filter @analytics/auth dev-token user_...)" http://localhost:8788/api/me
```

The script (`scripts/dev-token.ts`) prints a fresh JWT for the user's most recent active session. Tokens live about 60 seconds and carry no `azp` claim, which `authenticateRequest` accepts; browser tokens carry `azp` = page origin and must equal `APP_ORIGIN`.

## Tests

`pnpm --filter @analytics/auth test`: Vitest + `@cloudflare/vitest-pool-workers`, local D1 with `infra/migrations` applied, self-signed RS256 JWTs (`jose`) and a fake Svix secret; no Clerk account needed. The test `wrangler.toml` uses compatibility date `2026-08-01` (the pool's bundled workerd is older than T03's `2026-12-01`) and deliberately no `nodejs_compat`.

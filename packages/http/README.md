# @analytics/http

Tiny router + middleware for plain `fetch` handlers (doc 08 #6). No runtime dependencies, Web APIs only.

Every response gets `X-Request-Id` (valid `cf-ray`, else a UUID). Errors are always the JSON shape
`{ ok: false, error: { code, message, retryable, retryAfterSec?, split? } }`; unknown throws become an opaque `500`.
Throw `new HttpError({ status, code, message })` from any handler or middleware.

## Collector (public, CORS)

```ts
import { Router, cors, json, rateLimit } from '@analytics/http'

const app = new Router<Env>({ onError: (err, ctx) => reportToSentry(err, ctx.requestId) })
app.use(cors()) // wraps everything, incl. 404/405/500; answers preflights
app.get('/healthz', () => json({ ok: true }))
app.post('/v1/batch', async (ctx) => {
  const limited = await rateLimit(ctx.env.INGEST_RATE_LIMITER, `wk:${id}`, { retryAfterSec: 1 })
  if (limited) return limited
  return json({ ok: true })
})
export default { fetch: app.fetch }
```

## Query Worker (same-origin with the dashboard, no CORS)

```ts
import { Router, HttpError, originCheck, type Middleware } from '@analytics/http'

const requireAuth: Middleware<Env> = async (ctx, next) => {
  if (!(await verifySession(ctx)))
    throw new HttpError({ status: 401, code: 'unauthorized', message: 'sign in' })
  return next()
}

const app = new Router<Env>()
app.use(
  originCheck((ctx) => [ctx.env.APP_ORIGIN], {
    skip: (ctx) => ctx.url.pathname === '/api/webhooks/clerk',
  }),
)
app.get('/api/projects/:projectId/members', requireAuth, (ctx) =>
  json(listMembers(ctx.params.projectId)),
)
app.get('/api/archive/*', requireAuth, (ctx) => serveArchive(ctx.params['*'])) // raw, not URL-decoded
export default { fetch: app.fetch }
```

Order: request id, global middleware (`use()` order), route middleware (argument order), handler.
`HEAD` runs `GET` routes with the body dropped. A `101` response is returned untouched (WebSocket upgrade).

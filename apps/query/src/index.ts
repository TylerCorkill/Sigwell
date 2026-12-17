import * as Sentry from '@sentry/cloudflare'
import { createLogger, sentryDebugAllowed, sentryOptions } from '@analytics/obs'
import { json, jsonError, Router } from '@analytics/http'
import {
  handleClerkWebhook,
  requireAuth,
  requireOrigin,
  WEBHOOK_PATH,
  type AuthState,
} from '@analytics/auth'

import { LiveDO as LiveDOBase } from './live/live-do'
import { registerProjectRoutes } from './routes/projects'
import { registerQueryRoutes } from './routes/register'
import { liveHandler } from './routes/live'
import { registerE2eRoutes } from './dev/e2e-routes'

// T08: Sentry wrapper around the T14 LiveDO class. Keep the exported name `LiveDO`
// (the DO migration in wrangler.toml references it).
export const LiveDO = Sentry.instrumentDurableObjectWithSentry(
  (env: Env) => sentryOptions(env, 'live-do'),
  LiveDOBase,
)
export type LiveDO = LiveDOBase

// T17: every /api/* route runs requireOrigin() (global, non-GET) -> requireAuth() (session +
// per-user rate limit) -> requireRole(min, getProjectId) on project routes. The Clerk webhook is
// public (Svix signature only). T19/T20/T21/T33 add their routes here with those middleware.
const app = new Router<Env, AuthState>({
  // The router turns throws into a 500; Sentry only sees what we hand it.
  onError: (err) => void Sentry.captureException(err),
})

app.use(async (ctx, next) => {
  const log = createLogger({
    service: 'query',
    env: ctx.env.ENVIRONMENT,
    requestId: ctx.requestId,
  })
  const started = Date.now()
  const res = await next()
  log.info('request', {
    route: ctx.url.pathname,
    method: ctx.request.method,
    status: res.status,
    durationMs: Date.now() - started,
  })
  return res
})
app.use(requireOrigin())

app.get('/api/__debug/sentry', (ctx) => {
  if (!sentryDebugAllowed(ctx.request, ctx.env)) {
    return jsonError({ status: 404, code: 'not_found', message: 'no route' })
  }
  throw new Error('sentry debug')
})
// TEMPORARY (T08 step 3, revert): throws inside LiveDO, through RPC (default) or fetch (?via=fetch).
app.get('/api/__debug/sentry-do', async (ctx) => {
  if (!sentryDebugAllowed(ctx.request, ctx.env)) {
    return jsonError({ status: 404, code: 'not_found', message: 'no route' })
  }
  const stub = ctx.env.LIVE_DO.get(ctx.env.LIVE_DO.idFromName('sentry-debug'))
  if (ctx.url.searchParams.get('via') === 'fetch') {
    const res = await stub.fetch('https://live-do/__debug/throw')
    return json({ ok: true, status: res.status })
  }
  await (stub as unknown as { debugThrow(): Promise<never> }).debugThrow()
  return json({ ok: true })
})
registerE2eRoutes(app) // T32: dev-only (404 unless ENVIRONMENT === 'dev'), no auth
app.get('/api/healthz', (ctx) => json({ ok: true, service: 'query', env: ctx.env.ENVIRONMENT }))
app.get('/api/me', requireAuth(), (ctx) => json({ ok: true, userId: ctx.state.auth?.userId }))
registerProjectRoutes(app) // T21
registerQueryRoutes(app) // T19: POST /api/query, GET /api/projects/:projectId/event-names
// T20: no requireAuth/requireRole: the handler reports auth failures inside the WebSocket.
app.get('/api/live', liveHandler)
app.post(WEBHOOK_PATH, (ctx) =>
  handleClerkWebhook(ctx.request, ctx.env, ctx.exec as ExecutionContext),
)

const handler = {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
} satisfies ExportedHandler<Env>

export default Sentry.withSentry((env: Env) => sentryOptions(env, 'query'), handler)

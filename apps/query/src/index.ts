import * as Sentry from '@sentry/cloudflare'
import { createLogger, sentryDebugAllowed, sentryOptions } from '@analytics/obs'

import { LiveDO as LiveDOBase } from './live/live-do'

// T08: Sentry wrapper around the T14 LiveDO class. Keep the exported name `LiveDO`
// (the DO migration in wrangler.toml references it).
export const LiveDO = Sentry.instrumentDurableObjectWithSentry(
  (env: Env) => sentryOptions(env, 'live-do'),
  LiveDOBase,
)
export type LiveDO = LiveDOBase

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function route(request: Request, env: Env): Response {
  const url = new URL(request.url)
  if (request.method === 'GET' && url.pathname === '/api/__debug/sentry') {
    if (!sentryDebugAllowed(request, env)) return json({ error: 'not_found' }, 404)
    throw new Error('sentry debug')
  }
  if (request.method === 'GET' && url.pathname === '/api/healthz') {
    return json({ ok: true, service: 'query', env: env.ENVIRONMENT })
  }
  return json({ error: 'not_found' }, 404)
}

const handler = {
  async fetch(request, env): Promise<Response> {
    // T06's router replaces this: it sets ctx.requestId from cf-ray / a UUID.
    const requestId = request.headers.get('cf-ray') ?? crypto.randomUUID()
    const log = createLogger({ service: 'query', env: env.ENVIRONMENT, requestId })
    const started = Date.now()
    const path = new URL(request.url).pathname
    try {
      const res = route(request, env)
      log.info('request', {
        route: path,
        method: request.method,
        status: res.status,
        durationMs: Date.now() - started,
      })
      return res
    } catch (err) {
      // Not log.error(): withSentry captures the rethrown error, so this avoids a duplicate event.
      log.warn('request threw', {
        route: path,
        method: request.method,
        status: 500,
        durationMs: Date.now() - started,
      })
      throw err
    }
  },
} satisfies ExportedHandler<Env>

export default Sentry.withSentry((env: Env) => sentryOptions(env, 'query'), handler)

// Worker: /v1/batch, /v1/import (real logic in later tickets). Stub: healthchecks only.
import * as Sentry from '@sentry/cloudflare'
import { createLogger, sentryDebugAllowed, sentryOptions } from '@analytics/obs'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  if (request.method === 'GET' && url.pathname === '/__debug/sentry') {
    if (!sentryDebugAllowed(request, env)) return json({ error: 'not_found' }, 404)
    throw new Error('sentry debug')
  }
  if (request.method === 'GET' && url.pathname === '/healthz') {
    return json({ ok: true, service: 'collector', env: env.ENVIRONMENT })
  }
  if (request.method === 'GET' && url.pathname === '/healthz/do') {
    try {
      const stub = env.LIVE_DO.get(env.LIVE_DO.idFromName('healthcheck'))
      return json({ ok: true, do: await stub.ping() })
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      return json({ ok: false, do: 'unreachable', error }, 503)
    }
  }
  return json({ error: 'not_found' }, 404)
}

const handler = {
  async fetch(request, env): Promise<Response> {
    // T06's router replaces this: it sets ctx.requestId from cf-ray / a UUID.
    const requestId = request.headers.get('cf-ray') ?? crypto.randomUUID()
    const log = createLogger({ service: 'collector', env: env.ENVIRONMENT, requestId })
    const started = Date.now()
    const path = new URL(request.url).pathname
    try {
      const res = await route(request, env)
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

export default Sentry.withSentry((env: Env) => sentryOptions(env, 'collector'), handler)

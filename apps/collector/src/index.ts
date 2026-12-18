// Collector Worker: POST /v1/batch (T09). /v1/import comes with T48.
import * as Sentry from '@sentry/cloudflare'
import { createLogger, sentryDebugAllowed, sentryOptions } from '@analytics/obs'
import { Router, cors, jsonError, json } from '@analytics/http'
import { createPipeline, DEFAULT_SINKS, expSkip, type RunPipeline } from './pipeline'
import type { EventSink } from './sinks/types'
import { batchHandler } from './routes/batch'

export function createApp(
  deps: { runPipeline?: RunPipeline; sinks?: EventSink[]; now?: () => number } = {},
) {
  const runPipeline = deps.runPipeline ?? createPipeline(deps.sinks ?? DEFAULT_SINKS)
  const app = new Router<Env>({ onError: (err) => void Sentry.captureException(err) })
  // T08: one structured line per request (same shape as the query Worker's). /v1/batch writes its
  // own fuller line (batchKey, counts) in routes/batch.ts, so it is skipped here.
  app.use(async (ctx, next) => {
    const started = Date.now()
    const res = await next()
    if (ctx.url.pathname !== '/v1/batch') {
      createLogger({
        service: 'collector',
        env: ctx.env.ENVIRONMENT,
        requestId: ctx.requestId,
      }).info('request', {
        route: ctx.url.pathname,
        method: ctx.request.method,
        status: res.status,
        durationMs: Date.now() - started,
      })
    }
    return res
  })
  app.use(cors()) // wraps everything, incl. 404/405; answers preflights
  app.get('/__debug/sentry', (ctx) => {
    if (!sentryDebugAllowed(ctx.request, ctx.env)) {
      return jsonError({ status: 404, code: 'not_found', message: 'no route' })
    }
    throw new Error('sentry debug')
  })
  app.get('/healthz', (ctx) => json({ ok: true, service: 'collector', env: ctx.env.ENVIRONMENT }))
  app.get('/healthz/do', async (ctx) => {
    try {
      const stub = ctx.env.LIVE_DO.get(ctx.env.LIVE_DO.idFromName('healthcheck'))
      return json({ ok: true, do: await stub.ping() })
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      return json({ ok: false, do: 'unreachable', error }, { status: 503 })
    }
  })
  app.post('/v1/batch', batchHandler({ runPipeline, now: deps.now }))
  return app
}

const app = createApp()

const handler = {
  fetch: app.fetch,
} satisfies ExportedHandler<Env>

// EXPERIMENT (do not merge): x-exp-skip header skips steps so tail cpuTime can be compared.
const wrapped = Sentry.withSentry((env: Env) => sentryOptions(env, 'collector'), handler)
export default {
  fetch(request, env, ctx) {
    expSkip.clear()
    for (const s of (request.headers.get('x-exp-skip') ?? '').split(',')) if (s) expSkip.add(s)
    return expSkip.has('sentry')
      ? handler.fetch(request, env, ctx)
      : wrapped.fetch!(request, env, ctx)
  },
} satisfies ExportedHandler<Env>

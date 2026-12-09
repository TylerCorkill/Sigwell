// Collector Worker: POST /v1/batch (T09). /v1/import comes with T48.
import * as Sentry from '@sentry/cloudflare'
import { sentryDebugAllowed, sentryOptions } from '@analytics/obs'
import { Router, cors, jsonError, json } from '@analytics/http'
import { runPipeline as defaultPipeline, type RunPipeline } from './pipeline'
import { batchHandler } from './routes/batch'

export function createApp(deps: { runPipeline: RunPipeline; now?: () => number }) {
  const app = new Router<Env>({ onError: (err) => void Sentry.captureException(err) })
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
  app.post('/v1/batch', batchHandler(deps))
  return app
}

const app = createApp({ runPipeline: defaultPipeline })

const handler = {
  fetch: app.fetch,
} satisfies ExportedHandler<Env>

export default Sentry.withSentry((env: Env) => sentryOptions(env, 'collector'), handler)

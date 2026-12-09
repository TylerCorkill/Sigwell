// Collector Worker: POST /v1/batch (T09). /v1/import comes with T48.
import { Router, cors, json } from '@analytics/http'
import { runPipeline as defaultPipeline, type RunPipeline } from './pipeline'
import { batchHandler } from './routes/batch'

export function createApp(deps: { runPipeline: RunPipeline; now?: () => number }) {
  const app = new Router<Env>()
  app.use(cors()) // wraps everything, incl. 404/405; answers preflights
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

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<Env>

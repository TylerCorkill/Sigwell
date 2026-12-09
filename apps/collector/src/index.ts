// Worker: /v1/batch, /v1/import (real logic in later tickets). Stub: healthchecks only.

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url)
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
  },
} satisfies ExportedHandler<Env>

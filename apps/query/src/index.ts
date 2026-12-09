export { LiveDO } from './live/live-do'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/api/healthz') {
      return json({ ok: true, service: 'query', env: env.ENVIRONMENT })
    }
    return json({ error: 'not_found' }, 404)
  },
} satisfies ExportedHandler<Env>

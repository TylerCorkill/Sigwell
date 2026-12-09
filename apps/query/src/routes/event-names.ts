// GET /api/projects/:projectId/event-names (T19 §7)
import { HttpError, json, jsonError, type Ctx } from '@analytics/http'
import type { AuthState } from '@analytics/auth'
import { cacheGet, cachePut, eventNamesCacheKey } from '../cache'
import { fetchEventNames } from '../engines/event-names'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

export async function handleEventNames(ctx: Ctx<Env, AuthState>): Promise<Response> {
  const now = Date.now()
  const projectId = ctx.state.project?.projectId ?? ''
  let cached = false
  let count: number | null = null
  let res: Response
  try {
    const key = await eventNamesCacheKey(projectId, now)
    const hit = await cacheGet(ctx.env, 'event-names', key)
    let body: { ok: true; events: string[] } | null = null
    if (hit !== null) {
      try {
        body = JSON.parse(hit) as { ok: true; events: string[] }
        cached = true
      } catch {
        body = null
      }
    }
    if (!body) {
      body = { ok: true, events: await fetchEventNames(ctx.env, projectId, now) }
      cachePut(ctx.env, ctx.exec, 'event-names', key, JSON.stringify(body))
    }
    count = body.events.length
    res = json(body, { headers: NO_STORE })
  } catch (err) {
    if (!(err instanceof HttpError)) throw err
    res = jsonError(err.spec)
  }
  console.log(
    JSON.stringify({
      level: 'info',
      service: 'query',
      msg: 'event_names',
      project_id: projectId,
      cached,
      latencyMs: Date.now() - now,
      status: res.status,
      count,
    }),
  )
  return res
}

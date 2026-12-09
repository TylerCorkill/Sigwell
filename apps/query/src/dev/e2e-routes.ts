// T32: dev-only helper routes for the Playwright e2e test (tests/e2e). Every route answers
// 404 {"error":"not_found"} unless env.ENVIRONMENT === 'dev' (T03 sets "dev" only for local
// `wrangler dev`), so they never exist on preview or production. No auth: they only exist on a
// developer's machine or a CI runner. Mounted in index.ts; the global requireOrigin() still
// applies to the POST route, so callers send `Origin: <APP_ORIGIN>`.
import type { Handler, Router } from '@analytics/http'
import type { AuthState } from '@analytics/auth'

/** Safety net for debugRunAlarm(): the archive of one day is a handful of runs. */
const MAX_ALARM_RUNS = 50
const PROJECT_RE = /^prj_[0-9A-Za-z]{1,64}$/
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

const JSON_HEADERS = { 'Content-Type': 'application/json' }
const reply = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
const notFound = (): Response => reply(404, { error: 'not_found' })

/** Wraps a handler so it only exists when ENVIRONMENT is exactly "dev". */
const devOnly =
  (handler: Handler<Env, AuthState>): Handler<Env, AuthState> =>
  (ctx) =>
    ctx.env.ENVIRONMENT === 'dev' ? handler(ctx) : notFound()

export const r2List = devOnly(async (ctx) => {
  const prefix = ctx.url.searchParams.get('prefix') ?? ''
  const keys: string[] = []
  let cursor: string | undefined
  for (;;) {
    const page = await ctx.env.EVENTS_BUCKET.list({ prefix, cursor })
    for (const o of page.objects) keys.push(o.key)
    if (!page.truncated) break
    cursor = page.cursor
  }
  return reply(200, { keys })
})

export const r2Get = devOnly(async (ctx) => {
  const key = ctx.url.searchParams.get('key')
  if (!key) return reply(400, { error: 'bad_request', message: 'key is required' })
  const obj = await ctx.env.EVENTS_BUCKET.get(key)
  if (obj === null) return notFound()
  return new Response(obj.body, {
    status: 200,
    headers: { 'Content-Type': 'application/octet-stream' },
  })
})

export const archive = devOnly(async (ctx) => {
  let body: { projectId?: unknown; day?: unknown; events?: unknown }
  try {
    body = (await ctx.request.json()) as typeof body
  } catch {
    return reply(400, { error: 'bad_request', message: 'JSON body required' })
  }
  const { projectId, day, events } = body
  if (
    typeof projectId !== 'string' ||
    !PROJECT_RE.test(projectId) ||
    typeof day !== 'string' ||
    !DAY_RE.test(day) ||
    typeof events !== 'number' ||
    !Number.isInteger(events) ||
    events < 0
  ) {
    return reply(400, { error: 'bad_request', message: 'need projectId, day (YYYY-MM-DD), events' })
  }
  const stub = ctx.env.LIVE_DO.get(ctx.env.LIVE_DO.idFromName(projectId))
  const seed = await stub.debugSeedDay({ day, events })
  const runs: { day: string | null; path: string | null; events: number; done: boolean }[] = []
  for (let i = 0; i < MAX_ALARM_RUNS; i++) {
    const run = await stub.debugRunAlarm()
    runs.push(run)
    if (run.done) return reply(200, { seed, runs })
  }
  return reply(500, { error: 'archive_not_done', message: `not done after ${MAX_ALARM_RUNS} runs` })
})

export function registerE2eRoutes(app: Router<Env, AuthState>): void {
  app.get('/api/__e2e/r2/list', r2List)
  app.get('/api/__e2e/r2/get', r2Get)
  app.post('/api/__e2e/archive', archive)
}

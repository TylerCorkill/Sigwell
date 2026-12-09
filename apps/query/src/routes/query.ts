// POST /api/query?project=prj_… (T19 §1-6, §8)
import { HttpError, json, jsonError, type Ctx } from '@analytics/http'
import type { AuthState } from '@analytics/auth'
import {
  compileInsightsAe,
  shapeAeResult,
  validateInsights,
  type AeRow,
  type InsightsQuery,
} from '@analytics/query-spec'
import { cacheGet, cachePut, queryCacheKey } from '../cache'
import { runAeSql } from '../engines/ae'
import { checkRollupQuery, runRollup } from '../engines/rollup'

const MAX_BODY_BYTES = 16_384
const AE_MAX_DAYS = 90

const NO_STORE = { 'Cache-Control': 'private, no-store' }

interface LogState {
  engine: string | null
  cached: boolean
  sampled: boolean | null
  buckets: number | null
}

function bad(code: string, message: string, status = 400): HttpError {
  return new HttpError({ status, code, message, retryable: false })
}

export async function handleQuery(ctx: Ctx<Env, AuthState>): Promise<Response> {
  const now = Date.now()
  const projectId = ctx.state.project?.projectId ?? ''
  const st: LogState = { engine: null, cached: false, sampled: null, buckets: null }
  let res: Response
  try {
    res = await run(ctx, projectId, now, st)
  } catch (err) {
    if (!(err instanceof HttpError)) throw err
    res = jsonError(err.spec)
  }
  console.log(
    JSON.stringify({
      level: 'info',
      service: 'query',
      msg: 'query',
      project_id: projectId,
      engine: st.engine,
      cached: st.cached,
      sampled: st.sampled,
      latencyMs: Date.now() - now,
      status: res.status,
      buckets: st.buckets,
    }),
  )
  return res
}

async function run(
  ctx: Ctx<Env, AuthState>,
  projectId: string,
  now: number,
  st: LogState,
): Promise<Response> {
  // 1. body
  const bytes = await ctx.request.arrayBuffer()
  if (bytes.byteLength > MAX_BODY_BYTES) throw bad('invalid_query', 'body too large')
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw bad('invalid_query', 'body is not valid JSON')
  }

  // 2. kinds that run in the browser
  const kind = (body as { kind?: unknown } | null)?.kind
  if (kind === 'funnel' || kind === 'retention') {
    throw bad('needs_duckdb', `${kind} queries run in the browser (DuckDB, v1)`, 422)
  }

  // 3. validation
  const v = validateInsights(body, now)
  if (!v.ok) throw bad(v.code, v.message, v.code === 'needs_duckdb' ? 422 : 400)
  const q: InsightsQuery = v.q

  // 4. engine
  const useAe = q.range.lastDays <= AE_MAX_DAYS
  st.engine = useAe ? 'ae' : 'do_rollup'
  if (!useAe) {
    const err = checkRollupQuery(q)
    if (err) throw err
  }

  // 5. cache
  const key = await queryCacheKey(projectId, q, now)
  const hit = await cacheGet(ctx.env, 'query', key)
  if (hit !== null) {
    try {
      const stored = JSON.parse(hit) as { meta: Record<string, unknown>; timestamps?: unknown[] }
      stored.meta = { ...stored.meta, cached: true, latencyMs: Date.now() - now }
      st.cached = true
      st.sampled = stored.meta.sampled === true
      st.engine = String(stored.meta.engine ?? st.engine)
      st.buckets = stored.timestamps?.length ?? null
      return json(stored, { headers: NO_STORE })
    } catch {
      // unreadable entry: treat as a miss
    }
  }

  // 6. run the engine
  let result: { timestamps: number[]; series: unknown[] }
  let meta: Record<string, unknown>
  if (useAe) {
    const compiled = compileInsightsAe(q, { projectId, dataset: ctx.env.AE_DATASET, nowMs: now })
    const ae = await runAeSql(ctx.env, compiled.sql)
    const shaped = shapeAeResult(ae.data as AeRow[], compiled, q)
    result = { timestamps: shaped.timestamps, series: shaped.series }
    meta = { engine: 'ae', sampled: shaped.sampled, rowsRead: ae.rows, sql: compiled.sql }
  } else {
    const r = await runRollup(ctx.env, projectId, q, now)
    result = r.result
    meta = { engine: 'do_rollup', sampled: false, rowsRead: null, sql: r.sql }
  }
  st.sampled = meta.sampled as boolean
  st.buckets = result.timestamps.length
  const out = {
    ok: true,
    timestamps: result.timestamps,
    series: result.series,
    meta: {
      engine: meta.engine,
      sampled: meta.sampled,
      latencyMs: Date.now() - now,
      cached: false,
      rowsRead: meta.rowsRead,
      sql: meta.sql,
    },
  }
  cachePut(ctx.env, ctx.exec, 'query', key, JSON.stringify(out))
  return json(out, { headers: NO_STORE })
}

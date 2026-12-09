// Long-range engine (T19 §4): LiveDO `rollup_day`, queried over RPC.
import { HttpError } from '@analytics/http'
import {
  floorBucket,
  resolveRange,
  shapeAeResult,
  type AeRow,
  type InsightsQuery,
  type InsightsResult,
} from '@analytics/query-spec'
import { utcDay } from '../util'

interface RollupStub {
  readRollupDay(q: {
    fromDay: string
    toDay: string
    events?: string[]
    byCountry?: boolean
  }): Promise<{ day: string; event: string; country?: string; count: number }[]>
}
interface RollupNamespace {
  idFromName(name: string): unknown
  get(id: unknown): RollupStub
}

/** Checks that only the rollup engine needs; they run before the cache is touched. */
export function checkRollupQuery(q: InsightsQuery): HttpError | null {
  if (q.interval !== 'day' && q.interval !== 'week') {
    return new HttpError({
      status: 400,
      code: 'invalid_query',
      message: 'ranges over 90 days support day or week intervals',
      retryable: false,
    })
  }
  if (q.breakdown !== 'none' && q.breakdown !== 'country') {
    return new HttpError({
      status: 422,
      code: 'needs_duckdb',
      message: `breakdown by ${q.breakdown} over more than 90 days needs DuckDB (v1)`,
      retryable: false,
    })
  }
  return null
}

export async function runRollup(
  env: Pick<Env, 'LIVE_DO'>,
  projectId: string,
  q: InsightsQuery,
  nowMs: number,
): Promise<{ result: Omit<InsightsResult, 'meta'>; sql: string }> {
  const range = resolveRange(q, nowMs)
  const fromDay = utcDay(range.startMs)
  const toDay = utcDay(range.endMs - 1)
  const byCountry = q.breakdown === 'country'
  let rows: Awaited<ReturnType<RollupStub['readRollupDay']>>
  try {
    const ns = env.LIVE_DO as unknown as RollupNamespace
    rows = await ns.get(ns.idFromName(projectId)).readRollupDay({
      fromDay,
      toDay,
      events: q.events,
      byCountry,
    })
  } catch (err) {
    console.error(JSON.stringify({ msg: 'rollup_failed', error: String(err) }))
    throw new HttpError({
      status: 503,
      code: 'unavailable',
      message: 'rollup unavailable, try again',
      retryable: true,
      retryAfterSec: 5,
    })
  }
  const aeRows: AeRow[] = rows.map((r) => ({
    t: floorBucket(Date.parse(`${r.day}T00:00:00Z`), q.interval),
    event: r.event,
    ...(byCountry ? { dim: r.country ?? '' } : {}),
    value: r.count,
    max_si: 1,
  }))
  const shaped = shapeAeResult(aeRows, range, q)
  return {
    result: { timestamps: shaped.timestamps, series: shaped.series },
    sql: `rollup_day events=${q.events.join(',')} days=${fromDay}..${toDay} by=${byCountry ? 'country' : 'none'}`,
  }
}

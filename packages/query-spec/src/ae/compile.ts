import { ACTIVE_LAYOUTS, AE_LAYOUTS, DIMENSION_FIELD, slotOf, type AeLayout } from './layouts'
import { sqlInt, sqlString } from './escape'
import { WEEK_MS, WEEK_OFFSET_MS, resolveRange, type ResolvedRange } from '../range'
import type { InsightsQuery } from '../types'

export interface CompileOptions {
  projectId: string
  dataset: string
  nowMs: number
}

export interface CompiledAe extends ResolvedRange {
  sql: string
}

const PROJECT_ID = /^prj_[0-9A-Za-z]{10,40}$/
const DATASET = /^[a-z_][a-z0-9_]*$/

function dimensionField(breakdown: string): string {
  const f = (DIMENSION_FIELD as Record<string, string | undefined>)[breakdown]
  if (!f) throw new Error(`cannot compile breakdown "${breakdown}" to Analytics Engine SQL`)
  return f
}

function selectForLayout(
  layout: AeLayout,
  q: InsightsQuery,
  o: CompileOptions,
  r: ResolvedRange,
): string {
  const s = (f: string) => slotOf(layout, f)
  const time = s('eventTimeMs')
  // Analytics Engine SQL has no toUInt64/toInt64 (only toUInt8/toUInt32, too small for epoch
  // ms), so floor the float division instead of casting.
  const bucket =
    q.interval === 'week'
      ? `floor((${time} - ${sqlInt(WEEK_OFFSET_MS)}) / ${sqlInt(WEEK_MS)}) * ${sqlInt(WEEK_MS)} + ${sqlInt(WEEK_OFFSET_MS)}`
      : `floor(${time} / ${sqlInt(r.bucketMs)}) * ${sqlInt(r.bucketMs)}`
  const value =
    q.aggregation === 'total'
      ? `SUM(_sample_interval * ${s('countWeight')})`
      : `COUNT(DISTINCT ${s('distinctIdHash')})`
  const dimSlot = q.breakdown === 'none' ? null : s(dimensionField(q.breakdown))

  const select = [`  ${bucket} AS t`, `  ${s('event')} AS event`]
  if (dimSlot) select.push(`  ${dimSlot} AS dim`)
  select.push(`  ${value} AS value`, `  MAX(_sample_interval) AS max_si`)

  return [
    'SELECT',
    select.join(',\n'),
    `FROM ${o.dataset}`,
    `WHERE index1 = ${sqlString(o.projectId)}`,
    `  AND ${s('layoutVersion')} = ${sqlInt(layout.version)}`,
    `  AND timestamp >= toDateTime(${sqlInt(Math.floor(r.startMs / 1000) - 3600)})`,
    `  AND ${time} >= ${sqlInt(r.startMs)} AND ${time} < ${sqlInt(r.endMs)}`,
    `  AND ${s('event')} IN (${q.events.map(sqlString).join(', ')})`,
    `GROUP BY ${dimSlot ? 't, event, dim' : 't, event'}`,
    'ORDER BY t',
  ].join('\n')
}

/**
 * Compiles a validated InsightsQuery to AE SQL. One SELECT per live layout, joined with UNION ALL
 * (only layout 1 exists today). Throws on a bad projectId/dataset: those are programming errors.
 */
export function compileInsightsAe(q: InsightsQuery, o: CompileOptions): CompiledAe {
  if (!PROJECT_ID.test(o.projectId)) throw new Error('invalid projectId')
  if (!DATASET.test(o.dataset)) throw new Error('invalid dataset name')
  const r = resolveRange(q, o.nowMs)
  const sql = ACTIVE_LAYOUTS.map((v) => {
    const layout = AE_LAYOUTS[v]
    if (!layout) throw new Error(`unknown AE layout ${v}`)
    return selectForLayout(layout, q, o, r)
  }).join('\nUNION ALL\n')
  return { sql, ...r }
}

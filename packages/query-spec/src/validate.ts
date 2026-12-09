import { Value } from '@sinclair/typebox/value'
import { checkInsightsQuery } from '../generated/validators/insights-query'
import { CONTROL_CHARS } from './ae/escape'
import { resolveRange } from './range'
import { InsightsQuerySchema } from './schema'
import type { InsightsQuery } from './types'

export type QueryErrorCode = 'invalid_query' | 'needs_duckdb' | 'too_many_buckets'
export type ValidateResult =
  { ok: true; q: InsightsQuery } | { ok: false; code: QueryErrorCode; message: string }

export const MAX_BUCKETS = 2500
export const MAX_EVENTS = 10
export const MAX_UNIQUE_USERS_DAYS = 90

const fail = (code: QueryErrorCode, message: string): ValidateResult => ({
  ok: false,
  code,
  message,
})

/** Checks run in order; the first failure wins (ticket T18 §2). */
export function validateInsights(input: unknown, nowMs: number): ValidateResult {
  // 1. Compiled TypeBox validator. Value.Errors (interpretive, no eval) only builds the failure message.
  if (!checkInsightsQuery(input)) {
    const e = Value.Errors(InsightsQuerySchema, input).First()
    return fail('invalid_query', e ? `${e.path || '/'}: ${e.message}` : '/: invalid query')
  }
  const q = input as InsightsQuery

  // 2. events
  if (q.events.length < 1 || q.events.length > MAX_EVENTS) {
    return fail(
      'invalid_query',
      `/events: expected 1..${MAX_EVENTS} events, got ${q.events.length}`,
    )
  }
  for (const [i, name] of q.events.entries()) {
    if (name.length < 1 || name.length > 255) {
      return fail('invalid_query', `/events/${i}: event name must be 1-255 characters`)
    }
    if (CONTROL_CHARS.test(name)) {
      return fail('invalid_query', `/events/${i}: event name must not contain control characters`)
    }
  }

  // 3. property breakdown
  if (q.breakdown.startsWith('property:')) {
    return fail(
      'needs_duckdb',
      `breakdown by property '${q.breakdown.slice('property:'.length)}' needs DuckDB (v1)`,
    )
  }

  // 4. unique users beyond AE retention
  if (q.aggregation === 'unique_users' && q.range.lastDays > MAX_UNIQUE_USERS_DAYS) {
    return fail(
      'needs_duckdb',
      `unique_users over more than ${MAX_UNIQUE_USERS_DAYS} days needs DuckDB (v1)`,
    )
  }

  // 5. bucket count
  const { startMs, endMs, bucketMs } = resolveRange(q, nowMs)
  const buckets = (endMs - startMs) / bucketMs
  if (buckets > MAX_BUCKETS) {
    return fail(
      'too_many_buckets',
      `${buckets} buckets exceeds the limit of ${MAX_BUCKETS}; use a larger interval or a shorter range`,
    )
  }
  return { ok: true, q }
}

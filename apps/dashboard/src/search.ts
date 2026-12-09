export type RangeKey = 'today' | '7d' | '30d' | '90d'
export interface GlobalSearch {
  range: RangeKey // default '30d'
}

const RANGES: readonly RangeKey[] = ['today', '7d', '30d', '90d']

/** Unknown or missing range falls back to '30d'. Never throws. */
export function validateGlobalSearch(s: Record<string, unknown>): GlobalSearch {
  const r = s?.range
  return { range: RANGES.includes(r as RangeKey) ? (r as RangeKey) : '30d' }
}

/** Matches DateRange.lastDays in the query spec. */
export function rangeToLastDays(r: RangeKey): number {
  return { today: 0, '7d': 7, '30d': 30, '90d': 90 }[r]
}

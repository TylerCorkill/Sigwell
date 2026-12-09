export const MAX_BODY_BYTES = 1_048_576
export const MAX_EVENTS = 100
export const MAX_EVENT_BYTES = 32_768
export const KEY_CACHE_TTL_MS = 60_000
export const KEY_CACHE_MAX_ENTRIES = 1_000

export type RateTier = 'low' | 'standard' | 'high'
/** Per write key. Must match the INGEST_RL_* bindings in wrangler.toml (test/wrangler-limits.test.ts). */
export const RATE_TIERS: Record<RateTier, { limit: number; periodSec: number }> = {
  low: { limit: 10, periodSec: 10 },
  standard: { limit: 100, periodSec: 10 },
  high: { limit: 500, periodSec: 10 },
}
/** Per client IP, counted only on write-key cache misses (INGEST_AUTH_RL). */
export const AUTH_GUARD = { limit: 60, periodSec: 10 }

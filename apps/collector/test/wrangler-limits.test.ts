import { describe, expect, it } from 'vitest'
import { parse } from 'smol-toml'
import wranglerToml from '../wrangler.toml?raw'
import { AUTH_GUARD, RATE_TIERS } from '../src/limits'

interface RateLimitEntry {
  name: string
  namespace_id: string
  simple: { limit: number; period: number }
}
type Config = {
  ratelimits?: RateLimitEntry[]
  env?: Record<string, { ratelimits?: RateLimitEntry[] }>
}

const cfg = parse(wranglerToml) as unknown as Config
const envs: Record<string, RateLimitEntry[] | undefined> = {
  dev: cfg.ratelimits,
  preview: cfg.env?.preview?.ratelimits,
  production: cfg.env?.production?.ratelimits,
}

const expected: Record<string, { limit: number; period: number }> = {
  INGEST_RL_LOW: { limit: RATE_TIERS.low.limit, period: RATE_TIERS.low.periodSec },
  INGEST_RL_STANDARD: { limit: RATE_TIERS.standard.limit, period: RATE_TIERS.standard.periodSec },
  INGEST_RL_HIGH: { limit: RATE_TIERS.high.limit, period: RATE_TIERS.high.periodSec },
  INGEST_AUTH_RL: { limit: AUTH_GUARD.limit, period: AUTH_GUARD.periodSec },
}

describe('wrangler.toml ratelimits match src/limits.ts', () => {
  it.each(Object.keys(envs))('%s', (name) => {
    const entries = envs[name] ?? []
    expect(entries.map((e) => e.name).sort()).toEqual(Object.keys(expected).sort())
    for (const e of entries) expect(e.simple).toEqual(expected[e.name])
    expect(new Set(entries.map((e) => e.namespace_id)).size).toBe(entries.length)
  })
})

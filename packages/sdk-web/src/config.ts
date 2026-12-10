// Default collector host: the production ingest domain (apps/collector/wrangler.toml routes, T03).
export const DEFAULT_HOST = 'https://ingest.zeep.ooo'

export const WRITE_KEY_RE = /^wk_(live|test)_[A-Za-z0-9]{16,64}$/

export interface Config {
  writeKey: string
  host: string
  flushAt: number
  flushInterval: number
  maxQueueSize: number
  sampling: Record<string, number>
  debug: boolean
}

export type Options = Partial<Omit<Config, 'writeKey'>> & { writeKey: string }

export const log = (...a: unknown[]): void => console.error('[pulse]', ...a)

/** Validates user options; every bad value is reported once and replaced by its default. */
export function resolveConfig(o: Options): Config {
  const bad = (name: string) => log(`invalid ${name}, using default`)
  let flushAt = 20
  if (o.flushAt !== undefined) {
    if (Number.isInteger(o.flushAt) && o.flushAt >= 1 && o.flushAt <= 100) flushAt = o.flushAt
    else bad('flushAt')
  }
  let flushInterval = 10_000
  if (o.flushInterval !== undefined) {
    if (Number.isFinite(o.flushInterval) && o.flushInterval >= 1000) flushInterval = o.flushInterval
    else bad('flushInterval')
  }
  let maxQueueSize = 1000
  if (o.maxQueueSize !== undefined) {
    if (Number.isInteger(o.maxQueueSize) && o.maxQueueSize >= flushAt) maxQueueSize = o.maxQueueSize
    else bad('maxQueueSize')
  }
  let host = DEFAULT_HOST
  if (o.host !== undefined) {
    const h = typeof o.host === 'string' ? o.host.replace(/\/+$/, '') : ''
    if (/^https?:\/\//.test(h)) host = h
    else bad('host')
  }
  const sampling: Record<string, number> = {}
  if (o.sampling && typeof o.sampling === 'object') {
    for (const [k, r] of Object.entries(o.sampling)) {
      if (typeof r === 'number' && r > 0 && r <= 1) sampling[k] = r
      else log(`invalid sampling rate for ${k}, ignored`)
    }
  }
  return {
    writeKey: o.writeKey,
    host,
    flushAt,
    flushInterval,
    maxQueueSize,
    sampling,
    debug: !!o.debug,
  }
}

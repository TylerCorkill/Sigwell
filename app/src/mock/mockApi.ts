// In-browser stand-in for the Query API and the live gateway. Numbers are
// synthetic but shaped like real product data: weekly seasonality, growth,
// a diurnal curve, and funnels/retention that drop off plausibly.

import type {
  AnalyticsApi, Breakdown, EventRow, FunnelQuery, FunnelResult, InsightsQuery,
  InsightsResult, LiveTick, PipelineStatus, QueryMeta, RetentionQuery, RetentionResult, Series,
} from '../api/types'
import { toEventRow } from '../api/types'
import type { StoredEvent } from '@analytics/spec'
import { CATALOG, DIMENSIONS, PATHS } from './catalog'

// ---- seeded randomness ---------------------------------------------------

function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function hash(s: string) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}
/** Deterministic noise in [1-amp, 1+amp] for a given key. */
function noise(key: string, amp = 0.08) {
  return 1 + (mulberry32(hash(key))() * 2 - 1) * amp
}
const rand = Math.random
function pick<T>(arr: readonly T[]): T { return arr[Math.floor(rand() * arr.length)] }
function pickWeighted(pairs: readonly (readonly [string, number])[]) {
  let r = rand()
  for (const [v, w] of pairs) { if ((r -= w) <= 0) return v }
  return pairs[pairs.length - 1][0]
}
function uuidv7() {
  const ts = Date.now().toString(16).padStart(12, '0')
  const r = () => Math.floor(rand() * 16).toString(16)
  return `${ts.slice(0, 8)}-${ts.slice(8)}-7${r()}${r()}${r()}-${'89ab'[Math.floor(rand() * 4)]}${r()}${r()}${r()}-${Array.from({ length: 12 }, r).join('')}`
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

// ---- volume model --------------------------------------------------------

const DAY = 86_400_000
const HOUR = 3_600_000
const perDay = Object.fromEntries(CATALOG.map(e => [e.name, e.perDay]))

/** Relative activity by hour of day (UTC), peaking mid-afternoon. */
function diurnal(hour: number) {
  return 0.45 + 0.9 * Math.exp(-((hour - 15) ** 2) / 30)
}
const DIURNAL_MEAN = Array.from({ length: 24 }, (_, h) => diurnal(h)).reduce((a, b) => a + b) / 24

/** Expected events of `name` in [t, t+ms). */
function expected(name: string, t: number, ms: number) {
  const d = new Date(t)
  const daysAgo = (Date.now() - t) / DAY
  const growth = Math.pow(0.9975, daysAgo) // ~9% per month
  const weekday = [0.62, 1.05, 1.1, 1.08, 1.06, 0.98, 0.66][d.getUTCDay()]
  const hourShape = ms < DAY ? diurnal(d.getUTCHours()) / DIURNAL_MEAN : 1
  const launchBump = name === 'signed_up' && Math.abs(daysAgo - 19) < 1.5 ? 2.4 : 1
  return (perDay[name] ?? 100) * (ms / DAY) * growth * weekday * hourShape * launchBump
}

const UNIQUE_RATIO: Record<string, number> = {
  $page: 0.21, dashboard_viewed: 0.3, project_created: 0.72, invite_sent: 0.64, export_clicked: 0.55,
}

function bucketMs(interval: InsightsQuery['interval']) {
  return { minute: 60_000, hour: HOUR, day: DAY, week: 7 * DAY }[interval]
}

function dimShares(breakdown: Breakdown): [string, number][] {
  if (breakdown === 'none') return [['All', 1]]
  return DIMENSIONS[breakdown].map(([k, v]) => [k, v])
}

function meta(sql: string, rows: number, source: QueryMeta['source'] = 'clickhouse'): QueryMeta {
  return { source, durationMs: Math.round(40 + rand() * 260), rowsRead: Math.round(rows), cached: rand() < 0.25, sql }
}

function sqlFor(q: InsightsQuery) {
  const agg = q.aggregation === 'total' ? 'count()' : 'uniqCombined(distinct_id)'
  const bucket = { minute: 'toStartOfMinute', hour: 'toStartOfHour', day: 'toStartOfDay', week: 'toMonday' }[q.interval]
  const dim = q.breakdown === 'none' ? '' : `, ${q.breakdown}`
  return `SELECT ${bucket}(timestamp) AS t, event${dim}, ${agg} AS value
FROM events
WHERE project_id = 1042
  AND event IN (${q.events.map(e => `'${e}'`).join(', ')})
  AND event_date >= today() - ${q.range.lastDays}
GROUP BY t, event${dim}
ORDER BY t
SETTINGS max_execution_time = 10`
}

// ---- project -------------------------------------------------------------

const PROJECT = {
  id: 'prj_01JEXW3K8P5Q2R7T9V4M6N8B1C',
  writeKeyId: 'key_01JEXW4A2B3C4D5E6F7G8H9J0K',
}

// ---- live simulation -----------------------------------------------------

const WINDOW_SEC = 15 * 60
const LIVE_SPEEDUP = 1 // events/sec ≈ real rate at this hour

class LiveSim {
  ticks: LiveTick[] = []
  tickSubs = new Set<(t: LiveTick) => void>()
  eventSubs = new Set<(e: EventRow[]) => void>()
  users = Array.from({ length: 400 }, (_, i) => ({
    anon: `anon_${(hash('a' + i) % 1e8).toString(36)}`,
    user: i % 3 === 0 ? undefined : `user_${1000 + i}`,
    country: pickWeighted(DIMENSIONS.country), os: pickWeighted(DIMENSIONS.os),
    browser: pickWeighted(DIMENSIONS.browser), ref: pickWeighted(DIMENSIONS.referrer_domain),
    session: `sess_${Math.floor(rand() * 1e9).toString(36)}`,
    account: `acct_${4000 + (i % 37)}`,
  }))

  constructor() {
    // Backfill the 15-minute Redis window so charts aren't empty on load.
    const now = Math.floor(Date.now() / 1000)
    for (let t = now - WINDOW_SEC; t < now; t++) this.ticks.push(this.makeTick(t))
    setInterval(() => this.step(), 1000)
  }

  rateFor(name: string, tSec: number) {
    return expected(name, tSec * 1000, 1000) * LIVE_SPEEDUP
  }

  poisson(lambda: number) {
    if (lambda > 30) return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * (rand() + rand() + rand() - 1.5) * 2))
    let L = Math.exp(-lambda), k = 0, p = 1
    do { k++; p *= rand() } while (p > L)
    return k - 1
  }

  makeTick(t: number): LiveTick {
    const counts: Record<string, number> = {}
    for (const e of CATALOG) counts[e.name] = this.poisson(this.rateFor(e.name, t))
    return { t, counts }
  }

  /** Builds a full StoredEvent (docs/07 §3) as the collector would write it. */
  makeStored(name: string, t: number): StoredEvent {
    const u = pick(this.users)
    const def = CATALOG.find(c => c.name === name)!
    const isPage = name === '$page'
    const path = isPage ? pick(PATHS) : '/app'
    const properties: Record<string, string | number | boolean> = {}
    for (const p of def.props) {
      if (p.name === 'path') properties.path = path
      else if (p.name === 'title') properties.title = path === '/' ? 'Home' : path.split('/').pop()!.replace(/-/g, ' ')
      else if (p.values) properties[p.name] = pick(p.values)
    }
    const ts = t * 1000 + Math.floor(rand() * 1000)
    const received = ts + 40 + Math.floor(rand() * 400)
    const sent = received - 30
    const iso = (ms: number) => new Date(ms).toISOString()
    const mobile = u.os === 'iOS' || u.os === 'Android'
    return {
      schemaVersion: 1,
      projectId: PROJECT.id,
      environment: 'production',
      messageId: uuidv7(),
      type: isPage ? 'page' : 'track',
      event: name,
      ...(isPage ? { name: String(properties.title ?? '') } : {}),
      anonymousId: u.anon,
      userId: u.user ?? null,
      properties,
      context: {
        library: { name: 'analytics-web', version: '0.4.2' },
        page: { path },
        session: { id: u.session },
        ...(u.user ? { groups: { company: u.account } } : {}),
      },
      timestamp: iso(ts),
      originalTimestamp: iso(ts),
      sentAt: iso(sent),
      receivedAt: iso(received),
      ingest: {
        endpoint: 'batch',
        batchKey: `sha256:${Array.from({ length: 64 }, () => Math.floor(rand() * 16).toString(16)).join('')}`,
        writeKeyId: PROJECT.writeKeyId,
        collectorVersion: '2026.12.1',
        skewMs: 0,
        ip: null,
        geo: { country: u.country },
        flags: ['batch_context_merged', 'ip_dropped'],
      },
      enriched: {
        version: 1,
        ua: { browser: u.browser, os: u.os, deviceType: mobile ? 'mobile' : 'desktop', isBot: false },
        page: { path, referrerDomain: u.ref },
        sessionId: u.session,
        groups: u.user ? { company: u.account } : {},
        sampleRate: 1,
        plan: def.inPlan
          ? { planVersion: 3, status: 'valid', violations: [] }
          : { planVersion: 3, status: 'unplanned', violations: [{ code: 'unplanned_event', message: `${name} is not in tracking plan v3` }] },
      },
    }
  }

  makeEvent(name: string, t: number): EventRow {
    return toEventRow(this.makeStored(name, t))
  }

  step() {
    const t = Math.floor(Date.now() / 1000)
    const tick = this.makeTick(t)
    this.ticks.push(tick)
    if (this.ticks.length > WINDOW_SEC) this.ticks.shift()
    this.tickSubs.forEach(cb => cb(tick))
    if (this.eventSubs.size) {
      // Ship a sample of individual events (the stream view can't render thousands/s).
      const events: EventRow[] = []
      for (const [name, n] of Object.entries(tick.counts)) {
        const shown = name === '$page' ? Math.min(n, 3) : name === 'dashboard_viewed' ? Math.min(n, 1) : n
        for (let i = 0; i < shown; i++) events.push(this.makeEvent(name, t))
      }
      events.sort((a, b) => a.timestamp - b.timestamp)
      this.eventSubs.forEach(cb => cb(events))
    }
  }
}

let sim: LiveSim | null = null
const live = () => (sim ??= new LiveSim())

// ---- the API -------------------------------------------------------------

export const mockApi: AnalyticsApi = {
  async project() {
    return { id: PROJECT.id, name: 'Acme Web App', region: 'us', writeKey: 'wk_live_3fT9qLm2Xc8RvB1nK7pY4dZw' }
  },

  async eventNames() {
    return CATALOG.map(e => e.name)
  },

  async insights(q) {
    await sleep(120 + rand() * 280)
    const step = bucketMs(q.interval)
    const now = Date.now()
    const end = Math.floor(now / step) * step + step
    const start = q.range.lastDays === 0
      ? new Date(new Date(now).setUTCHours(0, 0, 0, 0)).getTime()
      : end - q.range.lastDays * DAY
    const timestamps: number[] = []
    for (let t = Math.floor(start / step) * step; t < end; t += step) timestamps.push(t / 1000)

    const series: Series[] = []
    let rows = 0
    for (const ev of q.events) {
      for (const [dim, share] of dimShares(q.breakdown)) {
        const data = timestamps.map(ts => {
          const t = ts * 1000
          const span = Math.min(step, now - t)
          if (span <= 0) return 0
          let v = expected(ev, t, span) * share * noise(`${ev}|${dim}|${t}`, step < DAY ? 0.15 : 0.06)
          rows += v
          if (q.aggregation === 'unique_users') v *= UNIQUE_RATIO[ev] ?? 0.9
          return Math.round(v)
        })
        series.push({ label: q.breakdown === 'none' ? ev : q.events.length > 1 ? `${ev} · ${dim}` : dim, data })
      }
    }
    const source = q.interval === 'minute' ? 'clickhouse' : q.range.lastDays > 395 ? 'archive' : 'rollup'
    return { timestamps, series, meta: meta(sqlFor(q), rows, source) }
  },

  async funnel(q: FunnelQuery): Promise<FunnelResult> {
    await sleep(200 + rand() * 400)
    const top = Math.round(expected(q.steps[0], Date.now() - q.range.lastDays * DAY, q.range.lastDays * DAY) * (UNIQUE_RATIO[q.steps[0]] ?? 0.9))
    const windowBoost = Math.min(1, 0.7 + q.conversionWindowDays * 0.05)
    const rate = (from: string, to: string) => {
      const known: Record<string, number> = {
        'signed_up>onboarding_completed': 0.64, 'onboarding_completed>project_created': 0.81,
        'project_created>invite_sent': 0.42, 'invite_sent>checkout_started': 0.23,
        'checkout_started>plan_upgraded': 0.46, '$page>signed_up': 0.034,
      }
      return (known[`${from}>${to}`] ?? 0.35 * noise(from + to, 0.3)) * windowBoost
    }
    const counts = [top]
    for (let i = 1; i < q.steps.length; i++) counts.push(Math.round(counts[i - 1] * rate(q.steps[i - 1], q.steps[i])))
    const steps = q.steps.map((event, i) => ({
      event, count: counts[i],
      medianSecondsFromPrev: i === 0 ? null : Math.round(300 * Math.pow(4, i) * noise(event, 0.5)),
    }))
    const byBreakdown = q.breakdown === 'none' ? undefined : dimShares(q.breakdown).map(([label, share]) => {
      const tilt = noise(label + q.steps.join(), 0.25)
      return { label, counts: counts.map((c, i) => Math.round(c * share * Math.pow(tilt, i))) }
    })
    const sql = `SELECT ${q.breakdown === 'none' ? '' : q.breakdown + ', '}level, count() AS users
FROM (
  SELECT distinct_id,${q.breakdown === 'none' ? '' : ' any(' + q.breakdown + ') AS ' + q.breakdown + ','}
    windowFunnel(${q.conversionWindowDays * 86400})(timestamp,
      ${q.steps.map(s => `event = '${s}'`).join(',\n      ')}) AS level
  FROM events
  WHERE project_id = 1042 AND event_date >= today() - ${q.range.lastDays}
  GROUP BY distinct_id
)
GROUP BY ${q.breakdown === 'none' ? '' : q.breakdown + ', '}level`
    return { steps, byBreakdown, meta: meta(sql, top * 40) }
  },

  async retention(q: RetentionQuery): Promise<RetentionResult> {
    await sleep(250 + rand() * 350)
    const unit = q.period === 'day' ? DAY : 7 * DAY
    const now = Date.now()
    // Weeks start Monday; the Unix epoch was a Thursday, so shift by 4 days.
    const offset = q.period === 'week' ? 4 * DAY : 0
    const base = Math.floor((now - offset) / unit) * unit + offset
    const cohorts = []
    // Retention curve: steep early drop, then a flattening "smile" floor.
    const floor = q.returnEvent === '$page' ? 0.22 : q.returnEvent === 'dashboard_viewed' ? 0.17 : 0.08
    for (let c = q.cohorts - 1; c >= 0; c--) {
      const start = base - c * unit
      const size = Math.round(expected(q.startEvent, start, unit) * noise('size' + start, 0.1))
      const improving = 1 + (q.cohorts - c) * 0.012 // newer cohorts retain a bit better
      const values: number[] = []
      for (let p = 0; p <= c; p++) {
        if (p === 0) { values.push(1); continue }
        const r = (floor + (1 - floor) * Math.exp(-p / (q.period === 'day' ? 2.2 : 1.4)) * 0.55) * improving
        values.push(Math.min(1, r * noise(`${start}|${p}`, 0.07)))
      }
      cohorts.push({ start, size, values })
    }
    const sql = `SELECT cohort, period, uniqExact(distinct_id) AS users
FROM (
  SELECT distinct_id, toStartOf${q.period === 'day' ? 'Day' : 'Week'}(min(timestamp)) AS cohort
  FROM events WHERE project_id = 1042 AND event = '${q.startEvent}' GROUP BY distinct_id
) AS c
JOIN events AS e USING distinct_id
WHERE e.event = '${q.returnEvent}'
GROUP BY cohort, dateDiff('${q.period}', cohort, e.timestamp) AS period`
    return { cohorts, meta: meta(sql, 4_200_000) }
  },

  async pipeline(): Promise<PipelineStatus> {
    await sleep(80)
    const t = Math.floor(Date.now() / 1000)
    const last = live().ticks.slice(-10)
    const rps = last.reduce((s, x) => s + Object.values(x.counts).reduce((a, b) => a + b, 0), 0) / Math.max(1, last.length)
    const wobble = (k: string, a: number) => noise(k + Math.floor(t / 5), a)
    return {
      collectorRps: Math.round(rps / 18 * wobble('rps', 0.1)), // ~18 events per SDK batch request
      collectorP99Ms: Math.round(14 * wobble('p99', 0.3)),
      kafkaLag: [
        { topic: 'raw_events → enricher', lag: Math.round(120 * wobble('l1', 0.6)), partitions: 48 },
        { topic: 'raw_events → archive sink', lag: Math.round(rps * 160 * wobble('l2', 0.2)), partitions: 48 },
        { topic: 'enriched_events → clickhouse', lag: Math.round(800 * wobble('l3', 0.5)), partitions: 48 },
        { topic: 'enriched_events → aggregator', lag: Math.round(40 * wobble('l4', 0.8)), partitions: 48 },
      ],
      dlqLastHour: [
        { reason: 'schema: missing required property `plan`', count: Math.round(37 * wobble('d1', 0.3)) },
        { reason: 'event not in tracking plan: `export_clicked`', count: Math.round(640 / 24 * wobble('d2', 0.3)) },
        { reason: 'timestamp > 7 days in future', count: Math.round(3 * wobble('d3', 0.9)) },
      ],
      clickhouseIngestLagSec: +(2.4 * wobble('ch', 0.4)).toFixed(1),
      liveLatencyP95Ms: Math.round(1180 * wobble('live', 0.2)),
      archiveLastFlush: (Math.floor(t / 300) * 300) * 1000,
      archiveFilesToday: Math.floor((t % 86400) / 300) * 48,
      storage: [
        { tier: 'Redis', detail: 'live window, 15 min TTL', bytes: 38e6 },
        { tier: 'ClickHouse hot', detail: 'SSD, 0–30 days', bytes: 612e9 },
        { tier: 'ClickHouse warm', detail: 'S3-backed, 30 d–13 mo', bytes: 4.1e12 },
        { tier: 'Archive', detail: 'Parquet/Iceberg on S3, forever', bytes: 21.7e12 },
      ],
    }
  },

  async eventDefinitions() {
    await sleep(60)
    return CATALOG.map(e => ({
      name: e.name, description: e.description, inPlan: e.inPlan,
      volume7d: Math.round(Array.from({ length: 7 }, (_, i) => expected(e.name, Date.now() - (i + 1) * DAY, DAY)).reduce((a, b) => a + b)),
      lastSeen: Date.now() - Math.floor(rand() * 20_000),
      properties: e.props.map(({ name, type, required }) => ({ name, type, required })),
    }))
  },

  subscribeTicks(cb) {
    const s = live(); s.tickSubs.add(cb); return () => { s.tickSubs.delete(cb) }
  },
  subscribeEvents(cb) {
    const s = live(); s.eventSubs.add(cb); return () => { s.eventSubs.delete(cb) }
  },
  recentTicks() { return live().ticks.slice() },
}

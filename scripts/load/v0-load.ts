// T32: v0 load script. Replays traffic shaped like prototypes/v0-simulator.html against a collector
// at the 3M events/month rate (1.157 events/s, Poisson arrivals), calling POST /v1/batch with fetch.
//
//   pnpm --filter @analytics/scripts load -- --minutes 60                  # run A (1x)
//   pnpm --filter @analytics/scripts load -- --minutes 60 --burst-multiplier 10 --burst-minutes 5   # run B
//   pnpm --filter @analytics/scripts load -- --dry-run --minutes 5          # no network
//
// Env (scripts/load/.env, see .env.example): LOAD_INGEST_URL, LOAD_PROJECT_ID, LOAD_WRITE_KEY.
// Writes scripts/load/results/<ISO start>.json. See scripts/load/README.md.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import type { BatchRequest, WireEvent } from '@analytics/spec'
import { EVENTS_PER_SECOND, TrafficModel, makeRng } from './traffic-model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const LIBRARY_NAME = 'pulse-load'
const FLUSH_INTERVAL_MS = 10_000
const DRAIN_MS = 30_000
const RESEND_PROBABILITY = 0.02
const BACKOFF_MAX_MS = 30_000
/** Allowed start window (UTC minutes of the day): 00:30 .. 22:30. */
const START_MIN = 30
const START_MAX = 22 * 60 + 30

export interface LoadOptions {
  minutes: number
  batchSize: number
  burstMultiplier: number
  burstMinutes: number
  burstStartMinute: number
  seed: number
}

/** Rate multiplier at `minute` minutes after the start (the burst window is [start, start+len)). */
export function multiplierAt(o: LoadOptions, minute: number): number {
  const inBurst =
    o.burstMultiplier > 1 &&
    minute >= o.burstStartMinute &&
    minute < o.burstStartMinute + o.burstMinutes
  return inBurst ? o.burstMultiplier : 1
}

export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Math.round(sorted[idx]! * 100) / 100
}

export function backoffMs(attempt: number, rnd: () => number = Math.random): number {
  const base = Math.min(BACKOFF_MAX_MS, 1000 * 2 ** (attempt - 1))
  return Math.round(base * (0.5 + rnd())) // jitter 0.5x .. 1.5x
}

function parseOptions(argv: string[]): {
  opts: LoadOptions
  dryRun: boolean
  noTimeGuard: boolean
  resultsDir: string
} {
  // pnpm forwards a literal "--" before the script's own flags.
  const { values } = parseArgs({
    args: argv.filter((a) => a !== '--'),
    options: {
      minutes: { type: 'string', default: '60' },
      'batch-size': { type: 'string', default: '20' },
      'burst-multiplier': { type: 'string', default: '1' },
      'burst-minutes': { type: 'string', default: '5' },
      'burst-start-minute': { type: 'string', default: '30' },
      seed: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'no-time-guard': { type: 'boolean', default: false },
      'results-dir': { type: 'string', default: join(HERE, 'results') },
    },
    strict: true,
  })
  const num = (name: string, v: string | undefined, min: number): number => {
    const n = Number(v)
    if (!Number.isFinite(n) || n < min) fail(2, `--${name} must be a number >= ${min}`)
    return n
  }
  const opts: LoadOptions = {
    minutes: num('minutes', values.minutes, 0.01),
    batchSize: Math.floor(num('batch-size', values['batch-size'], 1)),
    burstMultiplier: num('burst-multiplier', values['burst-multiplier'], 1),
    burstMinutes: num('burst-minutes', values['burst-minutes'], 0),
    burstStartMinute: num('burst-start-minute', values['burst-start-minute'], 0),
    seed: values.seed === undefined ? randomBytes(4).readUInt32BE() : num('seed', values.seed, 0),
  }
  if (opts.batchSize > 100) fail(2, '--batch-size must be <= 100 (collector limit)')
  return {
    opts,
    dryRun: values['dry-run'],
    noTimeGuard: values['no-time-guard'],
    resultsDir: values['results-dir'],
  }
}

function fail(code: number, message: string): never {
  console.error(message)
  process.exit(code)
}

function makeBody(events: WireEvent[], now: number): string {
  const body: BatchRequest = {
    sentAt: new Date(now).toISOString(),
    attempt: 1,
    context: { library: { name: LIBRARY_NAME, version: libraryVersion() } },
    batch: events as unknown as Record<string, unknown>[],
  }
  return JSON.stringify(body)
}

let cachedVersion: string | undefined
/** Package version of @analytics/scripts, sent as context.library.version. */
function libraryVersion(): string {
  cachedVersion ??= (
    JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8')) as { version: string }
  ).version
  return cachedVersion
}

// ------------------------------------------------------------------------------------------
// dry run: plan the batches in virtual time, no network, no sleeping

export function planBatches(opts: LoadOptions, runId: string, startMs: number) {
  const model = new TrafficModel({ seed: opts.seed, loadRunId: runId })
  const endMs = startMs + opts.minutes * 60_000
  const batches: { sentAtMs: number; events: WireEvent[] }[] = []
  let buf: WireEvent[] = []
  let bufStart = 0
  let t = startMs
  let events = 0
  const flush = (at: number) => {
    if (buf.length > 0) batches.push({ sentAtMs: at, events: buf })
    buf = []
  }
  for (;;) {
    t += model.nextGapSec(multiplierAt(opts, (t - startMs) / 60_000)) * 1000
    // the 10 s timer fires before this event if the buffer has been waiting that long
    if (buf.length > 0 && t - bufStart >= FLUSH_INTERVAL_MS) flush(bufStart + FLUSH_INTERVAL_MS)
    if (t >= endMs) break
    const e = model.nextEvent(t)
    if (buf.length === 0) bufStart = t
    buf.push(e)
    events++
    if (buf.length >= opts.batchSize) flush(t)
  }
  flush(endMs)
  return { batches, events }
}

// ------------------------------------------------------------------------------------------
// the real run

interface Stats {
  eventsGenerated: number
  batchesSent: number
  requestsSent: number
  responsesByStatus: Record<string, number>
  acceptedNew: number
  acceptedDuplicate: number
  duplicateAfterLostAck: number
  rejectedByCode: Record<string, number>
  unackedEvents: number
  latenciesMs: number[]
}

interface Ack {
  ok?: boolean
  accepted?: number
  duplicate?: boolean
  rejected?: { code?: string }[]
  error?: { code?: string; retryable?: boolean; retryAfterSec?: number }
}

async function run(opts: LoadOptions, noTimeGuard: boolean, resultsDir: string): Promise<void> {
  const ingestUrl = process.env.LOAD_INGEST_URL
  const projectId = process.env.LOAD_PROJECT_ID
  const writeKey = process.env.LOAD_WRITE_KEY
  if (!ingestUrl || !projectId || !writeKey) {
    fail(2, 'set LOAD_INGEST_URL, LOAD_PROJECT_ID and LOAD_WRITE_KEY (scripts/load/.env)')
  }
  const startMs = Date.now()
  const startDate = new Date(startMs)
  const utcMinute = startDate.getUTCHours() * 60 + startDate.getUTCMinutes()
  if (!noTimeGuard && (utcMinute < START_MIN || utcMinute > START_MAX)) {
    fail(
      1,
      `refusing to start at ${startDate.toISOString()}: runs must start between 00:30 and 22:30 UTC so the whole run stays in one receive day (dt). Retry in the window.`,
    )
  }
  const dt = startDate.toISOString().slice(0, 10)
  const loadRunId = `load_${dt.replaceAll('-', '')}_${randomBytes(4).toString('hex')}`
  const auth = 'Basic ' + Buffer.from(`${writeKey}:`).toString('base64')
  const url = `${ingestUrl.replace(/\/$/, '')}/v1/batch`
  console.log(
    JSON.stringify({
      msg: 'load_start',
      loadRunId,
      projectId,
      target: new URL(url).origin,
      minutes: opts.minutes,
      batchSize: opts.batchSize,
      burst: opts.burstMultiplier > 1 && {
        multiplier: opts.burstMultiplier,
        fromMinute: opts.burstStartMinute,
        minutes: opts.burstMinutes,
      },
      ratePerSec: EVENTS_PER_SECOND,
      seed: opts.seed,
    }),
  )

  const stats: Stats = {
    eventsGenerated: 0,
    batchesSent: 0,
    requestsSent: 0,
    responsesByStatus: {},
    acceptedNew: 0,
    acceptedDuplicate: 0,
    duplicateAfterLostAck: 0,
    rejectedByCode: {},
    unackedEvents: 0,
    latenciesMs: [],
  }
  const bump = (m: Record<string, number>, k: string, n = 1) => (m[k] = (m[k] ?? 0) + n)

  let stopping = false
  let interrupted = false
  let fatal: string | null = null
  const abort = new AbortController()
  const wake: (() => void)[] = []
  const rng = makeRng(opts.seed ^ 0x9e3779b9)

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (abort.signal.aborted) return resolve()
      const done = () => {
        clearTimeout(timer)
        abort.signal.removeEventListener('abort', done)
        const i = wake.indexOf(done)
        if (i >= 0) wake.splice(i, 1)
        resolve()
      }
      const timer = setTimeout(done, ms)
      abort.signal.addEventListener('abort', done)
      wake.push(done)
    })

  const onSignal = () => {
    if (stopping) {
      abort.abort() // second signal: stop waiting
      return
    }
    stopping = true
    interrupted = true
    console.log(JSON.stringify({ msg: 'interrupt', note: 'flushing pending events' }))
    for (const w of [...wake]) w()
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)

  async function post(
    body: string,
  ): Promise<{ status: number; ack: Ack | null; retryAfter: number | null }> {
    const t0 = performance.now()
    stats.requestsSent++
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json' },
        body,
        signal: abort.signal,
      })
      const text = await res.text()
      stats.latenciesMs.push(performance.now() - t0)
      bump(stats.responsesByStatus, String(res.status))
      let ack: Ack | null = null
      try {
        ack = JSON.parse(text) as Ack
      } catch {
        // non-JSON body (e.g. a proxy error page)
      }
      const h = Number(res.headers.get('retry-after'))
      return { status: res.status, ack, retryAfter: Number.isFinite(h) && h > 0 ? h : null }
    } catch {
      if (!abort.signal.aborted) {
        stats.latenciesMs.push(performance.now() - t0)
        bump(stats.responsesByStatus, 'network_error')
      }
      return { status: 0, ack: null, retryAfter: null }
    }
  }

  /** Sends one batch until it is acked, dropped or the run is aborted. Handles every status per doc 07 section 2. */
  async function deliver(events: WireEvent[], body: string, isResend = false): Promise<void> {
    let attempt = 0
    let lostAck = false
    for (;;) {
      if (abort.signal.aborted) {
        stats.unackedEvents += events.length
        return
      }
      attempt++
      const { status, ack, retryAfter } = await post(body)
      if (abort.signal.aborted && status === 0) {
        stats.unackedEvents += events.length
        return
      }
      if (status === 200 && ack?.ok) {
        const n = ack.accepted ?? 0
        if (ack.duplicate === true && !lostAck) stats.acceptedDuplicate += n
        else {
          stats.acceptedNew += n
          // A duplicate answer to a batch whose earlier attempt never got a 200 means the first
          // attempt was stored but its ack was lost: that is the batch's first accepted copy.
          if (ack.duplicate === true) stats.duplicateAfterLostAck += n
        }
        for (const r of ack.rejected ?? []) bump(stats.rejectedByCode, r.code ?? 'unknown')
        if (!isResend && attempt === 1 && rng() < RESEND_PROBABILITY) {
          await deliver(events, body, true) // lost-ack simulation: identical body again
        }
        return
      }
      if (status === 401 || status === 403) {
        stats.unackedEvents += events.length
        fatal = `${status} ${ack?.error?.code ?? ''}`.trim()
        stopping = true
        console.error(JSON.stringify({ msg: 'load_fatal', status, code: ack?.error?.code }))
        for (const w of [...wake]) w()
        return
      }
      if (status === 413) {
        if (events.length <= 1) {
          stats.unackedEvents += events.length
          return
        }
        const mid = Math.ceil(events.length / 2)
        const now = Date.now()
        const halves = [events.slice(0, mid), events.slice(mid)]
        await Promise.all(halves.map((h) => deliver(h, makeBody(h, now))))
        return
      }
      if (status === 429) {
        lostAck = true
        const sec = ack?.error?.retryAfterSec ?? retryAfter ?? 1
        await sleep(sec * 1000)
        continue
      }
      if (status === 0 || status >= 500 || ack?.error?.retryable === true) {
        lostAck = true
        await sleep(backoffMs(attempt))
        continue
      }
      // any other 4xx: not retryable
      stats.unackedEvents += events.length
      return
    }
  }

  const inFlight = new Set<Promise<void>>()
  const sendBatch = (events: WireEvent[]): void => {
    if (events.length === 0) return
    stats.batchesSent++
    const p = deliver(events, makeBody(events, Date.now())).finally(() => inFlight.delete(p))
    inFlight.add(p)
  }

  // ---- generation loop
  const model = new TrafficModel({ seed: opts.seed, loadRunId })
  const endMs = startMs + opts.minutes * 60_000
  let buf: WireEvent[] = []
  let bufStart = 0
  const flush = () => {
    const events = buf
    buf = []
    sendBatch(events)
  }
  const timer = setInterval(() => {
    if (buf.length > 0 && Date.now() - bufStart >= FLUSH_INTERVAL_MS) flush()
  }, 500)

  let nextAt = startMs + model.nextGapSec(1) * 1000
  let lastReport = startMs
  while (!stopping && nextAt < endMs) {
    const wait = nextAt - Date.now()
    if (wait > 0) await sleep(wait)
    if (stopping) break
    const e = model.nextEvent(nextAt)
    if (buf.length === 0) bufStart = Date.now()
    buf.push(e)
    stats.eventsGenerated++
    if (buf.length >= opts.batchSize) flush()
    nextAt += model.nextGapSec(multiplierAt(opts, (nextAt - startMs) / 60_000)) * 1000
    if (Date.now() - lastReport >= 60_000) {
      lastReport = Date.now()
      console.log(
        JSON.stringify({
          msg: 'load_progress',
          minute: Math.round((lastReport - startMs) / 60_000),
          events: stats.eventsGenerated,
          statuses: stats.responsesByStatus,
        }),
      )
    }
  }
  clearInterval(timer)
  flush() // pending partial batch

  // ---- drain: wait for in-flight requests and their retries
  const drainTimer = setTimeout(() => abort.abort(), interrupted ? DRAIN_MS : 10 * 60_000)
  await Promise.allSettled([...inFlight])
  while (inFlight.size > 0) await Promise.allSettled([...inFlight])
  clearTimeout(drainTimer)
  process.off('SIGINT', onSignal)
  process.off('SIGTERM', onSignal)

  const sorted = [...stats.latenciesMs].sort((a, b) => a - b)
  const endTime = new Date()
  const results = {
    loadRunId,
    dt,
    projectId,
    target: new URL(url).origin,
    start: startDate.toISOString(),
    end: endTime.toISOString(),
    interrupted,
    fatal,
    config: {
      minutes: opts.minutes,
      batchSize: opts.batchSize,
      burstMultiplier: opts.burstMultiplier,
      burstMinutes: opts.burstMinutes,
      burstStartMinute: opts.burstStartMinute,
      seed: opts.seed,
      ratePerSec: EVENTS_PER_SECOND,
      libraryVersion: libraryVersion(),
    },
    eventsGenerated: stats.eventsGenerated,
    batchesSent: stats.batchesSent,
    requestsSent: stats.requestsSent,
    responsesByStatus: stats.responsesByStatus,
    acceptedNew: stats.acceptedNew,
    acceptedDuplicate: stats.acceptedDuplicate,
    duplicateAfterLostAck: stats.duplicateAfterLostAck,
    rejectedByCode: stats.rejectedByCode,
    unackedEvents: stats.unackedEvents,
    latencyMs: {
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      p99: percentile(sorted, 99),
    },
  }
  mkdirSync(resultsDir, { recursive: true })
  const file = join(resultsDir, `${startDate.toISOString().replaceAll(':', '-')}.json`)
  writeFileSync(file, JSON.stringify(results, null, 2) + '\n')
  console.log(JSON.stringify({ msg: 'load_done', file, ...results }))
  process.exit(fatal ? 1 : interrupted ? 130 : 0)
}

async function main(): Promise<void> {
  const { opts, dryRun, noTimeGuard, resultsDir } = parseOptions(process.argv.slice(2))
  if (dryRun) {
    const startMs = Date.now()
    const { batches, events } = planBatches(opts, 'load_dryrun', startMs)
    console.log(
      JSON.stringify({
        msg: 'dry_run',
        minutes: opts.minutes,
        events,
        batches: batches.length,
        eventsPerSec: Math.round((events / (opts.minutes * 60)) * 1000) / 1000,
        firstBatch: batches[0]
          ? JSON.parse(makeBody(batches[0].events, batches[0].sentAtMs))
          : null,
      }),
    )
    return
  }
  await run(opts, noTimeGuard, resultsDir)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main()
}

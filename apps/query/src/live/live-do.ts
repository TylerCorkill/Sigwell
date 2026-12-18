import { DurableObject } from 'cloudflare:workers'
import type {
  LiveDOApi,
  LiveIngestEvent,
  LiveIngestResult,
  LiveIngestSummary,
} from '@analytics/spec'
import { runArchiveAlarm, type ArchiveRunResult } from './archive/alarm'
import { assertDebugAllowed, seedDay } from './archive/debug'
import { nextArchiveAlarm } from './archive/schedule'
import { r2Store, type ArchiveStore } from './archive/store'
import { migrate } from './schema'
// T15 hooks: WebSocket side lives in ws.ts
import * as ws from './ws'
import { LIVE_WINDOW_MS, ROLLUP_5M_RETENTION_MS, SECONDS_WINDOW_MS, aggregate } from './windows'

const KEY_RE = /^sha256:[0-9a-f]{64}$/
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
/** DO SQLite caps a BLOB/row at 2 MB; keep headroom. */
const MAX_GZ_BYTES = 1_900_000
/** Stop accepting new batches here (doc 00 §8: 1 GB per object, leave room for archive). */
const MAX_DB_BYTES = 500 * 1024 * 1024
const MAX_EVENT_FILTER = 50
const PRUNE_EVERY_MS = 60_000

export interface IngestDelta {
  /** summary.receivedAt (ms) and summary.day, passed through. */
  receivedAt: number
  day: string
  /** unix second -> event -> weighted count added by THIS batch, only events with ts >= receivedAt - 120 s. */
  seconds: Map<number, Map<string, number>>
  /** All accepted events of the batch, in batch order, any age. */
  events: LiveIngestEvent[]
  /** Event-time days before the receive day that this batch changed: day -> event -> weighted count added. */
  lateDays: Map<string, Map<string, number>>
  /** T15: 10 s bucket start -> event -> weighted count written to live_10s by THIS batch. */
  tenSeconds: Map<number, Map<string, number>>
}

function log(obj: Record<string, unknown>): void {
  console.log(JSON.stringify(obj))
}

export class LiveDO extends DurableObject<Env> implements LiveDOApi {
  /** unix second -> event -> weighted count. Lost on hibernation/eviction (accepted). */
  seconds = new Map<number, Map<string, number>>()
  private lastPrunedAt = 0
  /** T15: pending/lastFlush for WebSocket push. Lost on hibernation (accepted). */
  wsPush = ws.newWsState()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    void ctx.blockConcurrencyWhile(async () => {
      migrate(ctx.storage.sql)
    })
    ws.installAutoResponse(ctx) // T15
  }

  /** Used by the collector's /healthz/do. */
  async ping() {
    return 'pong'
  }

  dbBytes(): number {
    return this.ctx.storage.sql.databaseSize
  }

  // --- T15: WebSocket hooks (logic in ws.ts) ---------------------------------------------
  protected onIngested(delta: IngestDelta): void {
    ws.pushDelta(this.ctx, this.wsPush, delta)
  }

  override fetch(request: Request): Response {
    return ws.handleUpgrade(this.ctx, request)
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    ws.handleMessage(this.ctx, socket, message)
  }

  webSocketClose(socket: WebSocket, code: number, reason: string): void {
    ws.handleClose(this.ctx, socket, code, reason)
  }

  webSocketError(socket: WebSocket): void {
    ws.handleError(this.ctx, socket)
  }

  async revoke(userId: string): Promise<{ closed: number }> {
    return ws.revokeUser(this.ctx, userId)
  }
  // --- end T15 ---------------------------------------------------------------------------

  async ingest(key: string, gz: Uint8Array, summary: LiveIngestSummary): Promise<LiveIngestResult> {
    const t0 = Date.now()
    const sql = this.ctx.storage.sql
    let rowsWritten = 0

    // 1. Validate input.
    if (typeof key !== 'string' || key.length > 128 || !KEY_RE.test(key)) {
      throw new Error('invalid batch key')
    }
    if (!summary || typeof summary.day !== 'string' || !DAY_RE.test(summary.day)) {
      throw new Error('invalid day')
    }
    if (!(gz instanceof Uint8Array) || gz.byteLength > MAX_GZ_BYTES) {
      throw new Error('invalid gz')
    }
    if (typeof summary.projectId !== 'string' || summary.projectId === '') {
      throw new Error('invalid projectId')
    }
    if (!Number.isFinite(summary.receivedAt) || !Array.isArray(summary.events)) {
      throw new Error('invalid summary')
    }
    const projectId = summary.projectId

    const done = (isNew: boolean, result: LiveIngestResult): LiveIngestResult => {
      log({
        msg: 'live_ingest',
        projectId,
        batchKey: key,
        isNew,
        events: summary.events.length,
        rowsWritten,
        dbBytes: this.dbBytes(),
        ms: Date.now() - t0,
      })
      return result
    }

    // 2. Project binding. No await from here to the end of the write section.
    const bound = sql.exec(`SELECT value FROM meta WHERE key = 'project_id'`).toArray()
    if (bound.length === 0) {
      const c = sql.exec(`INSERT INTO meta (key, value) VALUES ('project_id', ?)`, projectId)
      c.toArray()
      rowsWritten += c.rowsWritten
    } else if (bound[0]!.value !== projectId) {
      console.error(JSON.stringify({ msg: 'live_project_mismatch', projectId }))
      throw new Error('project mismatch')
    }

    // 3. Duplicate check.
    if (sql.exec(`SELECT 1 FROM batches WHERE key = ?`, key).toArray().length > 0) {
      return done(false, { ok: true, isNew: false })
    }

    // 4. Size guard (new keys only).
    if (this.dbBytes() > MAX_DB_BYTES) {
      console.error(
        JSON.stringify({ msg: 'live_do_size_guard', projectId, dbBytes: this.dbBytes() }),
      )
      return done(false, { ok: false, code: 'storage_full', retryable: true })
    }

    // 5. Write in one transaction.
    const agg = aggregate(summary)
    if (agg.clamped > 0) log({ msg: 'live_ts_clamped', projectId, count: agg.clamped })
    let isNew = false
    this.ctx.storage.transactionSync(() => {
      const c = sql.exec(
        `INSERT OR IGNORE INTO batches (key, day, received_at, events, gz) VALUES (?,?,?,?,?)`,
        key,
        summary.day,
        summary.receivedAt,
        summary.events.length,
        gz,
      )
      c.toArray()
      rowsWritten += c.rowsWritten
      isNew = c.rowsWritten > 0
      if (!isNew) return
      const upsert = (table: string, cols: string[], vals: (string | number)[]) => {
        const keys = cols.slice(0, -1).join(', ')
        const q =
          `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(',')}) ` +
          `ON CONFLICT (${keys}) DO UPDATE SET count = count + excluded.count`
        const cur = sql.exec(q, ...vals)
        cur.toArray()
        rowsWritten += cur.rowsWritten
      }
      // T04: one total row per 10 s bucket (event ''). Its only reader is the live backfill in
      // ws.ts, which sums per bucket; per-event rows cost ~6 writes per batch plus their prune
      // deletes (doc 10 section 5). Per-event 10 s counts still reach sockets via tenSeconds.
      const live10sTotals = new Map<number, number>()
      for (const r of agg.live10s.values()) {
        live10sTotals.set(r.bucket, (live10sTotals.get(r.bucket) ?? 0) + r.count)
      }
      for (const [bucket, count] of live10sTotals) {
        upsert('live_10s', ['bucket', 'event', 'dim', 'count'], [bucket, '', '', count])
      }
      // T04: rollup_5m is no longer written (~4.4 rows per batch, nothing reads it; the query
      // Worker uses AE up to 90 days and rollup_day beyond). Table and readRollup5m stay.
      for (const r of agg.rollupDay.values()) {
        upsert(
          'rollup_day',
          ['day', 'event', 'country', 'count'],
          [r.day, r.event, r.country, r.count],
        )
      }
    })
    if (!isNew) return done(false, { ok: true, isNew: false })

    // 6. In-memory 1 s buckets.
    for (const [sec, byEvent] of agg.seconds) {
      let cur = this.seconds.get(sec)
      if (!cur) this.seconds.set(sec, (cur = new Map()))
      for (const [ev, n] of byEvent) cur.set(ev, (cur.get(ev) ?? 0) + n)
    }
    const minSec = Date.now() / 1000 - SECONDS_WINDOW_MS / 1000
    for (const sec of this.seconds.keys()) if (sec < minSec) this.seconds.delete(sec)

    // 7. Prune, then hook.
    try {
      this.prune()
    } catch (error) {
      log({ msg: 'live_prune_failed', projectId, error: String(error) })
    }
    try {
      this.onIngested({
        receivedAt: summary.receivedAt,
        day: summary.day,
        seconds: agg.seconds,
        events: summary.events,
        lateDays: agg.lateDays,
        tenSeconds: agg.tenSeconds,
      })
    } catch (error) {
      log({ msg: 'live_on_ingested_failed', projectId, error: String(error) })
    }
    await this.ensureArchiveAlarm() // T16
    return done(true, { ok: true, isNew: true })
  }

  /** At most once per 60 s. Also called by T16's alarm. Synchronous; throws on SQL errors. */
  prune(nowMs: number = Date.now()): { rowsWritten: number } {
    if (nowMs - this.lastPrunedAt < PRUNE_EVERY_MS) return { rowsWritten: 0 }
    const sql = this.ctx.storage.sql
    let rowsWritten = 0
    this.ctx.storage.transactionSync(() => {
      const a = sql.exec(
        `DELETE FROM live_10s WHERE bucket < ?`,
        Math.floor((nowMs - LIVE_WINDOW_MS) / 1000),
      )
      a.toArray()
      const b = sql.exec(
        `DELETE FROM rollup_5m WHERE bucket < ?`,
        Math.floor((nowMs - ROLLUP_5M_RETENTION_MS) / 1000),
      )
      b.toArray()
      rowsWritten = a.rowsWritten + b.rowsWritten
    })
    this.lastPrunedAt = nowMs
    return { rowsWritten }
  }

  async readRollupDay(q: {
    fromDay: string
    toDay: string
    events?: string[]
    byCountry?: boolean
  }): Promise<{ day: string; event: string; country?: string; count: number }[]> {
    if (!q || !DAY_RE.test(q.fromDay) || !DAY_RE.test(q.toDay)) {
      throw new Error('invalid query: day must be YYYY-MM-DD')
    }
    if (q.fromDay > q.toDay) throw new Error('invalid query: fromDay > toDay')
    const events = uniqueEvents(q.events)
    const where = ['day >= ?', 'day <= ?']
    const params: (string | number)[] = [q.fromDay, q.toDay]
    if (events.length > 0) {
      where.push(`event IN (${events.map(() => '?').join(',')})`)
      params.push(...events)
    }
    const group = q.byCountry ? 'day, event, country' : 'day, event'
    const rows = this.ctx.storage.sql
      .exec(
        `SELECT ${group}, SUM(count) AS count FROM rollup_day WHERE ${where.join(' AND ')} ` +
          `GROUP BY ${group} ORDER BY ${group}`,
        ...params,
      )
      .toArray()
    return rows.map((r) => ({
      day: r.day as string,
      event: r.event as string,
      ...(q.byCountry ? { country: r.country as string } : {}),
      count: Number(r.count),
    }))
  }

  /** Not written since T04 (see ingest): returns only rows from objects written before that. */
  async readRollup5m(q: {
    fromSec: number
    toSec: number
    events?: string[]
  }): Promise<{ bucket: number; event: string; count: number }[]> {
    const ok = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0
    if (!q || !ok(q.fromSec) || !ok(q.toSec)) {
      throw new Error('invalid query: fromSec/toSec must be non-negative integers')
    }
    if (q.fromSec >= q.toSec) throw new Error('invalid query: fromSec >= toSec')
    const events = uniqueEvents(q.events)
    const where = ['bucket >= ?', 'bucket < ?']
    const params: (string | number)[] = [q.fromSec, q.toSec]
    if (events.length > 0) {
      where.push(`event IN (${events.map(() => '?').join(',')})`)
      params.push(...events)
    }
    const rows = this.ctx.storage.sql
      .exec(
        `SELECT bucket, event, count FROM rollup_5m WHERE ${where.join(' AND ')} ORDER BY bucket, event`,
        ...params,
      )
      .toArray()
    return rows.map((r) => ({
      bucket: Number(r.bucket),
      event: r.event as string,
      count: Number(r.count),
    }))
  }

  // ---- T16 archive alarm (begin): logic lives in ./archive/*; keep this block self-contained ----
  /** Test seam: replace to fake R2. Defaults to env.EVENTS_BUCKET. */
  archiveStore: ArchiveStore | null = null
  private alarmChecked = false

  /** First new batch of this instance: make sure the daily alarm exists (one getAlarm per wake-up). */
  private async ensureArchiveAlarm(): Promise<void> {
    if (this.alarmChecked) return
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(nextArchiveAlarm(Date.now()))
    }
    this.alarmChecked = true
  }

  private runArchive(): Promise<ArchiveRunResult> {
    return runArchiveAlarm({
      storage: this.ctx.storage,
      store: this.archiveStore ?? r2Store(this.env.EVENTS_BUCKET),
      prune: (nowMs) => this.prune(nowMs),
      env: this.env.ENVIRONMENT,
    })
  }

  async alarm(): Promise<void> {
    await this.runArchive()
  }

  /** Non-production: insert `events` synthetic rows for receive day `day` (spike / manual test). */
  async debugSeedDay(a: {
    day: string
    events: number
  }): Promise<{ batches: number; events: number }> {
    assertDebugAllowed(this.env)
    return seedDay(this.ctx.storage.sql, a.day, a.events)
  }

  /** Non-production: run one alarm body. */
  async debugRunAlarm(): Promise<{
    day: string | null
    path: string | null
    events: number
    done: boolean
  }> {
    assertDebugAllowed(this.env)
    const r = await this.runArchive()
    return { day: r.day, path: r.path, events: r.events, done: r.done }
  }
  // ---- T16 archive alarm (end) ----
}

function uniqueEvents(events: string[] | undefined): string[] {
  if (events === undefined) return []
  if (!Array.isArray(events) || events.some((e) => typeof e !== 'string')) {
    throw new Error('invalid query: events must be strings')
  }
  const u = [...new Set(events)]
  if (u.length > MAX_EVENT_FILTER) {
    throw new Error(`invalid query: more than ${MAX_EVENT_FILTER} event names`)
  }
  return u
}

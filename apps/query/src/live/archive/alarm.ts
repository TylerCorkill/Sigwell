// Daily archive alarm (T16): turns the previous receive days' `batches` into Parquet + _manifest.json
// in R2, then deletes the rows. One part (<= PART_MAX_EVENTS rows) of one day per run.
// No timers: the only scheduling is ctx.storage.setAlarm.
import { createLogger, type LogFields, type Logger } from '@analytics/obs'
import { upcast, type ArchiveManifest, type StoredEvent } from '@analytics/spec'
import { checkArchiveManifest } from '@analytics/spec/validators'
import { BACKOFF_BASE_MS, BACKOFF_MAX_MS, STUCK_AFTER_FAILURES, limits } from './constants'
import { PartBuilder, type EncodeIssues } from './encode'
import { nextArchiveAlarm, utcDay } from './schedule'
import type { ArchiveStore } from './store'

export interface ArchiveHost {
  /** ENVIRONMENT of the Worker, for log lines. */
  env?: string
  storage: DurableObjectStorage
  store: ArchiveStore
  /** LiveDO.prune (T14): throttled, returns rows written. */
  prune(nowMs: number): { rowsWritten: number }
}

export type ArchiveOutcome = 'idle' | 'part' | 'day_done' | 'cleanup' | 'failed'

export interface ArchiveRunResult {
  outcome: ArchiveOutcome
  day: string | null
  /** R2 key of the part written by this run (null when none). */
  path: string | null
  /** Parquet rows written by this run. */
  events: number
  /** True when no archive work is left after this run. */
  done: boolean
}

interface PartRow {
  day: string
  path: string
  bytes: number
  events: number
  sha256: string
  min_ts: number
  max_ts: number
  event_days: string
  row_versions: string
  enrich_versions: string
}

const PARQUET_TYPE = 'application/vnd.apache.parquet'

// T08 logger: allowlisted fields, service/env base fields; error() also reports to Sentry.
let logger: Logger = createLogger({ service: 'live-do', env: 'dev' })
function log(level: 'info' | 'error', obj: { msg: string } & Record<string, unknown>): void {
  const { msg, projectId, ...rest } = obj
  const fields = { ...rest, projectId } as LogFields // null values are dropped by the logger
  if (level === 'error')
    logger.error(msg, fields, typeof rest.error === 'string' ? new Error(rest.error) : undefined)
  else logger.info(msg, fields)
}

const sha256Hex = async (bytes: Uint8Array): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')

async function gunzipText(gz: ArrayBuffer): Promise<string> {
  return new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
}

export function backoffMs(attempt: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** (attempt - 1), BACKOFF_MAX_MS)
}

export async function runArchiveAlarm(host: ArchiveHost): Promise<ArchiveRunResult> {
  logger = createLogger({ service: 'live-do', env: host.env ?? 'dev' })
  const start = performance.now()
  const sql = host.storage.sql
  const metrics = { rows: 0, bytes: 0, sqlRowsWritten: 0 }
  const result: ArchiveRunResult = {
    outcome: 'idle',
    day: null,
    path: null,
    events: 0,
    done: false,
  }
  let projectId: string | null = null

  /** Run a statement, consume the cursor, and count Cloudflare's rowsWritten. */
  const execCounted = (query: string, ...binds: (string | number | ArrayBuffer | null)[]) => {
    const cursor = sql.exec(query, ...binds)
    const rows = cursor.toArray()
    metrics.sqlRowsWritten += cursor.rowsWritten
    return rows
  }
  const setMeta = (key: string, value: string) =>
    execCounted(
      `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      key,
      value,
    )
  const getMeta = (key: string): string | null => {
    const r = sql.exec(`SELECT value FROM meta WHERE key = ?`, key).toArray()
    return r.length > 0 ? String(r[0]!.value) : null
  }
  const resetAttempt = () => {
    const cur = getMeta('archive_attempt')
    if (cur !== null && cur !== '0') setMeta('archive_attempt', '0')
  }
  const workLeft = (today: string): boolean =>
    sql
      .exec(
        `SELECT day FROM batches WHERE day < ? UNION SELECT day FROM archive_parts LIMIT 1`,
        today,
      )
      .toArray().length > 0

  try {
    // 1. Prune (T14).
    const now = Date.now()
    metrics.sqlRowsWritten += host.prune(now).rowsWritten
    projectId = getMeta('project_id')

    // 2. Work list. Today's batches are never touched.
    const today = utcDay(now)
    const days = execCounted(
      `SELECT DISTINCT day FROM batches WHERE day < ? UNION SELECT DISTINCT day FROM archive_parts ORDER BY day`,
      today,
    )
    if (days.length === 0) {
      resetAttempt()
      await host.storage.setAlarm(nextArchiveAlarm(Date.now()))
      result.done = true
      return result
    }

    // 3. Oldest day first.
    const D = String(days[0]!.day)
    result.day = D
    const prefix = `archive/project_id=${projectId}/dt=${D}/`
    const manifestKey = prefix + '_manifest.json'
    result.outcome = 'part'

    const pendingParts = () =>
      execCounted(
        `SELECT * FROM archive_parts WHERE day = ? ORDER BY path`,
        D,
      ) as unknown as PartRow[]

    // 4. Encode and write one part, if D still has batches.
    const batchList = execCounted(
      `SELECT key, events FROM batches WHERE day = ? ORDER BY rowid`,
      D,
    ) as { key: string; events: number }[]
    if (batchList.length > 0) {
      const selected: { key: string; events: number }[] = []
      let total = 0
      for (const b of batchList) {
        if (selected.length > 0 && total + Number(b.events) > limits.partMaxEvents) break
        selected.push({ key: String(b.key), events: Number(b.events) })
        total += Number(b.events)
      }
      const takesAll = selected.length === batchList.length

      const manifestExists = (await host.store.head(manifestKey)) !== null
      const parts = pendingParts()
      let partPath: string
      if (!manifestExists && parts.length === 0 && takesAll) {
        partPath = prefix + 'events.parquet'
      } else {
        const existing = manifestExists ? await loadManifest(host.store, manifestKey) : null
        const n = (existing?.files.length ?? 0) + parts.length + 1
        partPath = `${prefix}events-${String(n).padStart(3, '0')}.parquet`
      }

      // Decode batch by batch straight into the builder, so only one batch of raw JSON is alive.
      const builder = new PartBuilder()
      for (const b of selected) {
        const found = sql.exec(`SELECT gz FROM batches WHERE key = ?`, b.key).toArray()
        if (found.length === 0) continue
        let parsed: unknown[]
        try {
          const text = await gunzipText(found[0]!.gz as ArrayBuffer)
          parsed = text
            .split('\n')
            .filter((line) => line !== '')
            .map((line) => JSON.parse(line) as unknown)
        } catch {
          log('error', { msg: 'archive_bad_batch', projectId, day: D, batchKey: b.key })
          continue
        }
        for (const raw of parsed) {
          let row: StoredEvent
          try {
            row = upcast(raw as StoredEvent)
          } catch {
            builder.skip('schemaVersion', b.key)
            continue
          }
          builder.add(row, b.key)
        }
      }

      // Encode.
      const t0 = performance.now()
      const encoded = builder.finish()
      const encodeMs = Math.round(performance.now() - t0)
      logIssues(encoded.issues, projectId, D)

      // Write.
      let part: PartRow | null = null
      if (encoded.stats.events > 0) {
        await host.store.put(partPath, encoded.bytes, {
          httpMetadata: { contentType: PARQUET_TYPE },
        })
        metrics.rows += encoded.stats.events
        metrics.bytes += encoded.bytes.byteLength
        result.path = partPath
        result.events = encoded.stats.events
        part = {
          day: D,
          path: partPath,
          bytes: encoded.bytes.byteLength,
          events: encoded.stats.events,
          sha256: await sha256Hex(encoded.bytes),
          min_ts: encoded.stats.minTs,
          max_ts: encoded.stats.maxTs,
          event_days: JSON.stringify(encoded.stats.eventDays),
          row_versions: JSON.stringify(encoded.stats.rowVersions),
          enrich_versions: JSON.stringify(encoded.stats.enrichVersions),
        }
      }

      // 5. Commit: part row + delete the batches, atomically.
      host.storage.transactionSync(() => {
        if (part) {
          execCounted(
            `INSERT OR REPLACE INTO archive_parts
               (day, path, bytes, events, sha256, min_ts, max_ts, event_days, row_versions, enrich_versions)
             VALUES (?,?,?,?,?,?,?,?,?,?)`,
            part.day,
            part.path,
            part.bytes,
            part.events,
            part.sha256,
            part.min_ts,
            part.max_ts,
            part.event_days,
            part.row_versions,
            part.enrich_versions,
          )
        }
        for (let i = 0; i < selected.length; i += 100) {
          const chunk = selected.slice(i, i + 100).map((b) => b.key)
          execCounted(
            `DELETE FROM batches WHERE key IN (${chunk.map(() => '?').join(',')})`,
            ...chunk,
          )
        }
      })
      if (part) {
        log('info', {
          msg: 'archive_part_done',
          projectId,
          day: D,
          path: part.path,
          events: part.events,
          bytes: part.bytes,
          encodeMs,
        })
      }

      // 6. More batches of D: come back soon.
      if (sql.exec(`SELECT 1 FROM batches WHERE day = ? LIMIT 1`, D).toArray().length > 0) {
        resetAttempt()
        await host.storage.setAlarm(Date.now() + limits.followUpMs)
        return result
      }
    }

    // 7. Manifest for D.
    const parts = pendingParts()
    if (parts.length > 0) {
      const existing = await loadManifest(host.store, manifestKey)
      const have = new Set(existing?.files.map((f) => f.path) ?? [])
      const fresh = parts.filter((p) => !have.has(p.path))
      let manifest: ArchiveManifest
      if (existing && fresh.length === 0) {
        manifest = existing
        result.outcome = 'cleanup'
      } else {
        manifest = buildManifest(projectId, D, existing, fresh)
        if (!checkArchiveManifest(manifest)) throw new Error('archive manifest failed validation')
        const json = JSON.stringify(manifest, null, 2)
        await host.store.put(manifestKey, json, {
          httpMetadata: { contentType: 'application/json' },
        })
        metrics.bytes += new TextEncoder().encode(json).byteLength
        result.outcome = 'day_done'
      }
      execCounted(`DELETE FROM archive_parts WHERE day = ?`, D)
      log('info', {
        msg: 'archive_day_done',
        projectId,
        day: D,
        files: manifest.files.length,
        events: manifest.files.reduce((a, f) => a + f.events, 0),
        bytes: manifest.files.reduce((a, f) => a + f.bytes, 0),
      })
    }

    // 8. Next alarm.
    resetAttempt()
    if (workLeft(today)) await host.storage.setAlarm(Date.now() + limits.followUpMs)
    else {
      await host.storage.setAlarm(nextArchiveAlarm(Date.now()))
      result.done = true
    }
    return result
  } catch (error) {
    result.outcome = 'failed'
    let attempt = 1
    try {
      attempt = Number(getMeta('archive_attempt') ?? '0') + 1
      setMeta('archive_attempt', String(attempt))
    } catch {
      // storage trouble: still reschedule below
    }
    log('error', {
      msg: 'archive_failed',
      projectId,
      day: result.day,
      attempt,
      error: String(error),
    })
    if (attempt >= STUCK_AFTER_FAILURES) {
      log('error', { msg: 'archive_stuck', projectId, day: result.day, attempt })
    }
    await host.storage.setAlarm(Date.now() + backoffMs(attempt))
    return result
  } finally {
    log('info', {
      msg: 'archive_run',
      projectId,
      day: result.day,
      outcome: result.outcome,
      archive_cpu_ms: Math.round(performance.now() - start),
      archive_rows: metrics.rows,
      archive_bytes: metrics.bytes,
      archive_sql_rows_written: metrics.sqlRowsWritten,
    })
  }
}

async function loadManifest(store: ArchiveStore, key: string): Promise<ArchiveManifest | null> {
  const obj = await store.get(key)
  if (obj === null) return null
  const parsed: unknown = JSON.parse(await obj.text())
  if (!checkArchiveManifest(parsed)) throw new Error(`existing manifest ${key} is invalid`)
  return parsed as ArchiveManifest
}

function buildManifest(
  projectId: string | null,
  day: string,
  existing: ArchiveManifest | null,
  parts: PartRow[],
): ArchiveManifest {
  const days: Record<string, number> = { ...(existing?.eventTimeDays ?? {}) }
  const rowV = new Set<number>(existing?.rowSchemaVersions ?? [])
  const enrV = new Set<number>(existing?.enrichmentVersions ?? [])
  let min = existing ? Date.parse(existing.minTimestamp) : Infinity
  let max = existing ? Date.parse(existing.maxTimestamp) : -Infinity
  for (const p of parts) {
    for (const [d, n] of Object.entries(JSON.parse(p.event_days) as Record<string, number>)) {
      days[d] = (days[d] ?? 0) + n
    }
    for (const v of JSON.parse(p.row_versions) as number[]) rowV.add(v)
    for (const v of JSON.parse(p.enrich_versions) as number[]) enrV.add(v)
    min = Math.min(min, Number(p.min_ts))
    max = Math.max(max, Number(p.max_ts))
  }
  const sortedDays: Record<string, number> = {}
  for (const k of Object.keys(days).sort()) sortedDays[k] = days[k]!
  return {
    schemaVersion: 1,
    projectId: projectId ?? '',
    dt: day,
    files: [
      ...(existing?.files ?? []),
      ...parts.map((p) => ({
        path: p.path,
        bytes: Number(p.bytes),
        events: Number(p.events),
        sha256: p.sha256,
      })),
    ],
    minTimestamp: new Date(min).toISOString(),
    maxTimestamp: new Date(max).toISOString(),
    eventTimeDays: sortedDays,
    rowSchemaVersions: [...rowV].sort((a, b) => a - b),
    enrichmentVersions: [...enrV].sort((a, b) => a - b),
    writtenAt: new Date().toISOString(),
  }
}

function logIssues(issues: EncodeIssues, projectId: string | null, day: string): void {
  for (const [field, i] of issues.badRows) {
    log('error', {
      msg: 'archive_bad_row',
      projectId,
      day,
      batchKey: i.batchKey,
      field,
      count: i.count,
    })
  }
  for (const [field, i] of issues.coerced) {
    log('error', {
      msg: 'archive_coerced_field',
      projectId,
      day,
      batchKey: i.batchKey,
      field,
      count: i.count,
    })
  }
  for (const [field, i] of issues.unmapped) {
    log('error', { msg: 'archive_unmapped_field', projectId, field, count: i.count })
  }
}

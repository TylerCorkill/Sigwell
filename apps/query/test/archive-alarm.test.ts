import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkArchiveManifest } from '@analytics/spec/validators'
import type { ArchiveManifest, LiveIngestSummary } from '@analytics/spec'
import type { LiveDO } from '../src/live/live-do'
import { PART_MAX_EVENTS, limits } from '../src/live/archive/constants'
import { nextArchiveAlarm } from '../src/live/archive/schedule'
import { assertDebugAllowed } from '../src/live/archive/debug'
import { r2Store, type ArchiveStore } from '../src/live/archive/store'
import ex01 from '../../../packages/spec/examples/stored/01-page.json'
import ex02 from '../../../packages/spec/examples/stored/02-track.json'
import ex03 from '../../../packages/spec/examples/stored/03-identify.json'
import ex04 from '../../../packages/spec/examples/stored/04-group.json'
import ex05 from '../../../packages/spec/examples/stored/05-server-track.json'
import ex06 from '../../../packages/spec/examples/stored/06-late-mobile-screen.json'

const EXAMPLES = [ex01, ex02, ex03, ex04, ex05, ex06]
const DAY = '2026-12-08'
const RUN_AT = '2026-12-09T00:05:00.000Z'
const RUN_AT_MS = Date.parse(RUN_AT)
const NEXT_ALARM = '2026-12-10T00:05:00.000Z'
let n = 0

type Row = Record<string, unknown>

function newProject(): string {
  return `prj_t16test${String(++n).padStart(6, '0')}`
}

function row(base: object, projectId: string, over: Row = {}): Row {
  const r = structuredClone(base) as Row
  delete r.$comment
  r.projectId = projectId
  r.messageId = `msg-${++n}-${Math.random().toString(36).slice(2)}`
  return { ...r, ...over }
}

async function gzip(text: string): Promise<Uint8Array> {
  const buf = await new Response(
    new Blob([text]).stream().pipeThrough(new CompressionStream('gzip')),
  ).arrayBuffer()
  return new Uint8Array(buf)
}

function newStub(): DurableObjectStub<LiveDO> {
  return env.LIVE_DO.get(env.LIVE_DO.idFromName(`t16-${++n}-${Math.random()}`))
}

function sqlRows(stub: DurableObjectStub<LiveDO>, q: string, ...p: unknown[]) {
  return runInDurableObject(stub, (_i, state) =>
    state.storage.sql.exec(q, ...(p as (string | number)[])).toArray(),
  )
}

/** Insert a batch row directly (no ingest, so no real alarm is ever scheduled). */
async function addBatch(
  stub: DurableObjectStub<LiveDO>,
  projectId: string,
  day: string,
  rows: Row[],
  opts: { raw?: Uint8Array; events?: number } = {},
): Promise<string> {
  const key = 'sha256:' + (++n).toString(16).padStart(64, '0')
  const gz = opts.raw ?? (await gzip(rows.map((r) => JSON.stringify(r)).join('\n') + '\n'))
  await runInDurableObject(stub, (_i, state) => {
    const sql = state.storage.sql
    sql.exec(`INSERT OR IGNORE INTO meta (key, value) VALUES ('project_id', ?)`, projectId)
    sql.exec(
      `INSERT INTO batches (key, day, received_at, events, gz) VALUES (?,?,?,?,?)`,
      key,
      day,
      Date.parse(`${day}T12:00:00.000Z`),
      opts.events ?? rows.length,
      gz,
    )
  })
  return key
}

interface FakeStore extends ArchiveStore {
  puts: string[]
  failPut: (key: string) => boolean
}

/** Real R2 underneath, with failure injection and a put log. */
function makeStore(): FakeStore {
  const real = r2Store(env.EVENTS_BUCKET)
  const store: FakeStore = {
    puts: [],
    failPut: () => false,
    async put(key, value, options) {
      if (store.failPut(key)) throw new Error(`injected put failure: ${key}`)
      const r = await real.put(key, value, options)
      store.puts.push(key)
      return r
    },
    head: (key) => real.head(key),
    get: (key) => real.get(key),
  }
  return store
}

/** Route alarms to a recorder: tests must not depend on the real clock vs the runtime's alarm timer. */
async function prepare(stub: DurableObjectStub<LiveDO>, store?: ArchiveStore): Promise<void> {
  await runInDurableObject(stub, (instance, state) => {
    let at: number | null = null
    vi.spyOn(state.storage, 'setAlarm').mockImplementation((t) => {
      at = typeof t === 'number' ? t : t.getTime()
      return Promise.resolve()
    })
    vi.spyOn(state.storage, 'getAlarm').mockImplementation(() => Promise.resolve(at))
    if (store) (instance as LiveDO).archiveStore = store
  })
}

const alarmAt = (stub: DurableObjectStub<LiveDO>) =>
  runInDurableObject(stub, (_i, state) => state.storage.getAlarm())

async function runAlarm(stub: DurableObjectStub<LiveDO>, iso: string = RUN_AT): Promise<void> {
  vi.setSystemTime(Date.parse(iso))
  await runInDurableObject(stub, async (instance) => {
    await (instance as LiveDO).alarm()
  })
}

type MockLike = { mock: { calls: unknown[][] } }
let logSpy: MockLike
let errSpy: MockLike

function lines(spy: { mock: { calls: unknown[][] } }): Row[] {
  return spy.mock.calls
    .map((c) => c[0])
    .filter((s): s is string => typeof s === 'string' && s.startsWith('{'))
    .map((s) => JSON.parse(s) as Row)
}
const logged = (msg: string) => [...lines(logSpy), ...lines(errSpy)].filter((l) => l.msg === msg)
const runs = () => logged('archive_run')

async function r2Json(key: string): Promise<ArchiveManifest> {
  const o = await env.EVENTS_BUCKET.get(key)
  return JSON.parse(await o!.text()) as ArchiveManifest
}
async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(RUN_AT_MS)
  logSpy = vi.spyOn(console, 'log')
  errSpy = vi.spyOn(console, 'error')
})
afterEach(() => {
  limits.partMaxEvents = PART_MAX_EVENTS
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('nextArchiveAlarm', () => {
  it('returns the next 00:05 UTC strictly after now', () => {
    const iso = (ms: number) => new Date(ms).toISOString()
    expect(iso(nextArchiveAlarm(Date.parse('2026-12-08T15:00:00Z')))).toBe(
      '2026-12-09T00:05:00.000Z',
    )
    expect(iso(nextArchiveAlarm(Date.parse('2026-12-09T00:05:00.000Z')))).toBe(NEXT_ALARM)
    expect(iso(nextArchiveAlarm(Date.parse('2026-12-09T00:04:59.999Z')))).toBe(
      '2026-12-09T00:05:00.000Z',
    )
  })
})

describe('first alarm', () => {
  it('is set once per instance by the first new ingest', async () => {
    // Far-future clock: the runtime's real alarm timer must never fire during the test.
    vi.setSystemTime(Date.parse('2098-12-08T15:00:00Z'))
    const stub = newStub()
    const gz = await gzip('x')
    const summary = (i: number): LiveIngestSummary => ({
      projectId: newProject(),
      receivedAt: Date.now(),
      day: '2098-12-08',
      events: [
        { messageId: `m${i}`, event: '$page', ts: Date.now(), country: 'US', weight: 1, who: 'a' },
      ],
    })
    const projectId = newProject()
    const s1 = { ...summary(1), projectId }
    const s2 = { ...summary(2), projectId }
    const k = (i: number) => 'sha256:' + i.toString(16).padStart(64, '0')
    await runInDurableObject(stub, (_i, state) => {
      vi.spyOn(state.storage, 'getAlarm')
    })
    await stub.ingest(k(1), gz, s1)
    expect(new Date((await alarmAt(stub))!).toISOString()).toBe('2098-12-09T00:05:00.000Z')
    await stub.ingest(k(2), gz, s2)
    const calls = await runInDurableObject(stub, (_i, state) => {
      return (state.storage.getAlarm as unknown as { mock: { calls: unknown[] } }).mock.calls.length
    })
    expect(calls).toBe(2) // one in ingest #1, one from this test's own alarmAt(); none from ingest #2
    await runInDurableObject(stub, (_i, state) => state.storage.deleteAlarm())
  })
})

describe('schema 1 -> 2', () => {
  it('adds archive_parts to a version-1 object and bumps schema_version', async () => {
    const stub = newStub()
    await stub.ping()
    await runInDurableObject(stub, async (_i, state) => {
      const sql = state.storage.sql
      sql.exec(`DROP TABLE archive_parts`)
      sql.exec(`UPDATE meta SET value='1' WHERE key='schema_version'`)
      const { migrate } = await import('../src/live/schema')
      migrate(sql)
      expect(sql.exec(`SELECT count(*) AS c FROM archive_parts`).toArray()).toEqual([{ c: 0 }])
      expect(sql.exec(`SELECT value FROM meta WHERE key='schema_version'`).toArray()).toEqual([
        { value: '2' },
      ])
    })
  })
})

describe('archive alarm', () => {
  it('archives yesterday as events.parquet + manifest, leaves today alone', async () => {
    const project = newProject()
    const stub = newStub()
    await prepare(stub)
    const day1 = EXAMPLES.slice(0, 2).map((e) => row(e, project))
    const day2 = EXAMPLES.slice(2, 4).map((e) => row(e, project))
    const day3 = EXAMPLES.slice(4, 6).map((e) => row(e, project))
    await addBatch(stub, project, DAY, day1)
    await addBatch(stub, project, DAY, day2)
    await addBatch(stub, project, DAY, day3)
    const todayKey = await addBatch(stub, project, '2026-12-09', [row(ex01, project)])

    await runAlarm(stub)

    const prefix = `archive/project_id=${project}/dt=${DAY}/`
    const parquet = await env.EVENTS_BUCKET.get(prefix + 'events.parquet')
    expect(parquet).not.toBeNull()
    const bytes = await parquet!.arrayBuffer()
    expect(parquet!.httpMetadata?.contentType).toBe('application/vnd.apache.parquet')
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('PAR1')

    const manifestObj = await env.EVENTS_BUCKET.get(prefix + '_manifest.json')
    const manifestText = await manifestObj!.text()
    const manifest = JSON.parse(manifestText) as ArchiveManifest
    expect(checkArchiveManifest(manifest)).toBe(true)
    expect(manifest.files).toEqual([
      {
        path: prefix + 'events.parquet',
        bytes: bytes.byteLength,
        events: 6,
        sha256: await sha256Hex(bytes),
      },
    ])
    expect(manifest.dt).toBe(DAY)
    expect(manifest.projectId).toBe(project)
    expect(manifest.eventTimeDays['2026-12-05']).toBe(1)
    expect(Object.values(manifest.eventTimeDays).reduce((a, b) => a + b, 0)).toBe(6)
    expect(manifest.rowSchemaVersions).toEqual([1])
    expect(manifest.enrichmentVersions).toEqual([1])
    expect(manifest.minTimestamp).toBe('2026-12-05T21:10:00.388Z')

    expect(await sqlRows(stub, `SELECT key, day FROM batches`)).toEqual([
      { key: todayKey, day: '2026-12-09' },
    ])
    expect(await sqlRows(stub, `SELECT count(*) AS c FROM archive_parts`)).toEqual([{ c: 0 }])
    expect(new Date((await alarmAt(stub))!).toISOString()).toBe(NEXT_ALARM)

    const run = runs()
    expect(run).toHaveLength(1)
    expect(run[0]).toMatchObject({
      msg: 'archive_run',
      projectId: project,
      day: DAY,
      outcome: 'day_done',
      archive_rows: 6,
      archive_bytes: bytes.byteLength + new TextEncoder().encode(manifestText).byteLength,
    })
    expect(Number.isInteger(run[0]!.archive_cpu_ms)).toBe(true)
    expect(run[0]!.archive_sql_rows_written as number).toBeGreaterThan(0)
    expect(logged('archive_part_done')[0]).toMatchObject({ day: DAY, events: 6 })
    expect(logged('archive_day_done')[0]).toMatchObject({ day: DAY, files: 1, events: 6 })
  })

  it('logs an idle run with zero rows and bytes', async () => {
    const stub = newStub()
    await prepare(stub)
    await runAlarm(stub)
    expect(runs()).toHaveLength(1)
    expect(runs()[0]).toMatchObject({
      outcome: 'idle',
      archive_rows: 0,
      archive_bytes: 0,
      archive_sql_rows_written: 0,
    })
    expect(runs()[0]).not.toHaveProperty('day') // no day to archive; the logger drops null fields
    expect(new Date((await alarmAt(stub))!).toISOString()).toBe(NEXT_ALARM)
  })

  it('splits a day over PART_MAX_EVENTS into events-001/002 across two runs', async () => {
    limits.partMaxEvents = 10
    const project = newProject()
    const stub = newStub()
    await prepare(stub)
    const mk = (count: number) =>
      Array.from({ length: count }, (_, i) => row(EXAMPLES[i % EXAMPLES.length]!, project))
    await addBatch(stub, project, DAY, mk(6))
    await addBatch(stub, project, DAY, mk(5)) // 11 events = PART_MAX_EVENTS + 1

    await runAlarm(stub)
    expect(await alarmAt(stub)).toBe(RUN_AT_MS + 5_000)
    expect(runs()[0]).toMatchObject({ outcome: 'part', archive_rows: 6 })
    expect(await sqlRows(stub, `SELECT path FROM archive_parts`)).toEqual([
      { path: `archive/project_id=${project}/dt=${DAY}/events-001.parquet` },
    ])
    expect(
      await env.EVENTS_BUCKET.head(`archive/project_id=${project}/dt=${DAY}/_manifest.json`),
    ).toBeNull()

    await runAlarm(stub, '2026-12-09T00:05:05.000Z')
    expect(runs()[1]).toMatchObject({ outcome: 'day_done', archive_rows: 5 })
    const prefix = `archive/project_id=${project}/dt=${DAY}/`
    expect(await env.EVENTS_BUCKET.head(prefix + 'events.parquet')).toBeNull()
    const manifest = await r2Json(prefix + '_manifest.json')
    expect(manifest.files.map((f) => [f.path, f.events])).toEqual([
      [prefix + 'events-001.parquet', 6],
      [prefix + 'events-002.parquet', 5],
    ])
    expect(new Date((await alarmAt(stub))!).toISOString()).toBe(NEXT_ALARM)
    expect(logged('archive_day_done')[0]).toMatchObject({ files: 2, events: 11 })
  })

  it('writes a late batch for a closed day as events-002 and rewrites only the manifest', async () => {
    const project = newProject()
    const stub = newStub()
    await prepare(stub)
    await addBatch(stub, project, DAY, [row(ex01, project), row(ex02, project)])
    await runAlarm(stub)
    const prefix = `archive/project_id=${project}/dt=${DAY}/`
    const before = await env.EVENTS_BUCKET.head(prefix + 'events.parquet')

    await addBatch(stub, project, DAY, [row(ex06, project)]) // late: event time Dec 5
    await runAlarm(stub, '2026-12-09T00:06:00.000Z')

    const after = await env.EVENTS_BUCKET.head(prefix + 'events.parquet')
    expect(after!.etag).toBe(before!.etag)
    const manifest = await r2Json(prefix + '_manifest.json')
    expect(manifest.files.map((f) => [f.path, f.events])).toEqual([
      [prefix + 'events.parquet', 2],
      [prefix + 'events-002.parquet', 1],
    ])
    expect(manifest.eventTimeDays['2026-12-05']).toBe(1)
    expect(Object.values(manifest.eventTimeDays).reduce((a, b) => a + b, 0)).toBe(3)
    expect(manifest.minTimestamp).toBe('2026-12-05T21:10:00.388Z')
    expect(checkArchiveManifest(manifest)).toBe(true)
    expect(await sqlRows(stub, `SELECT count(*) AS c FROM batches`)).toEqual([{ c: 0 }])
  })

  it('names a late part n = files + pending parts + 1 while earlier parts await their manifest', async () => {
    limits.partMaxEvents = 1
    const project = newProject()
    const stub = newStub()
    await prepare(stub)
    await addBatch(stub, project, DAY, [row(ex01, project)])
    await addBatch(stub, project, DAY, [row(ex02, project)])
    await runAlarm(stub) // events-001, batch 2 remains
    await addBatch(stub, project, DAY, [row(ex03, project)])
    await runAlarm(stub, '2026-12-09T00:05:05.000Z') // events-002
    await runAlarm(stub, '2026-12-09T00:05:10.000Z') // events-003 + manifest
    const prefix = `archive/project_id=${project}/dt=${DAY}/`
    const manifest = await r2Json(prefix + '_manifest.json')
    expect(manifest.files.map((f) => f.path)).toEqual(
      [1, 2, 3].map((i) => `${prefix}events-00${i}.parquet`),
    )
  })

  it('skips a row with an unparseable timestamp and nulls a bad nullable field', async () => {
    const project = newProject()
    const stub = newStub()
    await prepare(stub)
    const good = row(ex01, project)
    const badTs = row(ex02, project, { timestamp: 'not-a-date' })
    const geo = structuredClone(row(ex03, project)) as Row
    ;((geo.ingest as Row).geo as Row).asn = 'x'
    const batchKey = await addBatch(stub, project, DAY, [good, badTs, geo])

    await runAlarm(stub)

    const badRow = logged('archive_bad_row')
    expect(badRow).toHaveLength(1)
    expect(badRow[0]).toMatchObject({
      projectId: project,
      day: DAY,
      field: 'timestamp',
      count: 1,
      batchKey,
    })
    const coerced = logged('archive_coerced_field')
    expect(coerced).toHaveLength(1)
    expect(coerced[0]).toMatchObject({ field: 'ingest.geo.asn', count: 1 })
    expect(runs()[0]).toMatchObject({ outcome: 'day_done', archive_rows: 2 })
    const manifest = await r2Json(`archive/project_id=${project}/dt=${DAY}/_manifest.json`)
    expect(manifest.files[0]!.events).toBe(2)
  })

  it('writes duplicate messageIds across batches of a part once', async () => {
    const project = newProject()
    const stub = newStub()
    await prepare(stub)
    const a = row(ex01, project)
    await addBatch(stub, project, DAY, [a, row(ex02, project)])
    await addBatch(stub, project, DAY, [a, row(ex03, project)])
    await runAlarm(stub)
    const manifest = await r2Json(`archive/project_id=${project}/dt=${DAY}/_manifest.json`)
    expect(manifest.files[0]!.events).toBe(3)
  })

  it('logs a corrupt-gzip batch, deletes it, and still archives the day', async () => {
    const project = newProject()
    const stub = newStub()
    await prepare(stub)
    const badKey = await addBatch(stub, project, DAY, [], {
      raw: new TextEncoder().encode('definitely not gzip'),
      events: 1,
    })
    await addBatch(stub, project, DAY, [row(ex01, project)])
    await runAlarm(stub)
    const bad = logged('archive_bad_batch')
    expect(bad).toHaveLength(1)
    expect(bad[0]).toMatchObject({
      level: 'error',
      service: 'live-do',
      msg: 'archive_bad_batch',
      projectId: project,
      day: DAY,
      batchKey: badKey,
    })
    expect(await sqlRows(stub, `SELECT count(*) AS c FROM batches`)).toEqual([{ c: 0 }])
    expect(runs()[0]).toMatchObject({ outcome: 'day_done', archive_rows: 1 })
  })

  it('a day whose batches are all unreadable writes no file and no manifest', async () => {
    const project = newProject()
    const stub = newStub()
    await prepare(stub)
    await addBatch(stub, project, DAY, [], { raw: new TextEncoder().encode('nope'), events: 1 })
    await runAlarm(stub)
    expect(runs()[0]).toMatchObject({ outcome: 'part', archive_rows: 0, archive_bytes: 0 })
    expect(
      await env.EVENTS_BUCKET.head(`archive/project_id=${project}/dt=${DAY}/_manifest.json`),
    ).toBeNull()
    expect(await sqlRows(stub, `SELECT count(*) AS c FROM batches`)).toEqual([{ c: 0 }])
    expect(new Date((await alarmAt(stub))!).toISOString()).toBe(NEXT_ALARM)
  })
})

describe('crash safety and backoff', () => {
  it('retries a failed manifest put without re-encoding or double counting', async () => {
    const project = newProject()
    const stub = newStub()
    const store = makeStore()
    await prepare(stub, store)
    await addBatch(stub, project, DAY, [row(ex01, project), row(ex02, project)])
    let failed = false
    store.failPut = (key) => {
      if (key.endsWith('_manifest.json') && !failed) return (failed = true)
      return false
    }

    await runAlarm(stub)
    const failure = logged('archive_failed')
    expect(failure).toHaveLength(1)
    expect(failure[0]).toMatchObject({ projectId: project, day: DAY, attempt: 1 })
    expect(errSpy.mock.calls.some((c) => String(c[0]).includes('archive_failed'))).toBe(true)
    expect(await alarmAt(stub)).toBe(RUN_AT_MS + 60_000)
    expect(await sqlRows(stub, `SELECT count(*) AS c FROM archive_parts`)).toEqual([{ c: 1 }])
    const failedRun = runs()[0]!
    expect(failedRun).toMatchObject({ outcome: 'failed', day: DAY, archive_rows: 2 })
    expect(infoLevel('archive_run')).toBe(true)
    const part = (await sqlRows(stub, `SELECT bytes FROM archive_parts`))[0]!
    expect(failedRun.archive_bytes).toBe(part.bytes)

    await runAlarm(stub, '2026-12-09T00:06:00.000Z')
    const retry = runs()[1]!
    expect(retry).toMatchObject({ outcome: 'day_done', archive_rows: 0 })
    const manifestKey = `archive/project_id=${project}/dt=${DAY}/_manifest.json`
    const manifestObj = await env.EVENTS_BUCKET.get(manifestKey)
    expect(retry.archive_bytes).toBe(new TextEncoder().encode(await manifestObj!.text()).byteLength)
    expect(store.puts.filter((k) => k.endsWith('.parquet'))).toHaveLength(1) // not re-encoded
    const manifest = await r2Json(manifestKey)
    expect(manifest.files).toHaveLength(1)
    expect(manifest.files[0]!.events).toBe(2)
    expect(await sqlRows(stub, `SELECT value FROM meta WHERE key='archive_attempt'`)).toEqual([
      { value: '0' },
    ])
  })

  it('only cleans up when the archive_parts delete failed after the manifest was written', async () => {
    const project = newProject()
    const stub = newStub()
    const store = makeStore()
    await prepare(stub, store)
    await addBatch(stub, project, DAY, [row(ex01, project)])
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec(
        `CREATE TRIGGER block_parts_delete BEFORE DELETE ON archive_parts BEGIN SELECT RAISE(ABORT, 'boom'); END`,
      )
    })
    await runAlarm(stub)
    expect(runs()[0]).toMatchObject({ outcome: 'failed' })
    const manifestKey = `archive/project_id=${project}/dt=${DAY}/_manifest.json`
    const written = await env.EVENTS_BUCKET.head(manifestKey)
    expect(written).not.toBeNull()
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec(`DROP TRIGGER block_parts_delete`)
    })
    const putsBefore = store.puts.length

    await runAlarm(stub, '2026-12-09T00:06:00.000Z')
    expect(runs()[1]).toMatchObject({ outcome: 'cleanup', archive_rows: 0, archive_bytes: 0 })
    expect(store.puts).toHaveLength(putsBefore) // nothing re-put
    expect((await env.EVENTS_BUCKET.head(manifestKey))!.etag).toBe(written!.etag)
    expect(await sqlRows(stub, `SELECT count(*) AS c FROM archive_parts`)).toEqual([{ c: 0 }])
    expect((await r2Json(manifestKey)).files).toHaveLength(1)
  })

  it('backs off 1, 2, 4 ... min up to 60 min, warns when stuck, and resets on success', async () => {
    const project = newProject()
    const stub = newStub()
    const store = makeStore()
    await prepare(stub, store)
    await addBatch(stub, project, DAY, [row(ex01, project)])
    store.failPut = () => true
    const expected = [1, 2, 4, 8, 16, 32, 60, 60]
    let t = RUN_AT_MS
    for (const [i, minutes] of expected.entries()) {
      await runAlarm(stub, new Date(t).toISOString())
      expect(await alarmAt(stub)).toBe(t + minutes * 60_000)
      expect(logged('archive_failed')[i]).toMatchObject({ attempt: i + 1 })
      t += minutes * 60_000
    }
    expect(logged('archive_stuck').length).toBe(3) // attempts 6, 7, 8
    store.failPut = () => false
    await runAlarm(stub, new Date(t).toISOString())
    expect(runs().at(-1)).toMatchObject({ outcome: 'day_done' })
    expect(await sqlRows(stub, `SELECT value FROM meta WHERE key='archive_attempt'`)).toEqual([
      { value: '0' },
    ])
  })
})

describe('debug RPCs', () => {
  it('seed a day and run the alarm until done', async () => {
    const stub = newStub()
    await prepare(stub)
    vi.setSystemTime(RUN_AT_MS)
    const r = await runInDurableObject(stub, async (instance) => {
      const i = instance as LiveDO
      limits.partMaxEvents = 40
      const seeded = await i.debugSeedDay({ day: DAY, events: 100 })
      const results = []
      for (let k = 0; k < 10; k++) {
        const res = await i.debugRunAlarm()
        results.push(res)
        if (res.done) break
      }
      return { seeded, results }
    })
    expect(r.seeded).toEqual({ batches: 5, events: 100 })
    expect(r.results.map((x) => x.events)).toEqual([40, 40, 20])
    expect(r.results.at(-1)!.done).toBe(true)
  })

  it('refuses to run in production', () => {
    expect(() => assertDebugAllowed({ ENVIRONMENT: 'production' })).toThrow('debug only')
    expect(() => assertDebugAllowed({ ENVIRONMENT: 'preview' })).not.toThrow()
  })
})

function infoLevel(msg: string): boolean {
  return lines(logSpy).some((l) => l.msg === msg)
}

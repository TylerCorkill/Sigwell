import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveDOApi, LiveIngestEvent, LiveIngestSummary } from '@analytics/spec'
import { LiveDO } from '../src/live/live-do'
import late from '../../../packages/spec/examples/stored/06-late-mobile-screen.json'

const RECEIVED = 1796742190000 // 2026-12-08T15:03:10.000Z
const PROJECT = 'prj_01JEXW3K8P5Q2R7T9V4M6N8B1C'
let n = 0

function keyOf(i: number): string {
  return 'sha256:' + i.toString(16).padStart(64, '0')
}

function newStub(): DurableObjectStub<LiveDO> {
  return env.LIVE_DO.get(env.LIVE_DO.idFromName(`t14-${++n}-${Math.random()}`))
}

function ev(over: Partial<LiveIngestEvent> = {}): LiveIngestEvent {
  return {
    messageId: `m${++n}`,
    event: '$page',
    ts: RECEIVED - 5000,
    country: 'US',
    weight: 1,
    who: 'anon:abcd1234',
    ...over,
  }
}

function summary(
  events: LiveIngestEvent[],
  over: Partial<LiveIngestSummary> = {},
): LiveIngestSummary {
  return { projectId: PROJECT, receivedAt: RECEIVED, day: '2026-12-08', events, ...over }
}

async function gzip(text: string): Promise<Uint8Array> {
  const buf = await new Response(
    new Blob([text]).stream().pipeThrough(new CompressionStream('gzip')),
  ).arrayBuffer()
  return new Uint8Array(buf)
}

const TABLES = ['meta', 'batches', 'live_10s', 'rollup_5m', 'rollup_day']

function dump(stub: DurableObjectStub<LiveDO>) {
  return runInDurableObject(stub, (instance, state) => {
    const out: Record<string, unknown[]> = {}
    for (const t of TABLES) out[t] = state.storage.sql.exec(`SELECT * FROM ${t}`).toArray()
    out.seconds = [...(instance as LiveDO).seconds].map(([k, v]) => [k, [...v]])
    return JSON.parse(JSON.stringify(out)) as Record<string, unknown[]>
  })
}

function rows(stub: DurableObjectStub<LiveDO>, q: string, ...p: unknown[]) {
  return runInDurableObject(stub, (_i, state) => state.storage.sql.exec(q, ...p).toArray())
}

/**
 * Error message thrown by a LiveDO method, called in-process. Going through the RPC stub works
 * too, but pool-workers reports every DO-side throw as an unhandled rejection.
 */
function thrown(stub: DurableObjectStub<LiveDO>, fn: (i: LiveDO) => Promise<unknown>) {
  return runInDurableObject(stub, async (i) => {
    try {
      await fn(i as LiveDO)
      return null
    } catch (e) {
      return (e as Error).message
    }
  })
}

function logs(spy: { mock: { calls: unknown[][] } }): Record<string, unknown>[] {
  return spy.mock.calls
    .map((c) => c[0])
    .filter((s): s is string => typeof s === 'string' && s.startsWith('{'))
    .map((s) => JSON.parse(s) as Record<string, unknown>)
}

type Hooked = { onIngested(d: unknown): void }

let logSpy: ReturnType<typeof vi.spyOn>
let errSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(RECEIVED)
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  // T16: these tests run on a faked 2026-12-08 clock, so the first-ingest archive alarm would land in
  // the runtime's past and fire mid-test. archive-alarm.test.ts covers the alarm; keep it out of here.
  vi.spyOn(
    LiveDO.prototype as unknown as { ensureArchiveAlarm(): Promise<void> },
    'ensureArchiveAlarm',
  ).mockResolvedValue()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('types', () => {
  it('stub is assignable to LiveDOApi', () => {
    const stub: Pick<LiveDOApi, 'ingest' | 'readRollupDay' | 'readRollup5m'> = newStub()
    expect(typeof stub.ingest).toBe('function')
  })
})

describe('schema', () => {
  it('creates the tables, the index and schema_version; re-construction changes nothing', async () => {
    const stub = newStub()
    expect(await stub.ping()).toBe('pong')
    const q = `SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`
    const names = (await rows(stub, q)).map((r) => r.name)
    expect(names).toEqual([
      'archive_parts',
      'batches',
      'batches_day',
      'live_10s',
      'meta',
      'rollup_5m',
      'rollup_day',
    ])
    expect(await rows(stub, `SELECT value FROM meta WHERE key='schema_version'`)).toEqual([
      { value: '2' },
    ])
    const before = await dump(stub)
    await runInDurableObject(stub, async (_i, state) => {
      const { migrate } = await import('../src/live/schema')
      migrate(state.storage.sql)
    })
    expect(await dump(stub)).toEqual(before)
  })

  it('migrate throws for an unknown schema_version', async () => {
    const stub = newStub()
    await stub.ping()
    await runInDurableObject(stub, async (_i, state) => {
      const { migrate } = await import('../src/live/schema')
      state.storage.sql.exec(`UPDATE meta SET value='3' WHERE key='schema_version'`)
      expect(() => migrate(state.storage.sql)).toThrow('unsupported LiveDO schema_version 3')
    })
  })
})

describe('ingest', () => {
  it('stores a new batch byte-identically and returns isNew: true', async () => {
    const stub = newStub()
    const gz = await gzip('{"a":1}\n')
    const r = await stub.ingest(keyOf(1), gz, summary([ev(), ev()]))
    expect(r).toEqual({ ok: true, isNew: true })
    const [b] = await rows(stub, `SELECT * FROM batches`)
    expect(b).toMatchObject({ key: keyOf(1), day: '2026-12-08', received_at: RECEIVED, events: 2 })
    expect(new Uint8Array(b!.gz as ArrayBuffer)).toEqual(gz)
    expect(await rows(stub, `SELECT value FROM meta WHERE key='project_id'`)).toEqual([
      { value: PROJECT },
    ])
  })

  it('duplicate key changes nothing, even with a different summary', async () => {
    const stub = newStub()
    const gz = await gzip('x')
    await stub.ingest(keyOf(1), gz, summary([ev(), ev({ event: 'b' })]))
    const before = await dump(stub)
    const r = await stub.ingest(keyOf(1), await gzip('different'), summary([ev({ event: 'zzz' })]))
    expect(r).toEqual({ ok: true, isNew: false })
    expect(await dump(stub)).toEqual(before)
  })

  it('concurrent calls with the same key yield exactly one isNew', async () => {
    const stub = newStub()
    const gz = await gzip('x')
    const s = summary([ev()])
    const res = await Promise.all([stub.ingest(keyOf(1), gz, s), stub.ingest(keyOf(1), gz, s)])
    expect(res.filter((r) => r.ok && r.isNew)).toHaveLength(1)
    expect(await rows(stub, `SELECT count FROM rollup_day`)).toEqual([{ count: 1 }])
  })

  it('window math: 5 s, 20 min and 31 d old events', async () => {
    const stub = newStub()
    await stub.ingest(keyOf(1), await gzip('x'), summary([ev({ event: 'a', ts: RECEIVED - 5000 })]))
    await stub.ingest(
      keyOf(2),
      await gzip('x'),
      summary([ev({ event: 'b', ts: RECEIVED - 20 * 60_000 })]),
    )
    await stub.ingest(
      keyOf(3),
      await gzip('x'),
      summary([ev({ event: 'c', ts: RECEIVED - 31 * 86_400_000 })]),
    )
    const names = async (t: string) =>
      (await rows(stub, `SELECT event FROM ${t} ORDER BY event`)).map((r) => r.event)
    expect(await names('live_10s')).toEqual(['a'])
    expect(await names('rollup_5m')).toEqual(['a', 'b'])
    expect(await names('rollup_day')).toEqual(['a', 'b', 'c'])
    const d = await dump(stub)
    expect(d.seconds).toEqual([[1796742185, [['a', 1]]]])
  })

  it('bucket keys for 15:03:07.999', async () => {
    const stub = newStub()
    await stub.ingest(keyOf(1), await gzip('x'), summary([ev({ ts: 1796742187999 })]))
    expect(await rows(stub, `SELECT bucket FROM live_10s`)).toEqual([{ bucket: 1796742180 }])
    expect(await rows(stub, `SELECT bucket FROM rollup_5m`)).toEqual([{ bucket: 1796742000 }])
    expect(await rows(stub, `SELECT day FROM rollup_day`)).toEqual([{ day: '2026-12-08' }])
    expect((await dump(stub)).seconds).toEqual([[1796742187, [['$page', 1]]]])
  })

  it('clamps future timestamps and logs live_ts_clamped', async () => {
    const stub = newStub()
    await stub.ingest(keyOf(1), await gzip('x'), summary([ev({ ts: RECEIVED + 2 * 3_600_000 })]))
    expect(await rows(stub, `SELECT bucket FROM rollup_5m`)).toEqual([
      { bucket: Math.floor((RECEIVED + 3_600_000) / 300_000) * 300 },
    ])
    expect(logs(logSpy)).toContainEqual({ msg: 'live_ts_clamped', projectId: PROJECT, count: 1 })
  })

  it('weights add up', async () => {
    const stub = newStub()
    await stub.ingest(keyOf(1), await gzip('x'), summary([ev({ weight: 10 })]))
    for (const t of ['live_10s', 'rollup_5m', 'rollup_day']) {
      expect(await rows(stub, `SELECT count FROM ${t}`)).toEqual([{ count: 10 }])
    }
    expect((await dump(stub)).seconds).toEqual([[1796742185, [['$page', 10]]]])
  })

  it('aggregates 20 events / 4 names into 1 + 4 + 4 + 4 rows and logs rowsWritten', async () => {
    const stub = newStub()
    const events = Array.from({ length: 20 }, (_, i) => ev({ event: `e${i % 4}` }))
    await stub.ingest(keyOf(1), await gzip('x'), summary(events))
    expect(await rows(stub, `SELECT count(*) AS c FROM batches`)).toEqual([{ c: 1 }])
    for (const t of ['live_10s', 'rollup_5m', 'rollup_day']) {
      expect(await rows(stub, `SELECT count(*) AS c FROM ${t}`)).toEqual([{ c: 4 }])
    }
    const line = logs(logSpy).find((l) => l.msg === 'live_ingest')!
    expect(line).toMatchObject({ projectId: PROJECT, batchKey: keyOf(1), isNew: true, events: 20 })
    // meta project_id + batches + 12 aggregate rows
    expect(line.rowsWritten).toBeGreaterThanOrEqual(14)
    expect(typeof line.dbBytes).toBe('number')
    expect(typeof line.ms).toBe('number')
  })

  it('late event lands in its own event day and lateDays', async () => {
    const stub = newStub()
    const e = ev({
      messageId: late.messageId,
      event: late.event,
      ts: Date.parse(late.timestamp),
      country: late.ingest.geo.country,
    })
    const deltas: unknown[] = []
    await runInDurableObject(stub, (instance) => {
      vi.spyOn(instance as unknown as Hooked, 'onIngested').mockImplementation((d) => {
        deltas.push(d)
      })
    })
    await stub.ingest(
      keyOf(1),
      await gzip('x'),
      summary([e], { receivedAt: Date.parse(late.receivedAt), day: '2026-12-08' }),
    )
    expect(await rows(stub, `SELECT * FROM rollup_day`)).toEqual([
      { day: '2026-12-05', event: '$screen', country: 'DE', count: 1 },
    ])
    expect(await rows(stub, `SELECT * FROM live_10s`)).toEqual([])
    expect(deltas).toHaveLength(1)
    expect((deltas[0] as { lateDays: Map<string, Map<string, number>> }).lateDays).toEqual(
      new Map([['2026-12-05', new Map([['$screen', 1]])]]),
    )
  })

  it('size guard: storage_full for new keys, isNew false for stored keys', async () => {
    const stub = newStub()
    await stub.ingest(keyOf(1), await gzip('x'), summary([ev()]))
    await runInDurableObject(stub, (instance) => {
      vi.spyOn(instance, 'dbBytes').mockReturnValue(524_288_001)
    })
    const before = await dump(stub)
    expect(await stub.ingest(keyOf(2), await gzip('x'), summary([ev()]))).toEqual({
      ok: false,
      code: 'storage_full',
      retryable: true,
    })
    expect(await stub.ingest(keyOf(1), await gzip('x'), summary([ev()]))).toEqual({
      ok: true,
      isNew: false,
    })
    expect(await dump(stub)).toEqual(before)
    expect(logs(errSpy)).toContainEqual({
      msg: 'live_do_size_guard',
      projectId: PROJECT,
      dbBytes: 524_288_001,
    })
  })

  it('rejects a different projectId and writes nothing', async () => {
    const stub = newStub()
    await stub.ingest(keyOf(1), await gzip('x'), summary([ev()]))
    const before = await dump(stub)
    const gz = await gzip('x')
    expect(
      await thrown(stub, (i) =>
        i.ingest(keyOf(2), gz, summary([ev()], { projectId: 'prj_other' })),
      ),
    ).toBe('project mismatch')
    expect(await dump(stub)).toEqual(before)
  })

  it('rejects invalid key, day and oversize gz and writes nothing', async () => {
    const stub = newStub()
    await stub.ping()
    const before = await dump(stub)
    const gz = await gzip('x')
    const t = (k: string, g: Uint8Array, over: Partial<LiveIngestSummary> = {}) =>
      thrown(stub, (i) => i.ingest(k, g, summary([], over)))
    expect(await t('nope', gz)).toBe('invalid batch key')
    expect(await t('sha256:' + 'A'.repeat(64), gz)).toBe('invalid batch key')
    expect(await t(keyOf(1), gz, { day: '2026-12-8' })).toBe('invalid day')
    expect(await t(keyOf(1), new Uint8Array(1_900_001))).toBe('invalid gz')
    expect(await dump(stub)).toEqual(before)
    expect(logs(logSpy).filter((l) => l.msg === 'live_ingest')).toHaveLength(0)
  })

  it('accepts an empty events list', async () => {
    const stub = newStub()
    expect(await stub.ingest(keyOf(1), await gzip(''), summary([]))).toEqual({
      ok: true,
      isNew: true,
    })
    expect(await rows(stub, `SELECT events FROM batches`)).toEqual([{ events: 0 }])
  })
})

describe('prune', () => {
  it('ingest 16 min later drops old live_10s and 31 d old rollup_5m, keeps rollup_day', async () => {
    const stub = newStub()
    await stub.ingest(keyOf(1), await gzip('x'), summary([ev({ ts: RECEIVED - 5000 })]))
    await stub.ingest(
      keyOf(2),
      await gzip('x'),
      summary([ev({ event: 'old', ts: RECEIVED - 29 * 86_400_000 })]),
    )
    vi.setSystemTime(RECEIVED + 16 * 60_000)
    await stub.ingest(
      keyOf(3),
      await gzip('x'),
      summary([], { receivedAt: RECEIVED + 16 * 60_000 }),
    )
    expect(await rows(stub, `SELECT * FROM live_10s`)).toEqual([])
    expect(await rows(stub, `SELECT count(*) AS c FROM rollup_5m`)).toEqual([{ c: 2 }])
    expect(await rows(stub, `SELECT count(*) AS c FROM rollup_day`)).toEqual([{ c: 2 }])
    vi.setSystemTime(RECEIVED + 2 * 86_400_000 + 120_000)
    await stub.ingest(
      keyOf(4),
      await gzip('x'),
      summary([], { receivedAt: Date.now(), day: '2026-12-10' }),
    )
    expect(await rows(stub, `SELECT event FROM rollup_5m`)).toEqual([{ event: '$page' }])
    expect(await rows(stub, `SELECT count(*) AS c FROM rollup_day`)).toEqual([{ c: 2 }])
  })

  it('runs at most once per 60 s (ingest path)', async () => {
    const stub = newStub()
    await runInDurableObject(stub, (instance) => {
      vi.spyOn(instance, 'prune')
    })
    await stub.ingest(keyOf(1), await gzip('x'), summary([ev()]))
    await stub.ingest(keyOf(2), await gzip('x'), summary([ev()]))
    const calls = await runInDurableObject(stub, (instance) => {
      const s = instance.prune as unknown as {
        mock: { results: { value: { rowsWritten: number } }[] }
      }
      return s.mock.results.map((r) => r.value.rowsWritten)
    })
    expect(calls).toHaveLength(2)
    expect(calls[1]).toBe(0)
  })

  it('prune(now) deletes expired rows; second call within 60 s is a no-op', async () => {
    const stub = newStub()
    const now = RECEIVED
    await runInDurableObject(stub, (instance, state) => {
      const sql = state.storage.sql
      const old10 = Math.floor((now - 900_000) / 1000) - 100
      const old5 = Math.floor((now - 30 * 86_400_000) / 1000) - 1000
      for (let i = 0; i < 3; i++) {
        sql.exec(
          `INSERT INTO live_10s (bucket, event, dim, count) VALUES (?, 'e', '', 1)`,
          old10 + i * 10,
        )
      }
      for (let i = 0; i < 2; i++) {
        sql.exec(`INSERT INTO rollup_5m (bucket, event, count) VALUES (?, 'e', 1)`, old5 + i * 300)
      }
      const r = instance.prune(now)
      expect(r.rowsWritten).toBeGreaterThanOrEqual(5)
      expect(sql.exec(`SELECT count(*) AS c FROM live_10s`).one().c).toBe(0)
      expect(sql.exec(`SELECT count(*) AS c FROM rollup_5m`).one().c).toBe(0)
      sql.exec(`INSERT INTO live_10s (bucket, event, dim, count) VALUES (?, 'e', '', 1)`, old10)
      expect(instance.prune(now + 30_000)).toEqual({ rowsWritten: 0 })
      expect(sql.exec(`SELECT count(*) AS c FROM live_10s`).one().c).toBe(1)
      expect(instance.prune(now + 60_000).rowsWritten).toBeGreaterThanOrEqual(1)
    })
  })

  it('a failed prune transaction leaves lastPrunedAt unchanged', async () => {
    const stub = newStub()
    await runInDurableObject(stub, (instance, state) => {
      const sql = state.storage.sql
      sql.exec(`INSERT INTO live_10s (bucket, event, dim, count) VALUES (1, 'e', '', 1)`)
      const spy = vi.spyOn(state.storage, 'transactionSync').mockImplementationOnce(() => {
        throw new Error('boom')
      })
      expect(() => instance.prune(RECEIVED)).toThrow('boom')
      spy.mockRestore()
      expect(instance.prune(RECEIVED).rowsWritten).toBeGreaterThanOrEqual(1)
      expect(sql.exec(`SELECT count(*) AS c FROM live_10s`).one().c).toBe(0)
    })
  })

  it('a prune failure is logged and ingest still returns isNew: true', async () => {
    const stub = newStub()
    await runInDurableObject(stub, (instance) => {
      vi.spyOn(instance, 'prune').mockImplementation(() => {
        throw new Error('prune boom')
      })
    })
    expect(await stub.ingest(keyOf(1), await gzip('x'), summary([ev()]))).toEqual({
      ok: true,
      isNew: true,
    })
    expect(logs(logSpy)).toContainEqual(
      expect.objectContaining({ msg: 'live_prune_failed', projectId: PROJECT }),
    )
  })
})

describe('onIngested', () => {
  it('is called once per new batch with the documented delta; not for duplicates', async () => {
    const stub = newStub()
    const calls: unknown[] = []
    await runInDurableObject(stub, (instance) => {
      vi.spyOn(instance as unknown as Hooked, 'onIngested').mockImplementation((d) => {
        calls.push(d)
      })
    })
    const events = [
      ev({ event: 'a' }),
      ev({ event: 'a', weight: 2 }),
      ev({ event: 'old', ts: RECEIVED - 600_000 }),
    ]
    await stub.ingest(keyOf(1), await gzip('x'), summary(events))
    await stub.ingest(keyOf(1), await gzip('x'), summary(events))
    expect(calls).toHaveLength(1)
    const d = calls[0] as Record<string, unknown>
    expect(d.receivedAt).toBe(RECEIVED)
    expect(d.day).toBe('2026-12-08')
    expect(d.events).toEqual(events)
    expect(d.seconds).toEqual(new Map([[1796742185, new Map([['a', 3]])]]))
    expect(d.lateDays).toEqual(new Map())
  })

  it('an exception in the hook is logged and ingest still returns isNew: true', async () => {
    const stub = newStub()
    await runInDurableObject(stub, (instance) => {
      vi.spyOn(instance as unknown as Hooked, 'onIngested').mockImplementation(() => {
        throw new Error('hook boom')
      })
    })
    expect(await stub.ingest(keyOf(1), await gzip('x'), summary([ev()]))).toEqual({
      ok: true,
      isNew: true,
    })
    expect(logs(logSpy).some((l) => l.msg === 'live_on_ingested_failed')).toBe(true)
  })
})

describe('read RPCs', () => {
  async function seeded() {
    const stub = newStub()
    await runInDurableObject(stub, (_i, state) => {
      const sql = state.storage.sql
      const d = `INSERT INTO rollup_day (day, event, country, count) VALUES (?,?,?,?)`
      sql.exec(d, '2026-12-01', 'a', 'US', 1)
      sql.exec(d, '2026-12-01', 'a', 'DE', 2)
      sql.exec(d, '2026-12-01', 'b', 'US', 4)
      sql.exec(d, '2026-12-02', 'a', 'US', 8.5)
      sql.exec(d, '2026-12-03', 'a', 'US', 16)
      const f = `INSERT INTO rollup_5m (bucket, event, count) VALUES (?,?,?)`
      sql.exec(f, 300, 'a', 1)
      sql.exec(f, 300, 'b', 2)
      sql.exec(f, 600, 'a', 3)
      sql.exec(f, 900, 'a', 4)
    })
    return stub
  }

  it('readRollupDay sums, orders, filters and splits by country', async () => {
    const stub = await seeded()
    expect(await stub.readRollupDay({ fromDay: '2026-12-01', toDay: '2026-12-02' })).toEqual([
      { day: '2026-12-01', event: 'a', count: 3 },
      { day: '2026-12-01', event: 'b', count: 4 },
      { day: '2026-12-02', event: 'a', count: 8.5 },
    ])
    expect(
      await stub.readRollupDay({
        fromDay: '2026-12-01',
        toDay: '2026-12-01',
        events: ['a'],
        byCountry: true,
      }),
    ).toEqual([
      { day: '2026-12-01', event: 'a', country: 'DE', count: 2 },
      { day: '2026-12-01', event: 'a', country: 'US', count: 1 },
    ])
    const all = await stub.readRollupDay({ fromDay: '2026-12-01', toDay: '2026-12-03', events: [] })
    expect(all).toHaveLength(4)
    expect(
      await stub.readRollupDay({ fromDay: '2026-12-03', toDay: '2026-12-03', events: ['a', 'a'] }),
    ).toEqual([{ day: '2026-12-03', event: 'a', count: 16 }])
  })

  it('readRollup5m is [from, to), ordered, filtered', async () => {
    const stub = await seeded()
    expect(await stub.readRollup5m({ fromSec: 300, toSec: 900 })).toEqual([
      { bucket: 300, event: 'a', count: 1 },
      { bucket: 300, event: 'b', count: 2 },
      { bucket: 600, event: 'a', count: 3 },
    ])
    expect(await stub.readRollup5m({ fromSec: 0, toSec: 1000, events: ['b'] })).toEqual([
      { bucket: 300, event: 'b', count: 2 },
    ])
  })

  it('validates input', async () => {
    const stub = await seeded()
    const many = Array.from({ length: 51 }, (_, i) => `e${i}`)
    const dup = Array.from({ length: 60 }, () => 'a')
    const day = (q: Parameters<LiveDOApi['readRollupDay']>[0]) =>
      thrown(stub, (i) => i.readRollupDay(q))
    const five = (q: Parameters<LiveDOApi['readRollup5m']>[0]) =>
      thrown(stub, (i) => i.readRollup5m(q))
    const D = { fromDay: '2026-12-01', toDay: '2026-12-02' }
    expect(await day({ ...D, events: many })).toMatch(/^invalid query/)
    expect(await day({ ...D, events: dup })).toBeNull()
    expect(await day({ ...D, fromDay: '2026-12-1' })).toMatch(/^invalid query/)
    expect(await day({ fromDay: '2026-12-03', toDay: '2026-12-02' })).toMatch(/^invalid query/)
    expect(await day({ fromDay: '2026-12-02', toDay: '2026-12-02' })).toBeNull()
    expect(await five({ fromSec: 5, toSec: 5 })).toMatch(/^invalid query/)
    expect(await five({ fromSec: -1, toSec: 5 })).toMatch(/^invalid query/)
    expect(await five({ fromSec: 1.5, toSec: 5 })).toMatch(/^invalid query/)
    expect(await five({ fromSec: 0, toSec: 5, events: many })).toMatch(/^invalid query/)
  })
})

describe('source hygiene', () => {
  it('no setInterval/setTimeout in src/live', () => {
    const files = import.meta.glob('../src/live/*.ts', {
      query: '?raw',
      import: 'default',
      eager: true,
    })
    expect(Object.keys(files).length).toBeGreaterThanOrEqual(3)
    for (const [f, src] of Object.entries(files)) {
      expect(src as string, f).not.toMatch(/setInterval|setTimeout/)
    }
  })
})

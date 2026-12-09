import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveIngestResult, StoredEvent } from '@analytics/spec'
import { AE_LAYOUT_V1 } from '@analytics/spec'
import { clearHmacKeyCache } from '../src/sinks/ae-hash'
import { aeSink, buildAePoint, truncateUtf8 } from '../src/sinks/ae'
import { createApp } from '../src/index'
import { WRITE_KEY, basic, fakeLimiters, insertKey, post, resetDb } from './helpers'
import stored02 from '../../../packages/spec/examples/stored/02-track.json'
import stored05 from '../../../packages/spec/examples/stored/05-server-track.json'
import expectedPoint from '../../../packages/spec/examples/derived/ae-datapoint.json'
import wire01 from '../../../packages/spec/examples/wire/01-web-batch.json'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))
const row = (base: unknown, patch: (r: Json) => void = () => {}): StoredEvent => {
  const r = clone(base) as Json
  delete r.$comment
  patch(r)
  return r as StoredEvent
}
const HASH = 'h1:6f1d0b9c4e2a7d35'

function aeEnv(write: () => void = () => {}) {
  const writeDataPoint = vi.fn(write)
  return {
    e: { ...env, EVENTS_AE: { writeDataPoint } } as unknown as Env,
    writeDataPoint,
  }
}

async function runSink(rows: StoredEvent[], secret = 'a'.repeat(64), write?: () => void) {
  clearHmacKeyCache()
  const { e, writeDataPoint } = aeEnv(write)
  const res = await aeSink.write(
    {
      projectId: rows[0]!.projectId,
      batchKey: 'sha256:test',
      hex: 'test',
      day: '2026-12-08',
      receivedAtMs: 0,
      rows,
      quarantined: [],
      gzRows: new Uint8Array(),
      hmacSecret: secret,
    },
    e,
    createExecutionContext(),
  )
  return {
    res,
    writeDataPoint,
    points: writeDataPoint.mock.calls.map((c) => (c as unknown as [Json])[0]!),
  }
}

describe('buildAePoint', () => {
  it('matches examples/derived/ae-datapoint.json (blob13 is null in v0)', () => {
    const want = clone(expectedPoint) as Json
    delete want.$comment
    want.blobs[12] = null
    expect(buildAePoint(row(stored02), HASH)).toEqual(want)
  })

  it('follows AE_LAYOUT_V1: 20 blobs, 6 doubles, version in double5', () => {
    const p = buildAePoint(row(stored02), HASH)
    expect(p.blobs).toHaveLength(AE_LAYOUT_V1.blobs.length)
    expect(p.doubles).toHaveLength(AE_LAYOUT_V1.doubles.length)
    expect(p.doubles[AE_LAYOUT_V1.doubles.indexOf('layoutVersion')]).toBe(1)
    expect(p.blobs[AE_LAYOUT_V1.blobs.indexOf('distinctIdHash')]).toBe(HASH)
  })

  it('server track: revenue, unknown geo, nulls', () => {
    const p = buildAePoint(row(stored05), HASH)
    expect(p.doubles[1]).toBe(29)
    expect(p.blobs[5]).toBe('XX')
    expect(p.blobs[3]).toBeNull()
    expect(p.blobs[2]).toBeNull()
  })

  it('value fallbacks', () => {
    const d2 = (props: Json) =>
      buildAePoint(
        row(stored05, (r) => (r.properties = props)),
        HASH,
      ).doubles[1]
    expect(d2({ value: 12 })).toBe(12)
    expect(d2({ revenue: 5, value: 12 })).toBe(5)
    expect(d2({ revenue: '29' })).toBe(0)
    expect(d2({ revenue: '29', value: 7 })).toBe(7)
    expect(d2({ revenue: -9.5 })).toBe(-9.5)
    expect(d2({})).toBe(0)
  })

  it('duration_ms must be a finite number >= 0', () => {
    const d3 = (v: unknown) =>
      buildAePoint(
        row(stored05, (r) => (r.properties = { duration_ms: v })),
        HASH,
      ).doubles[2]
    expect(d3(1500)).toBe(1500)
    expect(d3(0)).toBe(0)
    expect(d3(-1)).toBe(0)
    expect(d3('9')).toBe(0)
  })

  it('count weight is 1 / sampleRate', () => {
    const p = buildAePoint(
      row(stored02, (r) => (r.enriched.sampleRate = 0.1)),
      HASH,
    )
    expect(p.doubles[3]).toBeCloseTo(10, 10)
    const none = row(stored02, (r) => delete r.enriched.sampleRate)
    expect(buildAePoint(none, HASH).doubles[3]).toBe(1)
  })

  it('empty strings and missing values become null', () => {
    const p = buildAePoint(
      row(stored02, (r) => (r.enriched.page.path = '')),
      HASH,
    )
    expect(p.blobs[3]).toBeNull()
  })

  it('truncates blobs to 256 UTF-8 bytes on a character boundary', () => {
    const long = buildAePoint(
      row(stored02, (r) => (r.enriched.page.path = '/' + 'a'.repeat(299))),
      HASH,
    )
    expect(long.blobs[3]).toBe('/' + 'a'.repeat(255))
    const acc = buildAePoint(
      row(stored02, (r) => (r.enriched.page.path = 'é'.repeat(200))),
      HASH,
    )
    expect(acc.blobs[3]).toBe('é'.repeat(128))
    expect(truncateUtf8('a' + 'é'.repeat(200))).toBe('a' + 'é'.repeat(127)) // 1 + 254 bytes
    expect(truncateUtf8('😀'.repeat(100))).toBe('😀'.repeat(64))
  })
})

describe('aeSink.write', () => {
  it('hashes userId when set, else anonymousId', async () => {
    const { points } = await runSink([
      row(stored02, (r) => (r.userId = 'usr_both')),
      row(stored05),
      row(stored02, (r) => (r.userId = null)),
    ])
    const h = (id: string) =>
      'h1:' +
      createHmac('sha256', Buffer.from('a'.repeat(64), 'hex'))
        .update(id)
        .digest('hex')
        .slice(0, 16)
    const base = row(stored02)
    expect(points[0]!.blobs[1]).toBe(h('usr_both'))
    expect(points[1]!.blobs[1]).toBe(h('usr_8812'))
    expect(points[2]!.blobs[1]).toBe(h(base.anonymousId as string))
  })

  it('a throwing writeDataPoint never throws out of write', async () => {
    const { res, writeDataPoint } = await runSink([row(stored02), row(stored05)], undefined, () => {
      throw new Error('AE down')
    })
    expect(res).toEqual({ ok: true })
    expect(writeDataPoint).toHaveBeenCalledTimes(2)
  })
})

// ---- through the whole app (real pipeline, fake DO + AE) ----

let logs: string[] = []
const SECRET = 'c0ffee'.repeat(10) + 'beef'

function appWith(isNew: boolean, writeThrows = false) {
  const ingest = vi.fn(async () => ({ ok: true, isNew }) as LiveIngestResult)
  const LIVE_DO = { idFromName: (n: string) => n, get: () => ({ ingest }) }
  const writeDataPoint = vi.fn(() => {
    if (writeThrows) throw new Error('AE down')
  })
  const app = createApp()
  const e = {
    ...env,
    ...fakeLimiters().bindings,
    LIVE_DO,
    EVENTS_AE: { writeDataPoint },
  } as unknown as Env
  const send = async () => {
    const ctx = createExecutionContext()
    const rest = clone(wire01) as Json
    delete rest.$comment
    const res = await app.fetch(
      post(JSON.stringify(rest), { Authorization: basic(WRITE_KEY) }),
      e,
      ctx,
    )
    await waitOnExecutionContext(ctx)
    return res
  }
  return { send, writeDataPoint, ingest }
}

const aeFailures = () =>
  logs.map((l) => JSON.parse(l) as Json).filter((l) => l.msg === 'ae_write_failed')

beforeEach(async () => {
  await resetDb()
  await insertKey({ id: 'key_01JTESTWRITE000000000000AA', key: WRITE_KEY })
  await env.DB.prepare('UPDATE projects SET hmac_secret = ?').bind(SECRET).run()
  const list = await env.EVENTS_BUCKET.list()
  await Promise.all(list.objects.map((o) => env.EVENTS_BUCKET.delete(o.key)))
  clearHmacKeyCache()
  logs = []
  const keep = (s: unknown) => void logs.push(String(s))
  vi.spyOn(console, 'log').mockImplementation(keep)
  vi.spyOn(console, 'warn').mockImplementation(keep)
  vi.spyOn(console, 'error').mockImplementation(keep)
})

describe('aeSink through the pipeline (wire/01)', () => {
  it('isNew: 5 points, each 20 blobs / 6 doubles / indexes [projectId]', async () => {
    const t = appWith(true)
    expect((await t.send()).status).toBe(200)
    expect(t.writeDataPoint).toHaveBeenCalledTimes(5)
    for (const c of t.writeDataPoint.mock.calls) {
      const p = (c as unknown as [Json])[0]!
      expect(p.blobs).toHaveLength(20)
      expect(p.doubles).toHaveLength(6)
      expect(p.indexes).toEqual(['prj_01JDEV0000000000000000TEST'])
      expect(p.blobs[1]).toMatch(/^h1:[0-9a-f]{16}$/)
    }
  })

  it('not new: no points', async () => {
    const t = appWith(false)
    expect((await t.send()).status).toBe(200)
    expect(t.writeDataPoint).not.toHaveBeenCalled()
  })

  it('writeDataPoint throwing: still 200, one ae_write_failed with failed 5', async () => {
    const t = appWith(true, true)
    expect((await t.send()).status).toBe(200)
    expect(aeFailures()).toHaveLength(1)
    expect(aeFailures()[0]).toMatchObject({ failed: 5, total: 5 })
  })

  it('malformed project secret: 200, no points, hmac_key_invalid', async () => {
    await env.DB.prepare('UPDATE projects SET hmac_secret = ?').bind('z'.repeat(64)).run()
    const t = appWith(true)
    expect((await t.send()).status).toBe(200)
    expect(t.writeDataPoint).not.toHaveBeenCalled()
    expect(aeFailures()).toHaveLength(1)
    expect(aeFailures()[0]).toMatchObject({ reason: 'hmac_key_invalid', failed: 5, total: 5 })
  })

  it('the hmac secret appears in no log line, R2 object or DO summary', async () => {
    const t = appWith(true)
    await t.send()
    await appWith(true, true).send() // failure path logs too
    expect(logs.length).toBeGreaterThan(0)
    for (const l of logs) expect(l).not.toContain(SECRET)
    expect(JSON.stringify(t.ingest.mock.calls.map((c) => (c as unknown[]).slice(2)))).not.toContain(
      SECRET,
    )
    const objects = await env.EVENTS_BUCKET.list()
    expect(objects.objects.length).toBeGreaterThan(0)
    for (const o of objects.objects) {
      const body = await env.EVENTS_BUCKET.get(o.key)
      const stream = body!.body.pipeThrough(new DecompressionStream('gzip'))
      expect(await new Response(stream).text()).not.toContain(SECRET)
    }
  })
})

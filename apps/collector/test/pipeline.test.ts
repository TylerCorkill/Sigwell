import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { validateStoredEvent } from '@analytics/spec'
import { checkBatchResponse, checkQuarantinedEvent } from '@analytics/spec/validators'
import type { LiveIngestResult, LiveIngestSummary, StoredEvent } from '@analytics/spec'
import type { WriteKeyInfo } from '../src/auth/write-key-cache'
import { createPipeline, DEFAULT_SINKS, runPipeline, type BatchInput } from '../src/pipeline'
import { aeSink } from '../src/sinks/ae'
import { liveDoSink } from '../src/sinks/live-do'
import { r2Sink } from '../src/sinks/r2'
import type { EventSink } from '../src/sinks/types'
import { createApp } from '../src/index'
import wire01 from '../../../packages/spec/examples/wire/01-web-batch.json'
import expected200 from '../../../packages/spec/examples/responses/200-partial.json'

const PROJECT = 'prj_01JEXW3K8P5Q2R7T9V4M6N8B1C'
const HEX = 'a52688aeb24a817f29b08c5c7fb3acc359102b40de793d71ac2eea3f11aae957'
const KEY = `sha256:${HEX}`
const INCOMING = `incoming/project_id=${PROJECT}/dt=2026-12-08/${HEX}.ndjson.gz`
const REJECTED = `rejected/project_id=${PROJECT}/dt=2026-12-08/${HEX}.ndjson.gz`
const RECEIVED = new Date('2026-12-08T15:04:04.250Z')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))

const WKEY: WriteKeyInfo = {
  id: 'key_01JEXW4A2B3C4D5E6F7G8H9J0K',
  projectId: PROJECT,
  kind: 'write',
  environment: 'production',
  allowedOrigins: [],
  expiresAt: null,
  revokedAt: null,
  rateTier: 'standard',
  hmacSecret: 'a'.repeat(64),
}

function input(batch: unknown[], extra: Json = {}): BatchInput {
  const rest = clone(wire01) as Json
  delete rest.$comment
  return {
    requestId: 'req_t',
    receivedAt: RECEIVED,
    key: WKEY,
    origin: null,
    body: { ...rest, batch, ...extra } as BatchInput['body'],
    oversized: new Map(),
    cf: { country: 'US' } as unknown as IncomingRequestCfProperties,
  }
}
const wireInput = () => input(clone(wire01.batch))

async function gunzip(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const stream = new Blob([bytes as unknown as ArrayBuffer])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).text()
}
async function readObject(key: string) {
  const o = await env.EVENTS_BUCKET.get(key)
  if (o === null) return null
  const bytes = await o.arrayBuffer()
  return { bytes: new Uint8Array(bytes), text: await gunzip(bytes), meta: o }
}
const lines = (t: string) =>
  t
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Json)

function makeEnv(
  opts: { ingest?: (...a: never[]) => Promise<LiveIngestResult>; bucket?: unknown } = {},
) {
  const ingest = vi.fn(opts.ingest ?? (async () => ({ ok: true, isNew: true }) as LiveIngestResult))
  const ns = { idFromName: vi.fn((n: string) => n), get: vi.fn(() => ({ ingest })) }
  const e = {
    ...env,
    LIVE_DO: ns,
    ...(opts.bucket ? { EVENTS_BUCKET: opts.bucket } : {}),
  } as unknown as Env
  return { e, ingest, ns }
}

function spyAe() {
  const write = vi.fn(async () => ({ ok: true as const }))
  const sink: EventSink = { ...aeSink, write }
  return { write, sinks: [r2Sink, liveDoSink, sink] }
}

async function run(
  inp: BatchInput,
  e: Env,
  sinks: EventSink[] = DEFAULT_SINKS,
): Promise<{ res: Response; ctx: ExecutionContext; waitUntil: ReturnType<typeof vi.fn> }> {
  const ctx = createExecutionContext()
  const orig = ctx.waitUntil.bind(ctx)
  const waitUntil = vi.fn((p: Promise<unknown>) => orig(p))
  ctx.waitUntil = waitUntil
  const res = await createPipeline(sinks)(inp, e, ctx)
  await waitOnExecutionContext(ctx)
  return { res, ctx, waitUntil }
}

let logs: string[] = []

beforeEach(async () => {
  const list = await env.EVENTS_BUCKET.list()
  await Promise.all(list.objects.map((o) => env.EVENTS_BUCKET.delete(o.key)))
  logs = []
  vi.spyOn(console, 'log').mockImplementation((s: string) => void logs.push(String(s)))
  vi.spyOn(console, 'warn').mockImplementation((s: string) => void logs.push(String(s)))
})

describe('happy path (wire/01)', () => {
  it('200 body, R2 objects, DO bytes and summary', async () => {
    const { e, ingest, ns } = makeEnv()
    const ae = spyAe()
    const { res, waitUntil } = await run(wireInput(), e, ae.sinks)
    expect(res.status).toBe(200)
    const body = (await res.json()) as Json
    expect(checkBatchResponse(body)).toBe(true)
    const want = clone(expected200.body) as Json
    want.warnings = []
    expect(body).toEqual(want)

    const inc = await readObject(INCOMING)
    expect(inc).not.toBeNull()
    expect(inc!.meta.httpMetadata?.contentType).toBe('application/gzip')
    expect(inc!.meta.customMetadata).toEqual({
      projectId: PROJECT,
      events: '5',
      collectorVersion: env.COLLECTOR_VERSION,
      batchKey: KEY,
    })
    const rows = lines(inc!.text)
    expect(rows).toHaveLength(5)
    expect(inc!.text.endsWith('\n')).toBe(true)
    for (const r of rows) {
      expect(validateStoredEvent(r).ok).toBe(true)
      expect(r.ingest.batchKey).toBe(KEY)
    }

    const rej = await readObject(REJECTED)
    expect(rej).not.toBeNull()
    expect(rej!.meta.customMetadata?.events).toBe('1')
    const q = lines(rej!.text)
    expect(q).toHaveLength(1)
    expect(checkQuarantinedEvent(q[0])).toBe(true)
    expect(q[0]!.batchKey).toBe(KEY)

    // DO: same bytes, project-named stub, summary fields
    expect(ns.idFromName).toHaveBeenCalledWith(PROJECT)
    expect(ingest).toHaveBeenCalledTimes(1)
    const [k, gz, summary] = ingest.mock.calls[0] as unknown as [
      string,
      Uint8Array,
      LiveIngestSummary,
    ]
    expect(k).toBe(KEY)
    expect(Array.from(gz)).toEqual(Array.from(inc!.bytes))
    expect(summary).toMatchObject({
      projectId: PROJECT,
      receivedAt: RECEIVED.getTime(),
      day: '2026-12-08',
    })
    expect(summary.events).toHaveLength(5)
    const stored = rows as unknown as StoredEvent[]
    summary.events.forEach((ev, i) => {
      const r = stored[i]!
      expect(ev.messageId).toBe(r.messageId)
      expect(ev.event).toBe(r.event)
      expect(ev.ts).toBe(Date.parse(r.timestamp))
      expect(ev.country).toBe(r.ingest.geo.country)
      expect(ev.weight).toBe(1 / (r.enriched.sampleRate ?? 1))
      expect(ev.who).toBe(
        r.userId ? 'user:' + r.userId : 'anon:' + (r.anonymousId as string).slice(0, 8),
      )
      expect(ev.os).toBe(r.enriched.ua?.os)
      expect(ev.path).toBe(r.enriched.page?.path)
    })
    expect(summary.events.some((x) => x.who.startsWith('anon:'))).toBe(true)
    expect(summary.events.some((x) => x.who.startsWith('user:'))).toBe(true)

    // AE: once, via waitUntil
    expect(ae.write).toHaveBeenCalledTimes(1)
    expect(waitUntil).toHaveBeenCalledTimes(1)
  })

  it('duplicate (isNew false): duplicate true, same key, AE not called', async () => {
    const { e } = makeEnv({ ingest: async () => ({ ok: true, isNew: false }) })
    const ae = spyAe()
    const { res } = await run(wireInput(), e, ae.sinks)
    const body = (await res.json()) as Json
    expect(res.status).toBe(200)
    expect(checkBatchResponse(body)).toBe(true)
    expect(body).toMatchObject({ duplicate: true, batchKey: KEY, accepted: 5 })
    expect(body.rejected).toHaveLength(1)
    expect(ae.write).not.toHaveBeenCalled()
  })

  it('the default sink list is r2, live-do, ae and the app default pipeline works', () => {
    expect(DEFAULT_SINKS.map((s) => [s.name, s.durable])).toEqual([
      ['r2', true],
      ['live-do', true],
      ['ae', false],
    ])
    expect(typeof runPipeline).toBe('function')
    expect(createApp({ sinks: [] })).toBeTruthy()
  })
})

describe('failures', () => {
  it('R2 put rejects -> 503 unavailable, DO and AE not called', async () => {
    const bucket = { put: vi.fn(async () => Promise.reject(new Error('r2 down'))) }
    const { e, ingest } = makeEnv({ bucket })
    const ae = spyAe()
    const { res } = await run(wireInput(), e, ae.sinks)
    expect(res.status).toBe(503)
    expect(res.headers.get('Retry-After')).toBe('5')
    const body = (await res.json()) as Json
    expect(checkBatchResponse(body)).toBe(true)
    expect(body).toEqual({
      ok: false,
      error: {
        code: 'unavailable',
        message: 'durable write failed; retry',
        retryable: true,
        retryAfterSec: 5,
      },
    })
    expect(ingest).not.toHaveBeenCalled()
    expect(ae.write).not.toHaveBeenCalled()
  })

  it('only the rejected/ put fails -> 503, DO not called', async () => {
    const real = env.EVENTS_BUCKET
    const bucket = {
      put: vi.fn((key: string, ...rest: unknown[]) =>
        key.startsWith('rejected/')
          ? Promise.reject(new Error('boom'))
          : (real.put as (...a: unknown[]) => Promise<unknown>)(key, ...rest),
      ),
    }
    const { e, ingest } = makeEnv({ bucket })
    const { res } = await run(wireInput(), e)
    expect(res.status).toBe(503)
    expect(ingest).not.toHaveBeenCalled()
  })

  it('DO throws -> 503 unavailable, AE not called', async () => {
    const { e } = makeEnv({
      ingest: async () => {
        throw new Error('project mismatch')
      },
    })
    const ae = spyAe()
    const { res } = await run(wireInput(), e, ae.sinks)
    expect(res.status).toBe(503)
    expect(res.headers.get('Retry-After')).toBe('5')
    const body = (await res.json()) as Json
    expect(checkBatchResponse(body)).toBe(true)
    expect(body.error).toMatchObject({ code: 'unavailable', retryAfterSec: 5 })
    expect(JSON.stringify(body)).not.toContain('project mismatch')
    expect(ae.write).not.toHaveBeenCalled()
  })

  it('DO storage_full -> 503 storage_full, 60 s', async () => {
    const { e } = makeEnv({
      ingest: async () => ({ ok: false, code: 'storage_full', retryable: true }),
    })
    const ae = spyAe()
    const { res } = await run(wireInput(), e, ae.sinks)
    expect(res.status).toBe(503)
    expect(res.headers.get('Retry-After')).toBe('60')
    const body = (await res.json()) as Json
    expect(checkBatchResponse(body)).toBe(true)
    expect(body.error).toEqual({
      code: 'storage_full',
      message: 'project storage is full; retry later',
      retryable: true,
      retryAfterSec: 60,
    })
    expect(ae.write).not.toHaveBeenCalled()
  })

  it('an AE failure is only logged and never changes the response', async () => {
    const { e } = makeEnv()
    const write = vi.fn(async () => {
      throw new Error('ae down')
    })
    const sinks = [r2Sink, liveDoSink, { ...aeSink, write } as EventSink]
    const { res } = await run(wireInput(), e, sinks)
    expect(res.status).toBe(200)
    expect(write).toHaveBeenCalledTimes(1)
    expect(logs.some((l) => l.includes('ae_write_failed') && l.includes('ae down'))).toBe(true)
  })
})

describe('empty and partial outcomes', () => {
  const bad = (i: number) => ({ type: 'track', messageId: `bad${i}`, anonymousId: 'a1' }) // no event name
  const denied = (i: number) => ({
    type: 'track',
    event: 'x',
    messageId: `dn${i}`,
    anonymousId: 'a1',
    context: { consent: { categoryPreferences: { analytics: false } } },
  })
  const good = (i: number) => ({
    type: 'track',
    event: 'ok',
    messageId: `ok${i}`,
    anonymousId: 'a1234567890',
    timestamp: '2026-12-08T15:04:00.000Z',
  })
  const batchNoCtx = (batch: unknown[]) => input(batch, { context: {}, sentAt: undefined })

  it('all rejected: incoming/ is gzip of empty, rejected/ has records, DO gets events []', async () => {
    const { e, ingest } = makeEnv()
    const ae = spyAe()
    const { res } = await run(batchNoCtx([bad(0), bad(1)]), e, ae.sinks)
    const body = (await res.json()) as Json
    expect(res.status).toBe(200)
    expect(checkBatchResponse(body)).toBe(true)
    expect(body).toMatchObject({ accepted: 0, duplicate: false })
    expect(body.rejected).toHaveLength(2)
    const hex = body.batchKey.slice(7)
    const inc = await readObject(`incoming/project_id=${PROJECT}/dt=2026-12-08/${hex}.ndjson.gz`)
    expect(inc!.text).toBe('')
    expect(inc!.meta.customMetadata?.events).toBe('0')
    const rej = await readObject(`rejected/project_id=${PROJECT}/dt=2026-12-08/${hex}.ndjson.gz`)
    expect(lines(rej!.text)).toHaveLength(2)
    expect(ingest).toHaveBeenCalledTimes(1)
    expect((ingest.mock.calls[0] as unknown[])[2]).toMatchObject({ events: [] })
    expect(ae.write).not.toHaveBeenCalled() // isNew true but no rows
  })

  it('all consent-denied: no rejected/, incoming/ empty, DO called once with [], AE not called', async () => {
    const { e, ingest } = makeEnv()
    const ae = spyAe()
    const { res } = await run(batchNoCtx([denied(0), denied(1)]), e, ae.sinks)
    const body = (await res.json()) as Json
    expect(res.status).toBe(200)
    expect(body.accepted).toBe(0)
    expect(body.rejected.map((r: Json) => r.code)).toEqual(['consent_denied', 'consent_denied'])
    const hex = body.batchKey.slice(7)
    expect(
      (await readObject(`incoming/project_id=${PROJECT}/dt=2026-12-08/${hex}.ndjson.gz`))!.text,
    ).toBe('')
    expect(
      await env.EVENTS_BUCKET.get(`rejected/project_id=${PROJECT}/dt=2026-12-08/${hex}.ndjson.gz`),
    ).toBeNull()
    expect(ingest).toHaveBeenCalledTimes(1)
    expect((ingest.mock.calls[0] as unknown[])[2]).toMatchObject({ events: [] })
    expect(ae.write).not.toHaveBeenCalled()
  })

  it('no rejected events: no rejected/ object', async () => {
    const { e } = makeEnv()
    const { res } = await run(batchNoCtx([good(0), good(1)]), e)
    const body = (await res.json()) as Json
    expect(body).toMatchObject({ accepted: 2, rejected: [] })
    const hex = body.batchKey.slice(7)
    expect(
      await env.EVENTS_BUCKET.get(`rejected/project_id=${PROJECT}/dt=2026-12-08/${hex}.ndjson.gz`),
    ).toBeNull()
    const list = await env.EVENTS_BUCKET.list({ prefix: 'rejected/' })
    expect(list.objects).toHaveLength(0)
  })

  it('a consent-dropped event is in the response but in neither R2 object', async () => {
    const { e } = makeEnv()
    const { res } = await run(batchNoCtx([good(0), denied(1), bad(2)]), e)
    const body = (await res.json()) as Json
    expect(body.accepted).toBe(1)
    expect(body.rejected.map((r: Json) => r.code).sort()).toEqual([
      'consent_denied',
      'invalid_event',
    ])
    const hex = body.batchKey.slice(7)
    const inc = await readObject(`incoming/project_id=${PROJECT}/dt=2026-12-08/${hex}.ndjson.gz`)
    const rej = await readObject(`rejected/project_id=${PROJECT}/dt=2026-12-08/${hex}.ndjson.gz`)
    expect(inc!.text).not.toContain('dn1')
    expect(rej!.text).not.toContain('dn1')
    expect(lines(rej!.text)).toHaveLength(1)
  })

  it('the batch key covers rejected and consent-dropped items (retry-stable)', async () => {
    const { e } = makeEnv()
    const a = (await (await run(batchNoCtx([good(0), denied(1), bad(2)]), e)).res.json()) as Json
    const b = (await (await run(batchNoCtx([bad(2), good(0), denied(1)]), e)).res.json()) as Json
    expect(a.batchKey).toBe(b.batchKey)
  })
})

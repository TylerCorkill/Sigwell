import { describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import { validateStoredEvent } from '@analytics/spec'
import { checkQuarantinedEvent } from '@analytics/spec/validators'
import { logSummary, normaliseBatch } from '../src/normalise'
import { deriveMessageId, stableStringify } from '../src/normalise/message-id'
import type { BatchInput } from '../src/pipeline'
import type { WriteKeyInfo } from '../src/auth/write-key-cache'
import wire01 from '../../../packages/spec/examples/wire/01-web-batch.json'
import wire02 from '../../../packages/spec/examples/wire/02-server-batch.json'
import wire03 from '../../../packages/spec/examples/wire/03-mobile-offline-batch.json'
import stored01 from '../../../packages/spec/examples/stored/01-page.json'
import stored02 from '../../../packages/spec/examples/stored/02-track.json'
import stored03 from '../../../packages/spec/examples/stored/03-identify.json'
import stored04 from '../../../packages/spec/examples/stored/04-group.json'
import stored05 from '../../../packages/spec/examples/stored/05-server-track.json'
import stored06 from '../../../packages/spec/examples/stored/06-late-mobile-screen.json'
import quarantinedExample from '../../../packages/spec/examples/derived/quarantined-event.json'
import fixture100 from './fixtures/100-events.json'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))
const strip = (o: Json): Json => {
  const c = clone(o)
  delete c.$comment
  return c
}
const OPTS = { collectorVersion: '2026.12.1' }
const RECEIVED = new Date('2026-12-08T15:04:04.250Z')

function keyFor(stored: Json, kind: 'write' | 'server' = 'write'): WriteKeyInfo {
  return {
    id: stored.ingest.writeKeyId,
    projectId: stored.projectId,
    kind,
    environment: 'production',
    allowedOrigins: [],
    expiresAt: null,
    revokedAt: null,
    rateTier: 'standard',
    hmacSecret: 'a'.repeat(64),
  }
}

function cfFor(stored: Json): IncomingRequestCfProperties {
  const g = stored.ingest.geo
  return { ...g, country: g.country, isEUCountry: g.isEU ? '1' : undefined } as never
}

function inputFor(wire: Json, stored: Json, kind: 'write' | 'server' = 'write'): BatchInput {
  const body = strip(wire)
  return {
    requestId: 't',
    receivedAt: new Date(stored.receivedAt),
    key: keyFor(stored, kind),
    origin: null,
    body: body as BatchInput['body'],
    oversized: new Map(),
  }
}

/** Expected row: the stored example minus $comment, with batchKey '' and the v0 plan. */
function expectedRow(stored: Json): Json {
  const e = strip(stored)
  e.ingest.batchKey = ''
  e.enriched.plan = { planVersion: null, status: 'no_plan', violations: [] }
  return e
}

const BASE_KEY: WriteKeyInfo = {
  id: 'key_01JEXW4A2B3C4D5E6F7G8H9J0K',
  projectId: 'prj_01JEXW3K8P5Q2R7T9V4M6N8B1C',
  kind: 'write',
  environment: 'production',
  allowedOrigins: [],
  expiresAt: null,
  revokedAt: null,
  rateTier: 'standard',
  hmacSecret: 'a'.repeat(64),
}

/** A small valid batch input; items can be overridden. */
function mk(
  batch: unknown[],
  extra: Partial<BatchInput['body']> = {},
  over: Partial<BatchInput> = {},
): BatchInput {
  return {
    requestId: 't',
    receivedAt: RECEIVED,
    key: BASE_KEY,
    origin: null,
    body: { batch, ...extra },
    oversized: new Map(),
    ...over,
  }
}

const ev = (extra: Json = {}): Json => ({
  type: 'track',
  event: 'clicked',
  messageId: 'm1',
  timestamp: '2026-12-08T15:04:00.000Z',
  anonymousId: 'anon1',
  ...extra,
})

/** T11 fills batchKey; the schema requires a real one, so tests put one in before validating. */
const KEY = 'sha256:' + 'a'.repeat(64)
const valid = (row: unknown) =>
  validateStoredEvent({ ...(row as Json), ingest: { ...(row as Json).ingest, batchKey: KEY } })

const run = (i: BatchInput, cf: IncomingRequestCfProperties | undefined = undefined) =>
  normaliseBatch(i, { ...OPTS, cf })

describe('worked examples', () => {
  it('wire/01 items 0-3 match stored/01-04; item 4 is stored', async () => {
    const input = inputFor(wire01, stored01)
    const n = await run(input, cfFor(stored01))
    expect(n.rows).toHaveLength(5)
    ;[stored01, stored02, stored03, stored04].forEach((s, i) => {
      expect(n.rows[i]).toEqual(expectedRow(s))
    })
    for (const row of n.rows) {
      expect(valid(row)).toEqual({ ok: true })
      expect(row.ingest.flags).toEqual([
        'clock_skew_corrected',
        'batch_context_merged',
        'ip_dropped',
      ])
      expect(row.ingest.skewMs).toBe(-2760)
    }
  })

  it('wire/01 item 5 is rejected and quarantined like the derived example', async () => {
    const n = await run(inputFor(wire01, stored01), cfFor(stored01))
    expect(n.rejected).toEqual([
      {
        index: 5,
        messageId: '01a2562e-edad-71d6-9aaa-1897024dcb1e',
        code: 'invalid_event',
        message: 'track requires a non-empty `event`',
        path: '/batch/5/event',
      },
    ])
    expect(n.quarantined).toHaveLength(1)
    const q = n.quarantined[0]!
    expect(checkQuarantinedEvent({ ...q, batchKey: KEY })).toBe(true)
    const expected = strip(quarantinedExample)
    expected.batchKey = ''
    expect(q).toEqual(expected)
    expect(n.allMessageIds).toHaveLength(6)
  })

  it('wire/02 (server key) matches stored/05', async () => {
    const n = await run(inputFor(wire02, stored05, 'server'), cfFor(stored06))
    expect(n.rows).toEqual([expectedRow(stored05)])
    expect(valid(n.rows[0])).toEqual({ ok: true })
  })

  it('wire/03 item 0 matches stored/06', async () => {
    const n = await run(inputFor(wire03, stored06), cfFor(stored06))
    expect(n.rows[0]).toEqual(expectedRow(stored06))
    for (const row of n.rows) expect(valid(row)).toEqual({ ok: true })
    expect(n.rejected).toEqual([])
  })
})

describe('reject codes', () => {
  it('event_too_large', async () => {
    const n = await run(
      mk([ev(), ev({ messageId: 'm2' })], {}, { oversized: new Map([[1, 40000]]) }),
    )
    expect(n.rows).toHaveLength(1)
    expect(n.rejected).toEqual([
      {
        index: 1,
        messageId: 'm2',
        code: 'event_too_large',
        message: 'event is 40000 bytes; limit is 32768',
        path: '/batch/1',
      },
    ])
    expect(n.quarantined).toHaveLength(1)
  })

  it('not an object', async () => {
    const n = await run(mk([null, [1], 'x', 5]))
    expect(n.rejected.map((r) => [r.code, r.path, r.message])).toEqual(
      [0, 1, 2, 3].map((i) => ['invalid_event', `/batch/${i}`, 'event must be a JSON object']),
    )
    expect(n.rejected[0]!.messageId).toBeUndefined()
    expect(n.quarantined.map((q) => q.raw)).toEqual([null, [1], 'x', 5])
  })

  it('unsupported_type', async () => {
    const n = await run(mk([ev(), ev({ type: 'foo' })]))
    expect(n.rejected).toMatchObject([
      {
        index: 1,
        code: 'unsupported_type',
        message: 'unsupported type foo',
        path: '/batch/1/type',
      },
    ])
  })

  it('missing_identity', async () => {
    const e = ev()
    delete e.anonymousId
    const n = await run(mk([e, ev({ anonymousId: '' })]))
    expect(n.rejected.map((r) => [r.code, r.path])).toEqual([
      ['missing_identity', '/batch/0'],
      ['missing_identity', '/batch/1'],
    ])
  })

  it('empty or numeric id next to a good id is invalid_event', async () => {
    const n = await run(mk([ev({ userId: '' }), ev({ userId: 5 })]))
    expect(n.rejected.map((r) => [r.code, r.path])).toEqual([
      ['invalid_event', '/batch/0/userId'],
      ['invalid_event', '/batch/1/userId'],
    ])
  })

  it('reserved_event_name', async () => {
    const n = await run(mk([ev({ event: '$custom' })]))
    expect(n.rejected).toMatchObject([
      {
        code: 'reserved_event_name',
        message: 'event names starting with $ are reserved',
        path: '/batch/0/event',
      },
    ])
  })

  it('timestamp_out_of_range at 32 days', async () => {
    const ts = new Date(RECEIVED.getTime() - 32 * 86_400_000).toISOString()
    const n = await run(mk([ev({ timestamp: ts })]))
    expect(n.rejected).toMatchObject([
      {
        code: 'timestamp_out_of_range',
        message: `event time ${ts} is more than 31 days before receipt; use /v1/import`,
        path: '/batch/0/timestamp',
      },
    ])
    expect(n.quarantined).toHaveLength(1)
  })

  it('invalid_event: bad event context type attributed to the event', async () => {
    const n = await run(mk([ev({ context: { session: { id: 5 } } })]))
    expect(n.rejected).toMatchObject([
      { code: 'invalid_event', path: '/batch/0/context/session/id' },
    ])
  })

  it('invalid_event: bad batch-level context attributed to the body', async () => {
    const n = await run(mk([ev()], { context: { sampling: { rate: 5 } } }))
    expect(n.rejected).toMatchObject([{ code: 'invalid_event', path: '/context/sampling/rate' }])
    // an event that overrides the key is judged on its own value
    const m = await run(
      mk([ev({ context: { sampling: { rate: 0.5 } } })], { context: { sampling: { rate: 5 } } }),
    )
    expect(m.rejected).toEqual([])
    expect(m.rows[0]!.enriched.sampleRate).toBe(0.5)
  })

  it('non-object item.context is invalid_event at /batch/i/context', async () => {
    const n = await run(mk([ev({ context: 'x' })], { context: { locale: 'en' } }))
    expect(n.rejected).toMatchObject([{ code: 'invalid_event', path: '/batch/0/context' }])
  })

  it('non-object batch context is ignored', async () => {
    const n = await run(mk([ev()], { context: 'nope' }))
    expect(n.rows).toHaveLength(1)
    expect(n.rows[0]!.ingest.flags).not.toContain('batch_context_merged')
  })

  it('bad messageId is not replaced', async () => {
    const n = await run(
      mk([ev({ messageId: 5 }), ev({ messageId: '' }), ev({ messageId: 'x'.repeat(129) })]),
    )
    expect(n.rejected.map((r) => [r.code, r.path])).toEqual([
      ['invalid_event', '/batch/0/messageId'],
      ['invalid_event', '/batch/1/messageId'],
      ['invalid_event', '/batch/2/messageId'],
    ])
    expect(n.rejected[0]!.messageId).toBeUndefined()
    expect(n.rejected[1]!.messageId).toBe('')
  })

  it('impossible dates are invalid_event, not exceptions', async () => {
    const n = await run(
      mk([ev({ timestamp: '2026-02-31T00:00:00Z' }), ev({ sentAt: '2026-02-31T00:00:00Z' })]),
    )
    expect(n.rejected.map((r) => [r.code, r.path])).toEqual([
      ['invalid_event', '/batch/0/timestamp'],
      ['invalid_event', '/batch/1/sentAt'],
    ])
  })
})

describe('consent', () => {
  it('analytics:false is dropped and counted, nothing stored', async () => {
    const denied = ev({
      messageId: 'dn',
      context: { consent: { categoryPreferences: { analytics: false } } },
    })
    const n = await run(
      mk([
        denied,
        ev({
          messageId: 'ok',
          context: { consent: { categoryPreferences: { marketing: false } } },
        }),
      ]),
    )
    expect(n.consentDropped).toBe(1)
    expect(n.rows.map((r) => r.messageId)).toEqual(['ok'])
    expect(n.quarantined).toEqual([])
    expect(n.rejected).toEqual([
      {
        index: 0,
        messageId: 'dn',
        code: 'consent_denied',
        message: 'analytics consent denied',
        path: '/batch/0/context/consent',
      },
    ])
  })

  it('batch-level consent applies too', async () => {
    const n = await run(
      mk([ev()], { context: { consent: { categoryPreferences: { analytics: false } } } }),
    )
    expect(n.consentDropped).toBe(1)
    expect(n.rows).toEqual([])
  })
})

describe('messageId', () => {
  it('derivation example', async () => {
    const item = { type: 'track', event: 'x', anonymousId: 'a', timestamp: '2026-12-08T00:00:00Z' }
    expect(stableStringify(item)).toBe(
      '{"anonymousId":"a","event":"x","timestamp":"2026-12-08T00:00:00Z","type":"track"}',
    )
    expect(await deriveMessageId(item)).toBe('drv_a82da58c86ebf3fe2d9afda3f17d019d')
  })

  it('missing messageId is derived, flagged, and stable across calls and batch contexts', async () => {
    const e = ev()
    delete e.messageId
    const a = await run(mk([e], { context: { locale: 'en' } }))
    const b = await run(mk([clone(e)]))
    expect(a.rows[0]!.messageId).toMatch(/^drv_[0-9a-f]{32}$/)
    expect(a.rows[0]!.ingest.flags).toContain('message_id_derived')
    expect(b.rows[0]!.messageId).toBe(a.rows[0]!.messageId)
    expect(b.allMessageIds).toEqual(a.allMessageIds)
    expect(valid(a.rows[0])).toEqual({ ok: true })
  })

  it('allMessageIds covers every item', async () => {
    const denied = ev({
      messageId: 'dn',
      context: { consent: { categoryPreferences: { analytics: false } } },
    })
    const batch = [
      ev(),
      ev({ type: 'foo', messageId: 'bad' }),
      denied,
      'str',
      null,
      ev({ messageId: 7 }),
    ]
    const n = await run(mk(batch))
    expect(n.allMessageIds).toHaveLength(batch.length)
    expect(n.allMessageIds.slice(0, 3)).toEqual(['m1', 'bad', 'dn'])
    expect(n.allMessageIds[3]).toMatch(/^drv_/)
    expect(n.allMessageIds[5]).toMatch(/^drv_/)
    expect(n.rows.length + n.quarantined.length + n.consentDropped).toBe(batch.length)
  })
})

describe('time', () => {
  it('2 h in the future is clamped to receipt + 1 h', async () => {
    const ts = new Date(RECEIVED.getTime() + 2 * 3_600_000).toISOString()
    const n = await run(mk([ev({ timestamp: ts })]))
    const row = n.rows[0]!
    expect(row.timestamp).toBe(new Date(RECEIVED.getTime() + 3_600_000).toISOString())
    expect(row.ingest.flags).toContain('future_timestamp_clamped')
    expect(row.ingest.skewMs).toBe(Date.parse(row.timestamp) - Date.parse(row.originalTimestamp))
  })

  it('30 days old is accepted with late_arrival; 25 h late; 23 h not', async () => {
    const ago = (ms: number) => new Date(RECEIVED.getTime() - ms).toISOString()
    const n = await run(
      mk([
        ev({ timestamp: ago(30 * 86_400_000) }),
        ev({ timestamp: ago(25 * 3_600_000) }),
        ev({ timestamp: ago(23 * 3_600_000) }),
      ]),
    )
    expect(n.rows.map((r) => r.ingest.flags.includes('late_arrival'))).toEqual([true, true, false])
  })

  it('no sentAt anywhere: no correction', async () => {
    const n = await run(mk([ev()]))
    const row = n.rows[0]!
    expect(row.sentAt).toBe(RECEIVED.toISOString())
    expect(row.ingest.skewMs).toBe(0)
    expect(row.ingest.flags).not.toContain('clock_skew_corrected')
    expect(row.timestamp).toBe(row.originalTimestamp)
  })

  it('invalid batch sentAt is ignored; per-event sentAt wins', async () => {
    const a = await run(mk([ev()], { sentAt: 'garbage' }))
    expect(a.rows[0]!.ingest.skewMs).toBe(0)
    const sent = new Date(RECEIVED.getTime() + 5000).toISOString()
    const b = await run(
      mk([ev({ sentAt: sent })], { sentAt: new Date(RECEIVED.getTime() + 9000).toISOString() }),
    )
    expect(b.rows[0]!.ingest.skewMs).toBe(-5000)
  })

  it('offsets are converted to UTC', async () => {
    const n = await run(mk([ev({ timestamp: '2026-12-08T17:04:00.000+02:00' })]))
    expect(n.rows[0]!.originalTimestamp).toBe('2026-12-08T15:04:00.000Z')
  })
})

describe('ip and geo', () => {
  it('context.ip is removed from row and quarantine, geo is XX', async () => {
    const good = ev({ context: { ip: '203.0.113.9' } })
    const bad = ev({ messageId: 'm2', type: 'foo', context: { ip: '203.0.113.9', locale: 'en' } })
    const n = await run(mk([good, bad]), { country: 'US', isEUCountry: '0' } as never)
    const row = n.rows[0]!
    expect(row.context).not.toHaveProperty('ip')
    expect(row.ingest.ip).toBeNull()
    expect(row.ingest.geo).toEqual({ country: 'XX' })
    expect(row.ingest.flags).toEqual(expect.arrayContaining(['ip_dropped', 'geo_unavailable']))
    expect(JSON.stringify(n.quarantined)).not.toContain('203.0.113.9')
    expect(n.quarantined[0]!.raw).toMatchObject({ context: { locale: 'en' } })
    expect(JSON.stringify(row)).not.toContain('203.0.113.9')
    // the caller's object is untouched
    expect((bad.context as Json).ip).toBe('203.0.113.9')
  })

  it('no cf and no ip: XX + geo_unavailable only', async () => {
    const n = await run(mk([ev()]))
    expect(n.rows[0]!.ingest.geo).toEqual({ country: 'XX' })
    expect(n.rows[0]!.ingest.flags).toEqual(['geo_unavailable'])
  })

  it('Tor and bad country codes become XX', async () => {
    const n = await run(mk([ev()]), { country: 'T1', city: '', asn: 1 } as never)
    expect(n.rows[0]!.ingest.geo).toEqual({ country: 'XX', asn: 1, isEU: false })
  })
})

describe('enriched', () => {
  it('page call with nothing is (direct); bot UA is flagged but stored', async () => {
    const n = await run(
      mk([ev({ type: 'page', event: undefined, context: { userAgent: 'curl/8.4.0' } })]),
    )
    const row = n.rows[0]!
    expect(row.enriched.page).toEqual({ referrerDomain: '(direct)' })
    expect(row.enriched.campaign).toEqual({})
    expect(row.ingest.flags).toContain('bot_suspected')
    expect(row.enriched.ua).toEqual({ deviceType: 'bot', isBot: true })
  })

  it('utm params come from the page url when no context.campaign', async () => {
    const n = await run(
      mk([
        ev({
          type: 'page',
          properties: {
            url: 'https://x.example/p?utm_source=a&utm_campaign=b&utm_term=t',
            referrer: 'https://www.bing.com/search',
          },
        }),
      ]),
    )
    expect(n.rows[0]!.enriched.campaign).toEqual({ source: 'a', name: 'b', term: 't' })
    expect(n.rows[0]!.enriched.page).toEqual({
      host: 'x.example',
      path: '/p',
      referrerDomain: 'bing.com',
    })
  })

  it('group types and context.groupId', async () => {
    const n = await run(
      mk([
        ev({ type: 'group', event: undefined, groupId: 'g1', groupType: 'team' }),
        ev({ messageId: 'm2', context: { groupId: 'acct' } }),
      ]),
    )
    expect(n.rows[0]!.groupType).toBe('team')
    expect(n.rows[0]!.enriched.groups).toEqual({ team: 'g1' })
    expect(n.rows[1]!.enriched.groups).toEqual({ company: 'acct' })
  })

  it('unknown top-level keys are dropped; unknown context keys kept', async () => {
    const n = await run(mk([ev({ extra: 1, context: { custom: { a: 1 } } })]))
    expect(n.rows[0]).not.toHaveProperty('extra')
    expect(n.rows[0]!.context).toEqual({ custom: { a: 1 } })
  })
})

describe('logSummary', () => {
  it('counts', async () => {
    const n = await run(mk([ev(), ev({ type: 'foo' }), ev({ type: 'bar' })]))
    expect(logSummary(n)).toEqual({
      accepted: 1,
      rejected: 2,
      consentDropped: 0,
      rejectCodes: { unsupported_type: 2 },
    })
  })
})

describe('CPU', () => {
  it('100 events normalise in < 5 ms per batch', async () => {
    const batch = fixture100 as unknown[]
    expect(batch).toHaveLength(100)
    const input = inputFor({ ...wire01, batch }, stored01)
    const cf = cfFor(stored01)
    await run(input, cf) // warm-up
    const iterations = 50
    const t0 = performance.now()
    for (let i = 0; i < iterations; i++) await run(input, cf)
    const per = (performance.now() - t0) / iterations
    // T10.md:201 sets < 5 ms on a dev laptop. Shared CI runners measured 14 ms (2026-12-10),
    // so CI only guards against large regressions; the real budget is measured on preview (T11 §7).
    expect(per).toBeLessThan((env as { TEST_CI?: string }).TEST_CI ? 40 : 5)
  })
})

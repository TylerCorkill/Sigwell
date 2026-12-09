// Proves the compiled validators and the emitted JSON agree with the pre-port
// schemas (frozen in test/fixtures/legacy-schema): for every corpus item,
// legacy ajv === new ajv === our compiled validator + extras.
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  checkAeDatapoint,
  checkArchiveManifest,
  checkBatchResponse,
  checkDeletionRequest,
  checkLiveClientMessage,
  checkLiveServerMessage,
  checkQuarantinedEvent,
} from '../generated/validators'
import { validateBatchRequest, validateStoredEvent, validateWireEvent } from '../src'
import { hasIdentity, propertyNamesOk } from '../src/checks'
import { isDateTime } from '../src/formats'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (p: string) => JSON.parse(readFileSync(join(root, p), 'utf8'))
const jsonFiles = (d: string) =>
  readdirSync(join(root, d))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => `${d}/${f}`)

function makeAjv(dir: string) {
  const ajv = new Ajv2020({ allErrors: true, strict: false })
  addFormats(ajv)
  for (const f of jsonFiles(dir)) ajv.addSchema(readJson(f))
  return ajv
}
const legacy = makeAjv('test/fixtures/legacy-schema')
const emitted = makeAjv('schema')
const id = (name: string) => `https://spec.analytics.local/${name}`
const derived = (def: string) => id(`derived.schema.json#/$defs/${def}`)

type Case = {
  label: string
  schemaId: string
  data: unknown
  ours: (v: unknown) => boolean
  /** Expected outcome; omitted for corpus items where only agreement matters. */
  expect?: boolean
}

const wire = (v: unknown) => validateWireEvent(v).ok
const batch = (v: unknown) => validateBatchRequest(v).ok
const stored = (v: unknown) => validateStoredEvent(v).ok

const cases: Case[] = []

// ---- corpus (same mapping as scripts/validate.mjs) ----
for (const f of jsonFiles('examples/wire')) {
  const body = readJson(f)
  cases.push({
    label: `${f} body`,
    schemaId: id('batch-request.schema.json'),
    data: body,
    ours: batch,
    expect: true,
  })
  body.batch.forEach((ev: unknown, i: number) => {
    const intentionalReject = f.endsWith('01-web-batch.json') && i === 5
    cases.push({
      label: `${f} batch[${i}]`,
      schemaId: id('wire-event.schema.json'),
      data: ev,
      ours: wire,
      expect: !intentionalReject,
    })
  })
}
for (const f of jsonFiles('examples/responses')) {
  cases.push({
    label: f,
    schemaId: id('batch-response.schema.json'),
    data: readJson(f).body,
    ours: checkBatchResponse,
    expect: true,
  })
}
for (const f of jsonFiles('examples/stored')) {
  cases.push({
    label: f,
    schemaId: id('stored-event.schema.json'),
    data: readJson(f),
    ours: stored,
    expect: true,
  })
}
const derivedOne = (file: string, def: string, ours: (v: unknown) => boolean) =>
  cases.push({
    label: `examples/derived/${file}`,
    schemaId: derived(def),
    data: readJson(`examples/derived/${file}`),
    ours,
    expect: true,
  })
derivedOne('quarantined-event.json', 'quarantinedEvent', checkQuarantinedEvent)
derivedOne('archive-manifest.json', 'archiveManifest', checkArchiveManifest)
derivedOne('ae-datapoint.json', 'aeDataPoint', checkAeDatapoint)
derivedOne('deletion-request.json', 'deletionRequest', checkDeletionRequest)
const live = readJson('examples/derived/live-messages.json')
live.client.forEach((m: unknown, i: number) =>
  cases.push({
    label: `live client[${i}]`,
    schemaId: derived('liveClientMessage'),
    data: m,
    ours: checkLiveClientMessage,
    expect: true,
  }),
)
live.server.forEach((m: unknown, i: number) =>
  cases.push({
    label: `live server[${i}]`,
    schemaId: derived('liveServerMessage'),
    data: m,
    ours: checkLiveServerMessage,
    expect: true,
  }),
)

// ---- negative and positive edge cases ----
const goodEvent = {
  type: 'track',
  messageId: 'm1',
  timestamp: '2026-12-08T15:04:05Z',
  anonymousId: 'a1',
  event: 'signed_up',
}
const ev = (patch: Record<string, unknown>, drop: string[] = []) => {
  const o: Record<string, unknown> = { ...goodEvent, ...patch }
  for (const k of drop) delete o[k]
  return o
}
const wireCase = (label: string, data: unknown, expectOk: boolean) =>
  cases.push({
    label: `wire: ${label}`,
    schemaId: id('wire-event.schema.json'),
    data,
    ours: wire,
    expect: expectOk,
  })

wireCase('baseline is valid', goodEvent, true)
wireCase('no anonymousId/userId', ev({}, ['anonymousId']), false)
wireCase('track without event', ev({}, ['event']), false)
wireCase('group without groupId', ev({ type: 'group' }, ['event']), false)
wireCase('alias without previousId', ev({ type: 'alias', userId: 'u1' }, ['event']), false)
wireCase('alias without userId', ev({ type: 'alias', previousId: 'p1' }, ['event']), false)
wireCase('type pageview', ev({ type: 'pageview' }), false)
wireCase('messageId of 129 chars', ev({ messageId: 'x'.repeat(129) }), false)
wireCase('timestamp month 13', ev({ timestamp: '2026-13-01T00:00:00Z' }), false)
wireCase('timestamp "yesterday"', ev({ timestamp: 'yesterday' }), false)
wireCase('properties with empty-string key', ev({ properties: { '': 1 } }), false)
wireCase('properties with 256-char key', ev({ properties: { ['k'.repeat(256)]: 1 } }), false)
wireCase(
  'traits with empty-string key',
  ev({ type: 'identify', userId: 'u1', traits: { '': 1 } }, ['event']),
  false,
)
wireCase(
  'context.groups with 6 keys',
  ev({ context: { groups: { a: '1', b: '1', c: '1', d: '1', e: '1', f: '1' } } }),
  false,
)
wireCase('context.sampling.rate 0', ev({ context: { sampling: { rate: 0 } } }), false)
wireCase(
  'groupType "Company"',
  ev({ type: 'group', groupId: 'g1', groupType: 'Company' }, ['event']),
  false,
)
wireCase('context.session without id', ev({ context: { session: { start: true } } }), false)
wireCase('context with unknown key', ev({ context: { foo: 1 } }), true)
wireCase('timestamp with +01:00 offset', ev({ timestamp: '2026-12-08T16:04:05.257+01:00' }), true)
wireCase('context.sampling.rate 1', ev({ context: { sampling: { rate: 1 } } }), true)
wireCase('userId only', ev({ userId: 'u1' }, ['anonymousId']), true)
wireCase('identify with traits', ev({ type: 'identify', traits: { plan: 'pro' } }, ['event']), true)

const goodBatch = { batch: [goodEvent], sentAt: '2026-12-08T15:04:06Z' }
const batchCase = (label: string, data: unknown, expectOk: boolean) =>
  cases.push({
    label: `batch: ${label}`,
    schemaId: id('batch-request.schema.json'),
    data,
    ours: batch,
    expect: expectOk,
  })
batchCase('baseline is valid', goodBatch, true)
batchCase('batch []', { ...goodBatch, batch: [] }, false)
batchCase('writeKey "abc"', { ...goodBatch, writeKey: 'abc' }, false)
batchCase('writeKey valid', { ...goodBatch, writeKey: 'wk_live_' + 'a'.repeat(20) }, true)
batchCase(
  'one identity-less item still passes (envelope only)',
  { ...goodBatch, batch: [ev({}, ['anonymousId'])] },
  true,
)
batchCase('missing sentAt', { batch: [goodEvent] }, false)

const goodStored = readJson('examples/stored/02-track.json')
const storedCase = (label: string, data: unknown, expectOk: boolean) =>
  cases.push({
    label: `stored: ${label}`,
    schemaId: id('stored-event.schema.json'),
    data,
    ours: stored,
    expect: expectOk,
  })
storedCase('projectId "42"', { ...goodStored, projectId: '42' }, false)
storedCase('environment "prod"', { ...goodStored, environment: 'prod' }, false)
storedCase('schemaVersion 2', { ...goodStored, schemaVersion: 2 }, false)
storedCase('properties with empty-string key', { ...goodStored, properties: { '': 1 } }, false)
storedCase(
  'ingest.flags not unique',
  { ...goodStored, ingest: { ...goodStored.ingest, flags: ['a', 'a'] } },
  false,
)
storedCase(
  'enriched.ua.deviceType unknown',
  { ...goodStored, enriched: { version: 1, ua: { deviceType: 'fridge' } } },
  false,
)

cases.push({
  label: 'live client: channel event:x:5s',
  schemaId: derived('liveClientMessage'),
  data: { v: 1, type: 'subscribe', channels: ['event:x:5s'] },
  ours: checkLiveClientMessage,
  expect: false,
})
cases.push({
  label: 'live client: channel all:10s',
  schemaId: derived('liveClientMessage'),
  data: { v: 1, type: 'subscribe', channels: ['all:10s', 'stream', 'event:signed_up:1s'] },
  ours: checkLiveClientMessage,
  expect: true,
})

describe('parity: legacy ajv === emitted ajv === compiled validators', () => {
  it.each(cases)('$label', ({ schemaId, data, ours, expect: want }) => {
    const l = legacy.getSchema(schemaId)
    const n = emitted.getSchema(schemaId)
    expect(l, `legacy schema ${schemaId}`).toBeTruthy()
    expect(n, `emitted schema ${schemaId}`).toBeTruthy()
    const legacyOk = l!(data) as boolean
    const newOk = n!(data) as boolean
    const oursOk = ours(data)
    expect({ legacyOk, newOk, oursOk }).toEqual({ legacyOk, newOk: legacyOk, oursOk: legacyOk })
    if (want !== undefined) expect(legacyOk).toBe(want)
  })
})

describe('validate* helpers', () => {
  it('reports a missing identity with an empty path', () => {
    expect(validateWireEvent(ev({}, ['anonymousId']))).toEqual({
      ok: false,
      path: '',
      message: 'anonymousId or userId is required',
    })
    expect(validateWireEvent(goodEvent)).toEqual({ ok: true })
  })
  it('returns paths relative to the value, pointing at the field', () => {
    const r = validateWireEvent(ev({ context: { session: { id: '' } } }))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.path).toBe('/context/session/id')
  })
  it('points at the offending property name', () => {
    const r = validateWireEvent(ev({ properties: { ok: 1, '': 2 } }))
    expect(r).toMatchObject({ ok: false, path: '/properties/' })
  })
  it('points at /type for unknown call types', () => {
    expect(validateWireEvent(ev({ type: 'pageview' }))).toMatchObject({ ok: false, path: '/type' })
    expect(validateWireEvent('nope')).toMatchObject({ ok: false, path: '' })
  })
})

describe('checks', () => {
  it('hasIdentity: key presence', () => {
    expect(hasIdentity({})).toBe(false)
    expect(hasIdentity({ userId: 'u' })).toBe(true)
    expect(hasIdentity({ anonymousId: '' })).toBe(true)
  })
  it('propertyNamesOk escapes JSON Pointer characters', () => {
    expect(propertyNamesOk({ a: 1 }, '/properties')).toBeNull()
    expect(propertyNamesOk({ '': 1 }, '/properties')).toEqual({ path: '/properties/' })
    expect(propertyNamesOk({ ['a/b~'.repeat(80)]: 1 }, '/traits')?.path).toContain('~1')
  })
  it('isDateTime: RFC 3339', () => {
    expect(isDateTime('2026-12-08T15:04:05Z')).toBe(true)
    expect(isDateTime('2026-12-08t15:04:05.123456-07:00')).toBe(true)
    expect(isDateTime('2026-12-08T23:59:60Z')).toBe(true)
    expect(isDateTime('2026-12-08')).toBe(false)
    expect(isDateTime('2026-12-08T15:04:05')).toBe(false)
    expect(isDateTime('2026-00-08T15:04:05Z')).toBe(false)
    expect(isDateTime('2026-12-32T15:04:05Z')).toBe(false)
    expect(isDateTime('2026-12-08T24:04:05Z')).toBe(false)
  })
})

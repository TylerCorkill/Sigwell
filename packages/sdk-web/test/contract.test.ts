/* eslint-disable @typescript-eslint/no-explicit-any */
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { readdirSync } from 'node:fs'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Analytics } from '../src/index'
import { boot, mockFetch, newKey, specFile, type Sent } from './helpers'

const ajv = new Ajv2020({ allErrors: true, strict: false })
addFormats(ajv)
const files = readdirSync(process.cwd() + '/../spec/schema').filter((f) =>
  f.endsWith('.schema.json'),
)
for (const f of files) ajv.addSchema(JSON.parse(specFile('schema/' + f)))
const S = (id: string) => ajv.getSchema(`https://spec.analytics.local/${id}.schema.json`)!

function validate(body: unknown) {
  const req = S('batch-request')
  const ev = S('wire-event')
  expect(req(body), JSON.stringify(req.errors)).toBe(true)
  for (const e of (body as { batch: unknown[] }).batch) {
    expect(ev(e), JSON.stringify([e, ev.errors])).toBe(true)
  }
}

function script(a: Analytics) {
  a.page('Pricing')
  a.track('signed_up', { method: 'github' })
  a.identify('usr_8812', { plan: 'free' })
  a.group('acct_4471', { name: 'Acme' })
  a.track('project_created', { template: 'web' })
  a.alias('usr_9000')
  a.page()
}

describe('wire contract', () => {
  it('loads all six schema files', () => {
    expect(files).toHaveLength(6)
  })

  it('every request body and event validates against the spec schemas', async () => {
    history.replaceState(null, '', '/pricing?utm_source=google&utm_medium=cpc')
    onTestFinished(() => history.replaceState(null, '', '/'))
    const net = mockFetch()
    const a = boot()
    script(a)
    await a.flush()
    expect(net.sent).toHaveLength(1)
    expect(net.sent[0].body.batch).toHaveLength(7)
    for (const s of net.sent) validate(s.body)
  })

  it('beacon bodies validate and contain writeKey', () => {
    const bodies: string[] = []
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      writable: true,
      value: (_u: string, b: string) => (bodies.push(b), true),
    })
    onTestFinished(() => void delete (navigator as any).sendBeacon)
    const key = newKey()
    const a = Analytics.load({ writeKey: key, host: 'https://ingest.test' })
    script(a)
    window.dispatchEvent(new Event('pagehide'))
    a.destroy()
    expect(bodies).toHaveLength(1)
    const body = JSON.parse(bodies[0])
    expect(body.writeKey).toBe(key)
    validate(body)
  })

  it('matches the shape of examples/wire/01-web-batch.json', async () => {
    const example = JSON.parse(specFile('examples/wire/01-web-batch.json'))
    const net = mockFetch()
    const a = boot()
    a.page('Pricing')
    await a.flush()
    const sent: Sent = net.sent[0]
    expect(Object.keys(sent.body).sort()).toEqual(['attempt', 'batch', 'context', 'sentAt'].sort())
    expect(Object.keys(sent.body.context).sort()).toEqual(Object.keys(example.context).sort())
    expect(Object.keys(sent.body.batch[0]).sort()).toEqual(Object.keys(example.batch[0]).sort())
    vi.restoreAllMocks()
  })
})

// Validates every example against its schema, plus cross-checks the schemas
// can't express: wire event -> stored row consistency (ids, skew math, batch keys).
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'))
const ls = (d) =>
  readdirSync(join(root, d))
    .filter((f) => f.endsWith('.json'))
    .map((f) => join(d, f))

const ajv = new Ajv2020({ allErrors: true, strict: false })
addFormats(ajv)
for (const f of ls('schema')) ajv.addSchema(read(f))
const S = (id) => `https://spec.analytics.local/${id}`

let failures = 0
const check = (label, schemaRef, data) => {
  const v = ajv.getSchema(S(schemaRef))
  if (!v) throw new Error(`no schema ${schemaRef}`)
  if (v(data)) {
    console.log(`  ok   ${label}`)
    return
  }
  failures++
  console.log(`  FAIL ${label}`)
  for (const e of v.errors)
    console.log(`       ${e.instancePath || '/'} ${e.message} ${JSON.stringify(e.params)}`)
}
const assert = (cond, label) => {
  if (cond) console.log(`  ok   ${label}`)
  else {
    failures++
    console.log(`  FAIL ${label}`)
  }
}

console.log('wire batches')
const wire = {}
for (const f of ls('examples/wire')) {
  const body = read(f)
  wire[f] = body
  check(f, 'batch-request.schema.json', body)
  body.batch.forEach((ev, i) => {
    const expectBad = f.endsWith('01-web-batch.json') && i === 5
    const ok = ajv.getSchema(S('wire-event.schema.json'))(ev)
    assert(
      ok !== expectBad,
      `${f} [${i}] ${ev.type}${ev.event ? ' ' + ev.event : ''}${expectBad ? ' (expected reject)' : ''}`,
    )
  })
}

console.log('responses')
for (const f of ls('examples/responses')) check(f, 'batch-response.schema.json', read(f).body)

console.log('stored rows')
const batchKey = (ids) =>
  'sha256:' +
  createHash('sha256')
    .update([...ids].sort().join('\n'))
    .digest('hex')
const allWire = Object.values(wire).flatMap((b) => b.batch.map((ev) => ({ ev, b })))
for (const f of ls('examples/stored')) {
  const row = read(f)
  check(f, 'stored-event.schema.json', row)
  const src = allWire.find((w) => w.ev.messageId === row.messageId)
  assert(!!src, `${f} has a wire source`)
  if (!src) continue
  const { ev, b } = src
  assert(
    row.originalTimestamp === new Date(ev.timestamp).toISOString(),
    `${f} originalTimestamp = wire timestamp`,
  )
  const expectSkew =
    row.ingest.endpoint === 'import'
      ? 0
      : Date.parse(row.receivedAt) - Date.parse(ev.sentAt ?? b.sentAt)
  assert(row.ingest.skewMs === expectSkew, `${f} skewMs = receivedAt - sentAt (${expectSkew})`)
  assert(
    Date.parse(row.timestamp) - Date.parse(row.originalTimestamp) === row.ingest.skewMs,
    `${f} timestamp = original + skew`,
  )
  assert(
    row.ingest.batchKey === batchKey(b.batch.map((e) => e.messageId)),
    `${f} batchKey = sha256(sorted messageIds)`,
  )
  const expectEvent = ev.type === 'track' ? ev.event : '$' + ev.type
  assert(row.event === expectEvent, `${f} event = ${expectEvent}`)
}

console.log('derived')
check(
  'quarantined-event.json',
  'derived.schema.json#/$defs/quarantinedEvent',
  read('examples/derived/quarantined-event.json'),
)
check(
  'archive-manifest.json',
  'derived.schema.json#/$defs/archiveManifest',
  read('examples/derived/archive-manifest.json'),
)
const ae = read('examples/derived/ae-datapoint.json')
check('ae-datapoint.json', 'derived.schema.json#/$defs/aeDataPoint', ae)
const signedUp = read('examples/stored/02-track.json')
assert(ae.doubles[0] === Date.parse(signedUp.timestamp), 'ae double1 = stored event time (ms)')
assert(ae.blobs[0] === signedUp.event, 'ae blob1 = event')
const live = read('examples/derived/live-messages.json')
live.client.forEach((m, i) =>
  check(`live client[${i}] ${m.type}`, 'derived.schema.json#/$defs/liveClientMessage', m),
)
live.server.forEach((m, i) =>
  check(`live server[${i}] ${m.type}`, 'derived.schema.json#/$defs/liveServerMessage', m),
)
check(
  'deletion-request.json',
  'derived.schema.json#/$defs/deletionRequest',
  read('examples/derived/deletion-request.json'),
)

console.log(failures ? `\n${failures} failure(s)` : '\nall examples valid')
process.exit(failures ? 1 : 0)

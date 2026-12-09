#!/usr/bin/env node
// Send synthetic batches to a collector, for the CPU budget measurement (T11, doc 00 s10 item 3).
//   PULSE_WRITE_KEY=wk_... PULSE_INGEST_URL=https://ingest-preview.example.com \
//     node scripts/send-test-batches.mjs --size 20 --count 200
// Sends sequentially and prints the status counts. Read per-invocation CPU time from
// `wrangler tail --env preview --format json` (cpuTime) while this runs.
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { size: { type: 'string' }, count: { type: 'string' } } })
const size = Number(values.size ?? 20)
const count = Number(values.count ?? 200)
const key = process.env.PULSE_WRITE_KEY
const base = process.env.PULSE_INGEST_URL
if (!key || !base || !(size > 0) || !(count > 0)) {
  console.error('set PULSE_WRITE_KEY and PULSE_INGEST_URL; use --size N --count M')
  process.exit(2)
}

const wire = JSON.parse(
  readFileSync(
    new URL('../packages/spec/examples/wire/01-web-batch.json', import.meta.url),
    'utf8',
  ),
)
const items = wire.batch.slice(0, 5)
const auth = 'Basic ' + Buffer.from(`${key}:`).toString('base64')
const counts = {}

for (let b = 0; b < count; b++) {
  const now = new Date().toISOString()
  const batch = Array.from({ length: size }, (_, i) => ({
    ...structuredClone(items[i % items.length]),
    messageId: randomUUID(),
    timestamp: now,
  }))
  const body = JSON.stringify({ sentAt: now, context: wire.context, batch })
  const res = await fetch(`${base}/v1/batch`, {
    method: 'POST',
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body,
  })
  await res.arrayBuffer()
  counts[res.status] = (counts[res.status] ?? 0) + 1
}
console.log(JSON.stringify({ size, count, statuses: counts }))

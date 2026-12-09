// Spike measurement (T16): heap held while building a part the way the alarm does (decode one batch of
// 20 rows, add to PartBuilder), to size PART_MAX_EVENTS against the 128 MB isolate limit.
// Needs `NODE_OPTIONS=--expose-gc`; skipped unless BENCH=1 (BENCH_OUT=file collects the lines).
import { appendFileSync } from 'node:fs'
import { describe, it } from 'vitest'
import { PartBuilder } from '../src/live/archive/encode'
import { syntheticRows } from '../spike/synthetic-rows'

const mb = (n: number) => Math.round(n / 1e5) / 10

describe.skipIf(!process.env.BENCH)('part memory (Node, V8)', () => {
  it.each([10_000, 25_000, 50_000, 100_000])(
    '%i rows',
    (n) => {
      const gc = globalThis.gc
      // Pre-render the NDJSON batches (stands in for gunzipped batch text); not counted.
      const rows = syntheticRows(n)
      const batches: string[] = []
      for (let i = 0; i < n; i += 20) {
        batches.push(
          rows
            .slice(i, i + 20)
            .map((r) => JSON.stringify(r))
            .join('\n'),
        )
      }
      rows.length = 0
      gc?.()
      const base = process.memoryUsage().heapUsed
      const builder = new PartBuilder()
      for (const text of batches) {
        for (const line of text.split('\n')) builder.add(JSON.parse(line) as unknown)
      }
      gc?.()
      const held = process.memoryUsage().heapUsed
      const t = performance.now()
      const out = builder.finish()
      const ms = performance.now() - t
      const after = process.memoryUsage().heapUsed
      const line = JSON.stringify({
        rows: n,
        heldByBuilderMB: mb(held - base),
        heapAfterFinishMB: mb(after - base),
        finishMs: Math.round(ms),
        parquetBytes: out.bytes.byteLength,
      })
      if (process.env.BENCH_OUT) appendFileSync(process.env.BENCH_OUT, line + '\n')
    },
    300_000,
  )
})

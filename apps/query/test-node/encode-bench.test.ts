// Spike measurement (T16). Skipped unless BENCH=1:  BENCH=1 pnpm --filter @analytics/query test:node
import { appendFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { describe, it } from 'vitest'
import { encodeParquet } from '../src/live/archive/encode'
import { syntheticRows } from '../spike/synthetic-rows'

describe.skipIf(!process.env.BENCH)('encodeParquet bench (Node, V8)', () => {
  it.each([10_000, 50_000, 100_000])(
    '%i rows',
    (n) => {
      const rows = syntheticRows(n)
      const ndjson = rows.map((r) => JSON.stringify(r)).join('\n')
      if (globalThis.gc) globalThis.gc()
      const heap0 = process.memoryUsage().heapUsed
      const runs: number[] = []
      let bytes = 0
      for (let i = 0; i < 3; i++) {
        const t = performance.now()
        const out = encodeParquet(rows)
        runs.push(performance.now() - t)
        bytes = out.bytes.byteLength
      }
      const rss = process.memoryUsage()
      const line = JSON.stringify({
        rows: n,
        encodeMs: runs.map((x) => Math.round(x)),
        parquetBytes: bytes,
        ndjsonBytes: ndjson.length,
        ndjsonGzBytes: gzipSync(ndjson).byteLength,
        heapMB: Math.round((rss.heapUsed - heap0) / 1e6),
        rssMB: Math.round(rss.rss / 1e6),
      })
      console.log(line)
      if (process.env.BENCH_OUT) appendFileSync(process.env.BENCH_OUT, line + '\n')
    },
    300_000,
  )
})

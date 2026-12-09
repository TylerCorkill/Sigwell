// T16 spike worker: time encodeParquet inside workerd. `GET /?n=20000` builds n synthetic rows, encodes
// them, returns sizes. Wall time is read by the caller (curl %{time_total}); performance.now() does not
// advance during pure CPU in Workers, so it is not used. Run: pnpm --filter @analytics/query spike
import { PartBuilder } from '../src/live/archive/encode'
import { syntheticRows } from './synthetic-rows'

export default {
  async fetch(request: Request): Promise<Response> {
    const q = new URL(request.url).searchParams
    const n = Number(q.get('n') ?? '10000')
    const rows = syntheticRows(n)
    const builder = new PartBuilder()
    for (const r of rows) builder.add(JSON.parse(JSON.stringify(r)) as unknown)
    // ?skip=1 stops before the encode, to time row generation + convert alone.
    if (q.get('skip') === '1') return Response.json({ rows: builder.size })
    const out = builder.finish()
    return Response.json({
      rows: out.stats.events,
      parquetBytes: out.bytes.byteLength,
      magic: new TextDecoder().decode(out.bytes.slice(0, 4)),
    })
  },
} satisfies ExportedHandler

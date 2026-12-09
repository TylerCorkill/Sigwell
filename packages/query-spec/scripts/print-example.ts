// Prints the hour/country example compiled against the preview dataset, for the manual AE check:
//   pnpm --filter @analytics/query-spec exec tsx scripts/print-example.ts prj_<real preview project id> > query.sql
import { compileInsightsAe } from '../src/index'

const projectId = process.argv[2]
if (!projectId) {
  console.error('usage: print-example.ts <projectId>')
  process.exit(1)
}
const { sql } = compileInsightsAe(
  {
    kind: 'insights',
    events: ['signed_up', '$page'],
    aggregation: 'total',
    breakdown: 'country',
    interval: 'hour',
    range: { lastDays: 7 },
  },
  { projectId, dataset: 'pulse_events_preview', nowMs: Date.now() },
)
process.stdout.write(sql)

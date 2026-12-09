# @analytics/query-spec

Typed query spec and the Analytics Engine SQL compiler. Pure TypeScript, no I/O. Shared by the Query Worker (T19), the dashboard and later the DuckDB compilers (T35).

```ts
import { validateInsights, compileInsightsAe, shapeAeResult } from '@analytics/query-spec'

const v = validateInsights(body, Date.now()) // { ok: true, q } | { ok: false, code, message }
if (v.ok) {
  const c = compileInsightsAe(v.q, { projectId, dataset: env.AE_DATASET, nowMs }) // { sql, startMs, endMs, bucketMs }
  // run c.sql against the AE SQL API, then:
  const { timestamps, series, sampled } = shapeAeResult(response.data, c, v.q)
}
```

Error codes: `invalid_query`, `needs_duckdb`, `too_many_buckets` (checks run in that order, first failure wins).

```
src/types.ts        InsightsQuery, FunnelQuery, RetentionQuery, results, QueryMeta ...
src/schema.ts       TypeBox source for the request body (InsightsQuerySchema)
src/validate.ts     validateInsights
src/range.ts        resolveRange, floorBucket (UTC, weeks start Monday)
src/ae/layouts.ts   AE_LAYOUTS derived from @analytics/spec, slotOf(), ACTIVE_LAYOUTS
src/ae/compile.ts   compileInsightsAe
src/ae/escape.ts    sqlString / sqlInt (the only way user data reaches SQL)
src/ae/shape.ts     shapeAeResult (AE rows -> chart series)
generated/validators/  build output, checked in (no eval); `pnpm --filter @analytics/query-spec build`
scripts/print-example.ts  prints the hour/country example for the manual AE check
```

Manual AE check (needs an account):
`pnpm --filter @analytics/query-spec exec tsx scripts/print-example.ts <prj_id> > query.sql`, then POST it to `https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/analytics_engine/sql`.

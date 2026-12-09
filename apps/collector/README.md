# @analytics/collector

Worker `pulse-collector` (`ingest.example.com`): `POST /v1/batch` (T09). `/v1/import` comes with T48.

Pipeline (fixed order, see `src/routes/batch.ts`): Content-Length check, bounded read + gzip + UTF-8 (`src/body.ts`),
JSON parse, write-key resolve (`src/auth/resolve-key.ts`) and 60 s cached D1 lookup (`src/auth/write-key-cache.ts`),
origin allow-list, rate-limit hook (`src/rate-limit.ts`, stub until T13), event-count and per-event size checks,
then `runPipeline` (`src/pipeline.ts`, T11). `createApp({ sinks?, runPipeline?, now? })` takes the sink list (default `[r2Sink, liveDoSink, aeSink]`) or a whole pipeline so tests can inject fakes.

Tests: `pnpm --filter @analytics/collector test` (Vitest + `@cloudflare/vitest-pool-workers`, config in `test/wrangler.toml`).

## Rate limits (T13)

Order inside the pipeline: format check, key cache lookup (per-IP auth guard on a **miss** only), key validity (401), origin (403), per-key limit (429), event-count check. A 401/403 never uses per-key budget.

Per write key (`INGEST_RL_*` bindings, one per tier, numbers in `src/limits.ts`; `test/wrangler-limits.test.ts` fails if `wrangler.toml` drifts):

| Tier (`projects.ingest_rate_tier`) | Limit              | about | Use                                      |
| ---------------------------------- | ------------------ | ----- | ---------------------------------------- |
| `low`                              | 10 batches / 10 s  | 1/s   | a project under abuse, or a test project |
| `standard` (default)               | 100 batches / 10 s | 10/s  | every project                            |
| `high`                             | 500 batches / 10 s | 50/s  | a real high-volume server integration    |

Why: an SDK flushes at 20 events or 10 s (doc 00 s3.1), so a browser sends about 0.1 batch/s. `standard` is about 100 browsers flushing at the same instant. Sustained, one key at 100 batches / 10 s would use the account's whole 100K requests/day in under 3 hours, so the ceiling stops one key from taking everything quickly; it does not cap fair use. Each request counts as one, whatever its event count.

Caveats: the Workers rate-limiting binding counts **per Cloudflare location** and is eventually consistent (T04 A6), so a client spread over many locations can exceed the number somewhat. This is an abuse ceiling, not billing. T04 A6 is "unverified (leans yes)" for the Free plan: no plan gate is documented, and it works in miniflare. If a deploy shows it is gated, switch `checkRateLimit`/`checkAuthGuard` to the Durable Object counter (ticket T13 section 2b); the call sites don't change. Both checks **fail open** (log `rate_limit_check_failed`, request proceeds).

Per IP: `INGEST_AUTH_RL` (60 / 10 s) is checked only when the key is not in the 60 s cache, right before a D1 read, so key guessing costs at most 6 D1 reads/s per IP. The IP (`cf-connecting-ip`) is only the limiter key and is never logged or stored. Cache hits, including negative-cached unknown keys, are not counted.

`429` body: `{ ok:false, error:{ code:'rate_limited', message:'write key over 100 batches per 10s', retryable:true, retryAfterSec:10 } }` plus `Retry-After: 10`.

Change a project's tier (no deploy; takes effect within 60 s, the key cache TTL). Always use the query Worker's config, which holds `migrations_dir`; apply migration 0002 before deploying this code:

```sh
# production
wrangler d1 execute DB --remote --env production -c apps/query/wrangler.toml \
  --command "UPDATE projects SET ingest_rate_tier='high' WHERE id='prj_...'"
# preview: same with --env preview; local: --local instead of --remote --env ...
```

## Durable sinks and ack (T11)

`runPipeline`: `normaliseBatch` (T10), batch key, gzip, then the durable sinks strictly in order: R2 (`incoming/` always, `rejected/` when something was quarantined, in parallel) and then the project's Live DO `ingest()` (called exactly once per request, even with `events: []`). Only after both succeed does the collector answer `200`. The derived AE sink (`src/sinks/ae.ts`, a no-op until T12) runs through `ctx.waitUntil` only when the DO said `isNew` and there is at least one stored row; its failure is only logged.

- Batch key: `sha256` of the sorted messageIds of every item in the request (`src/sinks/batch-key.ts`). Never change the formula (doc 07 s7).
- Objects: `incoming|rejected/project_id=<id>/dt=<UTC receive day>/<hex>.ndjson.gz` (hex without the `sha256:` prefix). The bytes sent to the DO are the `incoming/` bytes.
- R2 or DO throw: `503 unavailable`, `Retry-After: 5`. DO size guard: `503 storage_full`, `Retry-After: 60`. The body never names the failing sink; the log line has `sink` (`r2` | `live-do`) and, for R2, `object` (`incoming` | `rejected`).
- Log line additions: `batchKey`, `isNew`, `r2Ms`, `doMs`, `gzBytes`, `consentDropped`, `rejectCodes`, `sink`, `object`, `errorCode`.
- A retry overwrites the same R2 key (with a later `receivedAt`) while the DO keeps the first copy; see the comment in `src/pipeline.ts`.

## CPU budget

Needs a deployed preview Worker (Cloudflare account, not available when this was written), so **not measured yet**. To fill the table:

```sh
export PULSE_WRITE_KEY=wk_...                              # a preview write key (T07 seed SQL)
export PULSE_INGEST_URL=https://ingest-preview.example.com
wrangler tail --env preview --format json > tail.jsonl &   # cpuTime per invocation
node scripts/send-test-batches.mjs --size 20 --count 200
node scripts/send-test-batches.mjs --size 100 --count 200
```

| Batch size | p50 CPU ms | p99 CPU ms | max CPU ms |
| ---------- | ---------- | ---------- | ---------- |
| 20 events  | TODO       | TODO       | TODO       |
| 100 events | TODO       | TODO       | TODO       |

If p99 for 100 events is above 8 ms (80 % of the 10 ms Free limit), do not optimise here: record it and open a follow-up (doc 00 s3.2 levers: skip gzip on `incoming/`, or move UA parsing to query time).

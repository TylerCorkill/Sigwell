# 00 — Build Plan: Cloudflare-Only, $0/month

> Status: **current plan** · December 2026. This replaces the earlier recommendation of a ClickHouse box (doc 05, Stack 2) as what we build first. [02 — Scale-out Architecture](./02-architecture.md) stays the target design once we outgrow the free tier. Free-tier limits change often. Every limit used here is listed in [§8](#8-free-tier-budget), and the ones marked **(verify)** must be checked against Cloudflare's docs before we rely on them.

## TL;DR

- **The whole platform runs on Cloudflare's free plan:**
  - Workers for the collector and query API.
  - R2 for the durable buffer and permanent archive.
  - A Durable Object (a single always-available Worker instance with its own SQLite storage) for the live aggregator, WebSocket push and daily archive writer.
  - Workers Analytics Engine as the interactive query store.
  - D1 for metadata and auth, and Pages for the dashboard.
  - Sign-in with GitHub or Google OAuth via **Clerk** (Hobby plan, $0). Passkeys are deferred to Clerk Pro (~$25/mo) ([06](./06-auth.md)).
  - Stack choices are recorded in [08 — Stack Decisions](./08-stack-decisions.md).
  - No servers, nothing that sleeps. Workers Free plan; a card is on file only because activating R2 requires one (doc 10-free-tier-verification C1), so R2 is the one product that bills past its free tier.
- **The design's structure is unchanged:** one durable write before the client is acknowledged, then three reads (live push, interactive queries, an archive kept forever in open formats). Doc 02's components map one-to-one onto Cloudflare products ([§1](#1-what-stays-the-same)).
- **Funnels, retention and paths run in DuckDB-WASM in the browser**, over the R2 archive. They are exact (no sampling) and cost us no compute.
- **Ceiling: ~3M events/month**, set by Analytics Engine's 100K writes/day. The next step is **Workers Paid at $5/month**, not a rebuild. Past that, the same R2 layout loads directly into ClickHouse (doc 05 Stack 2, then doc 04).

---

## 1. What stays the same

| Principle | Full design (doc 02) | Cloudflare-only (this plan) |
|---|---|---|
| Durable before ack | Collector acks after Kafka `acks=all` | Collector acks after the batch is in **R2** *and* in the Durable Object's SQLite |
| Idempotency, not exactly-once | `messageId` dedupe in the enricher (Redis) and `ReplacingMergeTree` | Content-hash batch keys, so retries overwrite the same object, plus an idempotent Durable Object ingest. DuckDB dedupes on `messageId` |
| One write, three reads | ClickHouse · Redis live · Iceberg archive | **Analytics Engine** · **Durable Object live** · **R2 archive** |
| Live charts in under 2 s, pushed | Redis aggregator + WebSocket gateway | Durable Object aggregator + hibernating WebSockets |
| Interactive queries in under 1 s | ClickHouse (13 months) | Analytics Engine SQL (~3 months) + Durable Object rollups (forever, counts only) |
| Funnels, retention, paths | ClickHouse SQL | DuckDB-WASM over the archive (exact) |
| Archive forever, open format, replayable | Parquet/Iceberg on S3 | Daily **Parquet** on R2 (S3-compatible API), partitioned by `project_id=` / `dt=` |
| Event schema | Segment Spec + `messageId` | Unchanged |
| Metadata | Postgres | D1 (SQLite) |
| Frontend | React + TS, uPlot, ECharts | React + Vite SPA on Pages, **our own Rust/WASM chart renderer** (WebGPU, WebGL2 fallback), Tailwind + React Aria Components, TanStack Router + Query |
| Scale-up path | Add shards and replicas | $5 Workers Paid → ClickHouse loads the same R2 files → doc 04 |

### What we give up (and why that's acceptable)

| Trade-off | Effect | Mitigation |
|---|---|---|
| Analytics Engine **samples** at high write rates and **keeps data for 3 months** ([limits](https://developers.cloudflare.com/analytics/analytics-engine/limits)) | Breakdowns are approximate at high volume. Older detail disappears from the fast path | Queries weight by `_sample_interval`. Durable Object rollups keep counts forever. DuckDB over the archive is exact for any time range |
| Analytics Engine has **no joins** and a fixed 20-text-column / 20-number-column layout | Properties are flattened into fixed columns (§4.2). No identity joins | Per-user and identity questions go to DuckDB |
| Funnels and retention run in the browser | Seconds rather than milliseconds over long ranges | Fine at ≤3M events/month. Use the DuckDB CLI locally for big ranges |
| Single vendor for compute | Moving off Cloudflare means rewriting the Workers | The data is portable: R2 has an S3 API, files are Parquet and NDJSON, the SDK speaks the Segment Spec |
| ~3M events/month free ceiling | — | $5/month raises it (§9) |

---

## 2. Architecture

```mermaid
flowchart LR
  subgraph Clients
    SDK[Web / mobile / server SDKs<br/>Segment Spec · batch 20 / 10 s · local retry queue]
  end

  subgraph CF["Cloudflare (free plan)"]
    C[Collector Worker<br/>auth · validate · geo · UA]
    R2I[(R2 incoming/<br/>one object per batch<br/>30-day lifecycle)]
    DO[Live Durable Object<br/>per project · SQLite]
    AE[(Workers Analytics Engine<br/>~3 months)]
    R2A[(R2 archive/<br/>daily Parquet · forever)]
    Q[Query Worker<br/>AE SQL · Cache API · archive proxy]
    D1[(D1<br/>metadata)]
    P[Pages<br/>React · Rust/WASM charts · DuckDB-WASM]
  end

  SDK -->|POST /v1/batch| C
  C -->|1. put, content-hash key| R2I
  C -->|2. ingest, idempotent| DO
  C -->|3. writeDataPoint if new| AE
  DO -->|daily alarm: Parquet| R2A
  DO -->|WebSocket push < 2 s| P
  P -->|query spec| Q
  Q --> AE
  Q --> DO
  Q --> D1
  Q -->|stream daily files| P
```

The standalone diagram is at [`diagrams/architecture.html`](./diagrams/architecture.html).

### Write path, step by step

1. The SDK sends a batch (up to 20 events or 10 s, max 1 MB) to `POST /v1/batch` with the project write key.
2. The **collector Worker**:
   1. Checks the write key against an in-memory cache, refreshed from D1 every 60 s.
   2. Validates against the Segment Spec, adds `receivedAt`, and corrects clock skew (doc 02 §3.1). **Validation is per event, not per batch.** Invalid events are quarantined to `rejected/` (raw event + reason, [07](./07-event-schema.md)) before the `200`, and the valid rest of the batch continues. Nothing is silently dropped.
   3. Adds geo from `request.cf` (country, region, city, ASN; free, no lookup) and parses the user agent.
3. **Durable write 1:** gzip the batch to NDJSON and `put` it to `incoming/project_id=<id>/dt=YYYY-MM-DD/<sha256 of sorted messageIds>.ndjson.gz`. A retried batch hashes to the same key and overwrites it.
4. **Durable write 2:** call `LiveDO.ingest(key, gzBytes, summary)` on the project's Durable Object. It inserts `key` into SQLite with `INSERT OR IGNORE` and returns `isNew`.
   - If new, it stores the gzip bytes for today's archive file, updates the in-memory 1 s / 10 s windows and the SQLite 5-minute and daily rollups, and pushes deltas to connected dashboards (at most once a second).
   - If it's a retry, it changes nothing.
5. **Derived write:** if `isNew`, call `writeDataPoint` once per event to Analytics Engine. This is fire-and-forget, so it is never the ack point.
6. Return `200` only after steps 3 and 4 succeed. If either fails, return `503` and the SDK retries. Retries are safe because of the content-hash key and `INSERT OR IGNORE`.

**Archive compaction (no cron needed):** the Durable Object sets an alarm for 00:05 UTC. It decompresses the previous day's stored batches, removes duplicate `messageId`s, and encodes one **Parquet** file (zstd): `archive/project_id=<id>/dt=YYYY-MM-DD/events.parquet`. It also writes that day's `_manifest.json` (which event days the file contains). Files are partitioned by **receive** day, so a closed day is never rewritten when late events arrive. The stored-row fields from [07](./07-event-schema.md) become columns, and `properties` becomes a JSON string column. It writes the file to R2, then deletes those rows from SQLite. Encoding takes real CPU (an estimated 1–3 s for ~100K events/day). **Verify that it fits the Durable Object CPU limit on Free.** The fallback is an hourly alarm writing smaller Parquet files, or Workers Paid. An **R2 lifecycle rule** deletes `incoming/` objects after 30 days, so for a month every event exists in two places. Using an alarm avoids the Workers Free cron limits (10 ms CPU, 5 triggers per account).

---

## 3. Components

### 3.1 SDKs

These are unchanged from doc 02 §3.1: Segment Spec, UUIDv7 `messageId`, local persistent queue, flush at 20 events or 10 s, exponential backoff with jitter. **Batching is required, not optional.** Workers Free allows 100K requests/day, and sending one event per request would hit that limit at about 3M events/month from requests alone.

### 3.2 Collector Worker (TypeScript)

- Plain `fetch` handlers with a small shared router and middleware (`packages/http`), no framework. Inputs are validated with **TypeBox**. Workers block `eval`/`new Function`, so validators are generated at build time (`TypeCompiler.Code`) instead of compiled at runtime.
- TypeScript instead of doc 02's Rust: at this volume the 10 ms CPU limit is easier to meet with native `CompressionStream` and a small UA parser than with a WASM bundle. Measure CPU per batch in `wrangler tail`. If it's tight, skip the gzip on `incoming/` (storage is cheap here) or move UA parsing to query time.
- Endpoints: `POST /v1/batch` (≤1 MB, ≤20–100 events) and `POST /v1/import` (bulk backfill, which writes straight to `archive/` and Analytics Engine with the original timestamps in a number column).
- The project rate limit uses the Workers rate-limiting binding, or a counter in the Durable Object. It returns `429` with `Retry-After`.
- Sink order is fixed: **R2 → Durable Object → Analytics Engine**, behind an `EventSink` interface. Adding Kafka or ClickHouse later only means adding a sink.

### 3.3 Live Durable Object (one per project)

Replaces doc 02's Redis aggregator **and** its WebSocket gateway, and also acts as the archive writer.

| Responsibility | How |
|---|---|
| Idempotent ingest | `batches(key PRIMARY KEY, day, gz BLOB)` with `INSERT OR IGNORE` |
| Live windows | `live_10s(bucket, event, dim, count)` in SQLite, kept 15 min, plus 1 s buckets in memory. The object can hibernate between batches without losing the live view. Only the sub-10 s detail is rebuilt after it wakes |
| Push | Hibernatable WebSockets. Pushes happen **only inside `ingest()`**, throttled to 1/s per channel such as `event:signup:1s`, with **no timers or `setInterval`**. Otherwise the object never sleeps and its duration grows to 24 h/day (§8) |
| Long-range trends | `rollup_5m(bucket, event, count)` kept 30 days, and `rollup_day(day, event, country, count)` kept forever |
| Archive writer | A daily alarm decodes the previous day's `batches`, writes one Parquet file to `archive/`, then deletes those rows. **Size guard:** on Free, one SQLite-backed object holds at most **1 GB** (writes fail with `SQLITE_FULL` past that). The alarm retries with backoff on failure. `ingest()` checks `storage.sql.databaseSize`, and above 500 MB it logs an error and returns `503`, so the SDK buffers instead of data being lost |

At this volume one object per project is plenty, since a single Durable Object handles well over 100 requests/s. One day of batches at 3M events/month is about 25 MB, far under the 1 GB cap.

### 3.4 Workers Analytics Engine (interactive store)

One data point per event:

| Slot | Field |
|---|---|
| `index1` | `project_id` (also the sampling key) |
| `blob1–blob12` | `event`, `distinct_id_hash`, `session_id`, `path`, `referrer_domain`, `country`, `region`, `os`, `browser`, `device_type`, `utm_source`, `utm_campaign` |
| `blob13–blob20` | Up to 8 per-project **promoted properties**, configured in D1, for example `plan` or `button_id` |
| `double1` | Event time in ms. Analytics Engine's own `timestamp` is write time, so event-time queries filter on `double1` |
| `double2–double3` | `value` / revenue, `duration_ms` |
| `double4` | Count weight: `n / sampleRate`, where n is the number of events one data point stands for (usually 1) and `sampleRate` comes from the SDK's `context.sampling.rate` (default 1). For example, one event sent at a 0.1 sampling rate is written with `double4 = 10` ([07 §4](./07-event-schema.md)) |
| `double5–double6` | Layout version, `receivedAt` (ms) |

- Count queries use `SUM(_sample_interval * double4)`, never `COUNT()`, so they stay correct when Analytics Engine samples and when points are pre-aggregated ([07 §8](./07-event-schema.md)).
- **No raw PII in Analytics Engine:** we can't delete individual points, they only age out. `distinct_id_hash` is an HMAC with a per-project secret held in D1, which is enough to count unique users without storing ids.
- Analytics Engine data is *derived*: it can't be backfilled with past write times. If it's lost or wrong, the archive is still the source of truth, and DuckDB answers the question exactly.

### 3.5 R2 (buffer and archive)

```
incoming/project_id=<id>/dt=YYYY-MM-DD/<sha256>.ndjson.gz   # one per batch, deleted after 30 days by a lifecycle rule
archive/project_id=<id>/dt=YYYY-MM-DD/events.parquet        # one per day (receive day), kept forever
archive/project_id=<id>/dt=YYYY-MM-DD/_manifest.json        # event days each file holds, so late events are found (07 §3)
rejected/project_id=<id>/dt=YYYY-MM-DD/<batchKey>.ndjson.gz # quarantined events + reason, 90-day lifecycle
archive/_import/project_id=<id>/dt=YYYY-MM-DD/*.parquet     # backfills
```

- The bucket is private. The browser reads the archive only through the query Worker (§3.6), never through a public bucket URL.
- Parquet lets DuckDB-WASM fetch only the columns and row groups a query needs, using HTTP `Range` requests. A 90-day funnel downloads tens of MB, not GBs. The archive proxy must therefore pass `Range` through to R2 (`R2Bucket.get(key, { range })`).
- R2 Data Catalog (Iceberg), R2 SQL and Pipelines are now billed products with small free allowances. Pipelines (now "Basin Pipelines") has **no Free allowance**: its [pricing page](https://developers.cloudflare.com/basin-pipelines/platform/pricing/) lists only Workers Paid (changed 2026-12-08, see [10](./10-free-tier-verification.md)). None of them are needed for v0. We revisit them at the $5 tier (§9).

### 3.6 Query Worker

| Question | Engine | Typical latency |
|---|---|---|
| Live tiles (last 15 min) | Durable Object WebSocket (push) | < 2 s from event |
| Trends and breakdowns, ≤ ~90 days | Analytics Engine SQL API, cached in the Workers Cache API for 60 s per (query, time bucket) | 0.3–1.5 s |
| Long-range counts (> 90 days) | Durable Object `rollup_day` | < 200 ms |
| Funnels, retention, paths, user timelines, ad-hoc SQL | DuckDB-WASM in the browser over `archive/` files streamed by the Worker | 1–20 s, depending on range |
| Very large ranges / one-off analysis | DuckDB CLI locally with a read-only R2 S3 token | — |

The Worker builds Analytics Engine SQL from a typed query spec, which is the same contract as doc 02 §3.9, with `project_id` filtering enforced server-side. Daily files keep a 90-day funnel to about 90 fetches.

**Authentication** is Clerk's: the Worker verifies Clerk's short-lived session JWT locally (`authenticateRequest` with `jwtKey`, no network call) and accepts `Bearer pat_…` tokens for scripts. Clerk webhooks arrive at `/api/webhooks/clerk`. Every `/api/query`, `/api/archive` and `/api/live` request is checked for a session (or a personal access token) and project membership before it touches Analytics Engine, R2 or the Durable Object. See [06 — Auth](./06-auth.md).

### 3.7 D1 (metadata)

Tables: `projects`, `members`, `api_keys` (write keys, server keys, personal access tokens, all hashed), `invites`, `user_cache` (synced from Clerk webhooks) and `audit_log` ([06 §6](./06-auth.md#6-data-model-d1)). Users and sessions live in Clerk, `dashboards`, `saved_queries`, `tracking_plans`, `promoted_properties`, `deletion_requests`. Identity aliases are **not** stored here. DuckDB derives them from `identify` and `alias` events in the archive, which keeps identity resolution in one place.

### 3.8 Frontend (Pages)

React + TypeScript + Vite, TanStack Router + Query, Tailwind + React Aria Components. Charts use **our own Rust → WASM renderer** (`packages/charts`): marks drawn with WebGPU, falling back to WebGL2; axes, labels, tooltips and legends in an HTML/SVG overlay; a hidden data table for accessibility. DuckDB-WASM loads lazily, only on funnel, retention and SQL views. Users sign in through Clerk's `<SignIn />` component (GitHub, Google) ([06](./06-auth.md)). Dashboard and API share one hostname (`app.example.com`), so the session cookie is first-party and no CORS is needed. **Cloudflare Access is not used in front of production.** It would mean signing in twice. It's kept only for preview deployments. The collector stays on its own hostname (`ingest.example.com`), public, authenticated by write keys.

---

## 4. Guarantees

| Guarantee | Status | How |
|---|---|---|
| No loss after `200` | ✅ Kept | Two durable copies (R2 object + Durable Object SQLite) before ack |
| At-least-once delivery, deduped | ✅ Kept | SDK retry + content-hash key + `INSERT OR IGNORE`. DuckDB `DISTINCT ON (messageId)` handles the rare retry with a reshaped batch |
| Replayable source of truth | ✅ Kept | `archive/` forever, plus `incoming/` for 30 days |
| Live < 2 s | ✅ Kept | Durable Object push |
| Interactive < 1 s | ⚠️ Partly | Analytics Engine for about 90 days, Durable Object rollups beyond that. Funnels and retention take seconds |
| Exact counts | ⚠️ Partly | Analytics Engine may sample. DuckDB over the archive is exact |
| Per-user deletion | ✅ Kept (manual) | A local DuckDB script rewrites the affected daily archive files and purges `incoming/`. Analytics Engine holds only HMAC ids and ages out in about 3 months |
| Replication across regions | ❌ Dropped | R2 and Durable Object storage are durable within Cloudflare. We accept a single vendor for a personal project |
| Only members see a project's data | ✅ Kept | Clerk OAuth sign-in (passkeys when we move to Clerk Pro), short-lived session JWTs verified in the Worker, per-project roles checked on every query, archive fetch and WebSocket upgrade ([06](./06-auth.md)) |
| EU residency | ❌ Dropped (available later) | R2 jurisdictional buckets and EU-located Durable Objects exist if needed |

---

## 5. Free-tier traps this design avoids

- **Cloudflare Queues** as the buffer: about 10K operations/day on Free, only ~3.3K messages/day, 24 h retention (doc 05). R2 + the Durable Object replace it.
- **Cron Triggers** for compaction: 10 ms CPU per run and 5 per account on Free. The Durable Object alarm replaces it.
- **One R2 object per event**: Class A write limits. We write one object per batch.
- **Analytics Engine as the ack point**: `writeDataPoint` is fire-and-forget, so it can't be.
- **Raw PII in Analytics Engine**: it can't be deleted, so we store only HMAC ids.
- **D1 for event rows**: it's row-oriented and has daily write caps. D1 holds metadata only.
- **Paying for overages**: the account stays on Workers Free, so hitting a Workers, Durable Object or D1 limit returns an error (`429`), never a bill. R2 is the exception: activating it required a card (C1), and it bills past its free tier, so R2 storage and operations must stay well under it (lifecycle rules, T32 budget check).

---

## 6. Repository layout (proposed)

```
apps/
  collector/      # Worker: /v1/batch, /v1/import
  query/          # Worker: query API, archive proxy, also hosts the LiveDO class
  dashboard/      # Pages: React + Vite + TanStack + React Aria + DuckDB-WASM
packages/
  spec/           # Segment-Spec JSON Schemas + TypeBox + build-time validators, shared by SDK, collector, query
  http/           # tiny router + middleware for plain fetch handlers (auth, CORS, rate limits)
  charts/         # Rust crate → WASM (WebGPU / WebGL2) + React wrapper
  sdk-web/        # TypeScript SDK (IndexedDB queue)
  query-spec/     # typed query spec → AE SQL / DuckDB SQL compilers
  auth/           # Clerk JWT verification, role checks, API keys, Clerk webhook handler
infra/
  wrangler.toml   # bindings: R2, DO, AE dataset, D1, rate limiter; secrets: CLERK_JWT_KEY, CLERK_SECRET_KEY, CLERK_WEBHOOK_SECRET
  migrations/     # D1 SQL migrations (auth + metadata)
  r2-lifecycle.json
scripts/
  delete-user.sql # DuckDB GDPR rewrite
```

---

## 7. Delivery phases

| Phase | Scope |
|---|---|
| **v0 (2–3 weeks)** | Collector, R2 `incoming/`, Live Durable Object with WebSocket push and the daily archive, Analytics Engine writes, query Worker, dashboard with live and trend tiles, web SDK. **Auth:** Clerk Hobby with GitHub + Google, restricted sign-up, owner/viewer roles, write keys. **Charts:** renderer core plus time-series line/bar for live and trend tiles |
| **v1** | DuckDB-WASM funnels, retention, paths and SQL; D1 tracking plans; promoted properties; deletion script. **Auth:** admin role, invites, fresh-auth gate, access tokens, server keys, audit log. Clerk Pro + passkeys when we choose to pay (~$25/mo) |
| **v2** | Mobile SDKs, `/v1/import` backfills, alerting (Durable Object alarm → email via a free provider) |

---

## 8. Free-tier budget

Assumes 20 events per batch, ~250 B per event gzip-compressed, and about 30 Analytics Engine-backed queries per dashboard view, cached for 60 s.

| Resource (Workers Free) | Limit | At 1M events/mo | At 3M events/mo | Binding? | Measured (v0 load test, pending) |
|---|---|---|---|---|---|
| Worker requests | 100K/day | ~1.7K batches + ~1K queries/day | ~5K + ~1K/day | No | not measured yet |
| Worker CPU | 10 ms/request | Collector warm median 8 ms, p50 12 / p99 68 ms under load | same | **Over, accepted** | 0 failures; stay on Free, see [10](./10-v0-load-test.md) 5.1 |
| R2 Class A (writes, lists) | 1M/month | ~50K | ~150K | No | - |
| R2 Class B (reads) | 10M/month | archive reads, small | small | No | - |
| R2 storage | 10 GB-month | ~250 MB incoming + 250 MB/mo archive (~3 years to fill) | ~750 MB + 750 MB/mo (~1 year) | Eventually. Past 10 GB costs about $0.015–0.0185/GB-month | - |
| Durable Object requests | 100K/day | ~1.7K/day | ~5K/day | No | not measured yet |
| Durable Object duration | 13K GB-s/day (confirmed 2026-12-08, see [10](./10-free-tier-verification.md)) | Up to ~11K GB-s if the object never hibernates (128 MB × 86,400 s) | same | **Treat as binding:** about one always-awake object per account. Hibernation (§3.3) is what leaves room for more than one busy project | not measured yet |
| Durable Object SQLite rows written | 100K/day | ~1.7K batches + ~10K rollup / live-bucket upserts | ~5K + ~30K | No | not measured yet |
| Durable Object storage | 5 GB per account, **1 GB per object** | one day of batches + rollups (< 100 MB) | < 200 MB | No, while the daily alarm runs (size guard in §3.3) | - |
| Analytics Engine writes | 100K data points/day | ~33K/day | **~100K/day** | **Yes, this sets the ~3M/month ceiling** | not measured yet |
| Analytics Engine reads | 10K queries/day | cached, ~1–3K | same | No | - |
| D1 | 5M rows read, 100K written/day, 5 GB total, 500 MB per database (confirmed 2026-12-08, see [10](./10-free-tier-verification.md)) | trivial | trivial | No | - |
| Pages | unlimited static requests | — | — | No | - |

The "Measured" column is filled from the v0 load test ([10 - v0 load test](./10-v0-load-test.md)). The test harness exists (T32) but the preview runs need a Cloudflare account and have not happened, so nothing is measured yet and "Binding?" is unchanged.

Sources for the limits: [Workers limits](https://developers.cloudflare.com/workers/platform/limits), [R2 pricing](https://developers.cloudflare.com/r2/pricing), [Analytics Engine pricing](https://developers.cloudflare.com/analytics/analytics-engine/pricing), [Durable Objects limits](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/durable-objects/platform/limits.mdx), [Durable Objects limits (official)](https://developers.cloudflare.com/durable-objects/platform/limits), [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing), [Analytics Engine limits](https://developers.cloudflare.com/analytics/analytics-engine/limits), [Pipelines changelog](https://developers.cloudflare.com/changelog/product/pipelines/), [Durable Objects free tier summary](https://freetier.wiki/services/cloudflare-durable-objects/), [Cron Trigger limits](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/workers/platform/limits.mdx), [R2 SQL billing](https://developers.cloudflare.com/changelog/post/2026-08-03-r2-sql-billing-enabled/), [Queues on the free plan](https://developers.cloudflare.com/changelog/post/2026-02-04-queues-free-plan/).

**Levers before paying:**
1. Skip Analytics Engine writes for high-volume, low-value events (for example `page_view` scroll pings). They still go to R2, the Durable Object and DuckDB.
2. Write one Analytics Engine point per `(batch, event)` with `count` = n instead of one per event. This multiplies headroom but loses per-event dimensions for those events.
3. Bigger SDK batches (50–100 events) reduce every per-request number.

---

## 9. Upgrade path (nothing is migrated in place)

1. **≈3M+ events/month → Workers Paid, $5/month.** Raises the allowances to: Analytics Engine 10M writes + 1M queries/month, Durable Objects 1M requests + 400K GB-s/month, Workers 10M requests + 30M CPU-ms/month, 5 min CPU per request (confirmed 2026-12-08, see [10](./10-free-tier-verification.md)), and gives larger allowances for Pipelines, R2 Data Catalog (Iceberg) and R2 SQL if we want them.
2. **≈15M+ events/month, or we want ClickHouse SQL → add ClickHouse** (doc 05 Stack 2): point s3Queue at `incoming/` and load `archive/` for history. The collector gets one more sink. The SDK, R2 layout and dashboard stay the same, and the query Worker gains a ClickHouse backend behind the same query spec.
3. **≈500M+ events/month → doc 04** hosting options with the doc 02 scale-out architecture, replaying from R2.

## 10. Open items to verify before building

Checked on 2026-12-08 by the T04 spike, **without cloud accounts** (docs only unless noted). Results and evidence: [10 — Free-tier verification](./10-free-tier-verification.md). Items still marked **(verify)** need an account.

1. Analytics Engine sampling behaviour at our write rates. Retention (3 months), 100K writes/day and 10K queries/day are confirmed 2026-12-08, see [10](./10-free-tier-verification.md). **Sampling at our rates: unverified (verify with a deployed run).**
2. The Durable Object **duration** allowance on Free is confirmed at 13K GB-s/day, and alarms and incoming WebSocket messages count as requests (messages at a 20:1 billing ratio) (confirmed 2026-12-08, see [10](./10-free-tier-verification.md)). Requests (100K/day), storage (5 GB per account), SQLite-only on Free and "fails rather than bills" are confirmed. Per-object storage is documented as both 10 GB and 1 GB on Free, so we keep the 1 GB guard. **Measured request counts: not measured yet; the load-test harness exists, see [10 - v0 load test](./10-v0-load-test.md) (needs a deployed `preview`).**
3. Collector CPU per batch against the 10 ms limit, including TypeBox validation. **Measured (T04 run A, 2026-12-11): p50 12 ms, p99 68 ms, 0 failures.** The time is spread across the path (warm median 8 ms, no single step over ~2 ms) and the p99 is fresh-isolate start-up. Decision 2026-12-17: stay on Free and accept going over while no request fails; move to Workers Paid if CPU-limit errors appear. See [10 - v0 load test](./10-v0-load-test.md) 5.1.
4. **Durable Object CPU for the daily Parquet encode** on Free, and which JS/WASM Parquet writer to use. The docs give 30 s CPU per DO request/alarm with no lower Free value. **Writer chosen (T16): `hyparquet-writer` 0.18.6** (pure JS) with native zstd from `node:zlib` (`nodejs_compat`); it meets the T16 requirement table, so `parquet-wasm` was not needed. **Verified locally (not on a deployed DO):** encoding 10K / 50K / 100K realistic rows takes about 0.2 / 1.0 / 2.0 s in Node and about the same in local workerd; the whole query Worker bundle is 74 KiB gzipped. Isolate memory (128 MB), not CPU, is the binding limit, so the alarm writes parts of at most 20,000 events (`PART_MAX_EVENTS`). **Still unverified: CPU of the deployed DO alarm and `node:zlib` zstd on the deployed runtime** (T32 added `alarm-cpu.ts` to measure it from a `wrangler tail` capture, see [10 - v0 load test](./10-v0-load-test.md); needs an account; see `apps/query/src/live/archive/WRITER.md`). Fallback: smaller parts, hourly files, or Workers Paid.
5. D1 free limits confirmed (see [10](./10-free-tier-verification.md)). Cloudflare Access (Zero Trust Free, under 50 seats) **asks for payment details during onboarding** (changed 2026-12-08, see [10](./10-free-tier-verification.md)); T03 §9 fallback applies.
6. Workers Paid allowances: confirmed, see §9 step 1 and [10](./10-free-tier-verification.md).
7. Pipelines: changed, no Free allowance (see §3.5 note and [10](./10-free-tier-verification.md)). Not needed for v0.
8. Clerk details: Hobby limit confirmed at 50K monthly retained users; DNS for `clerk.example.com` must be **DNS only**; `@clerk/backend` runs in workerd without Node flags (local run); reverification and restricted sign-up on Hobby **unverified**, and allow-list is a paid feature ([06 §11](./06-auth.md#11-open-items-to-verify), [10](./10-free-tier-verification.md)).
9. Renderer: WebGPU availability confirmed for current Chrome/Edge/Safari 26/Firefox on Windows (confirmed 2026-12-08, see [10](./10-free-tier-verification.md)); the WebGL2 fallback is still required. WASM bundle size for the dashboard's first load is measured in T23.
10. Workers rate-limiting binding on Free (from [06 §11](./06-auth.md#11-open-items-to-verify), found while writing T02/T03): no plan restriction in the docs, counts are per location and approximate. **Unverified on Free (verify with a deploy).**
11. Does enabling **R2** on a Free account require a payment method? The docs conflict ("complete the checkout flow to add an R2 subscription" vs "no credit card required"). **Unverified (verify in the dashboard; do not add a card, tell the owner).** See [10](./10-free-tier-verification.md).
12. On one hostname, does a **Worker route `app.example.com/api/*` take precedence over a Pages custom domain**? **Unverified (verify on the owner's zone).** Fallback is a Pages Function (T03).

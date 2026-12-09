# 02 — Scale-out Architecture (target design)

> Status: Proposal v0.1 · December 2026. **This is the design we grow into, not what we build first.** The current plan is [00 — Build Plan: Cloudflare-only](./00-build-plan-cloudflare.md), which keeps this design's structure (durable write before ack, then live, interactive and archive reads) on Cloudflare's free plan. Its [§1](./00-build-plan-cloudflare.md#1-what-stays-the-same) maps each component below to its Cloudflare counterpart, and its [§9](./00-build-plan-cloudflare.md#9-upgrade-path-nothing-is-migrated-in-place) gives the path back to this design.

## 1. Goals and non-goals

**Goals**

| # | Requirement | Target |
|---|---|---|
| G1 | Ingest product events from web, mobile, and server SDKs | 50K events/s sustained, 250K/s burst (v1) |
| G2 | Real-time visualizations | Event → live chart in **< 2 s** (p95) |
| G3 | Interactive historical queries | Dashboards over 90 days in **< 1 s** (p95). Ad-hoc over 13 months in < 10 s |
| G4 | Long-term persistence | Raw events kept **indefinitely** in cheap storage and replayable |
| G5 | No data loss | Durable after ack. At-least-once delivery with dedupe |
| G6 | Privacy / compliance | Per-user deletion (GDPR/CCPA), EU data residency option |

**Non-goals (v1):** session replay, feature flags, A/B testing engine, and a reverse-ETL/CDP destination marketplace.

---

## 2. High-level architecture

```mermaid
flowchart LR
  subgraph Clients
    W[Web SDK<br/>TypeScript]
    M[Mobile SDKs<br/>Swift / Kotlin]
    S[Server SDKs<br/>Node / Go / Python]
  end

  subgraph Edge["Edge / Ingestion"]
    LB[Load balancer / CDN]
    C[Collector<br/>Rust · stateless]
  end

  subgraph Log["Durable log"]
    K1[(raw_events topic)]
    K2[(enriched_events topic)]
    DLQ[(dead_letter topic)]
  end

  subgraph Proc["Stream processing"]
    P[Enricher<br/>validate · geo/UA · identity · dedupe]
    RT[Real-time aggregator<br/>1s / 10s windows]
  end

  subgraph Store["Storage tiers"]
    R[(Redis / in-memory<br/>last 15 min)]
    CH[(ClickHouse<br/>hot: SSD 0-30d<br/>warm: S3-backed 30d-13mo)]
    S3[(Object storage<br/>Parquet / Iceberg<br/>raw archive · forever)]
    PG[(Postgres<br/>metadata)]
  end

  subgraph Serve["Serving"]
    Q[Query API<br/>Go / TS]
    WS[Live gateway<br/>WebSocket / SSE]
    UI[Dashboard app<br/>React + uPlot/ECharts]
  end

  W & M & S --> LB --> C --> K1
  K1 --> P --> K2
  P -.invalid.-> DLQ
  K2 --> CH
  K2 --> RT --> R --> WS --> UI
  K1 --> S3
  Q --> CH
  Q --> S3
  Q --> PG
  UI --> Q
```

The same diagram is available as a standalone page in [`diagrams/architecture.html`](./diagrams/architecture.html).

### Data flows

1. **Write path:** SDK → Collector → `raw_events` (Kafka). The client gets `200` only after a Kafka `acks=all` write.
2. **Archive path:** `raw_events` → object storage (Parquet, partitioned by `project_id/date/hour`). This is the **source of truth** and is replayable.
3. **Analytics path:** `raw_events` → Enricher → `enriched_events` → ClickHouse, pulled via the Kafka engine or a ClickPipes/Kafka Connect sink.
4. **Real-time path:** `enriched_events` → aggregator (tumbling windows) → Redis → WebSocket push to open dashboards.
5. **Query path:** UI → Query API → ClickHouse (≤ 13 months) or the archive via DuckDB/Athena/Trino (older data and full-fidelity exports).

---

## 3. Components

### 3.1 SDKs

- Segment-Spec-compatible payloads (`track`, `identify`, `page`, `screen`, `group`, `alias`). See [01](./01-platform-landscape.md#4-segment-adopt-the-event-schema).
- Client-generated `messageId` (UUIDv7, which is time-ordered) used as the dedupe key.
- Local persistent queue (IndexedDB on web, SQLite on mobile). Flush at **20 events or every 10 s**, plus on page hide or app background.
- Retry with exponential backoff and jitter on network errors, 429, and 5xx. Drop on 4xx validation errors.
- `sentAt` is set at flush time, and the server corrects clock skew: `timestamp' = receivedAt - (sentAt - timestamp)`.

### 3.2 Collector (ingestion edge)

- **Language: Rust (axum + rdkafka)** or Go. Stateless and horizontally scalable behind an L7 load balancer.
- Endpoints, modelled on Amplitude:
  - `POST /v1/batch`: up to 500 events and 1 MB per request, for SDKs and real-time use.
  - `POST /v1/import`: up to 20 MB, for backfills, migrations, and server-side bulk loads.
- Responsibilities: authenticate the project write key, check payload size and shape, add `receivedAt` and client IP, produce to Kafka keyed by `project_id:anonymousId` so per-user order holds, and only then return `200`.
- Per-project token-bucket rate limits that return `429` with `Retry-After`.
- No database calls on the hot path. Write keys are cached in memory and refreshed from Postgres every 30 s.

### 3.3 Durable log (Kafka API)

- Topics: `raw_events` (7-day retention, the replay buffer), `enriched_events` (3 days), and `dead_letter` (30 days).
- Partitions: start at 48 and size them for about 10 MB/s per partition.
- Implementation choice (Redpanda, MSK, WarpStream, or self-run Kafka) is covered in [03 §3](./03-storage-and-pricing.md#3-streaming-log-options).

### 3.4 Enricher (stream processor)

- Consumer group in Rust or Go. Use Flink only if we later need complex stateful joins.
- Steps:
  1. **Schema validation** against per-project tracking plans. Invalid events go to `dead_letter`, tagged with a reason.
  2. **Enrichment**: GeoIP (MaxMind), user-agent parsing, UTM and referrer parsing.
  3. **Identity resolution**: map `anonymousId` → `userId` using an identity graph in Redis and Postgres. `alias` and `identify` calls write merge records.
  4. **Short-window dedupe**: a Bloom filter or Redis `SETNX` on `messageId` with a 24 h TTL. Long-window dedupe is ClickHouse's `ReplacingMergeTree`.
  5. **PII controls**: hash or drop properties on each project's denylist, and truncate IPs where configured.

### 3.5 Real-time aggregator

- Reads `enriched_events` and keeps **1 s and 10 s tumbling-window** counters per `(project, event_name, key dims)` in memory.
- Flushes to Redis (sorted sets or time-series keys with a 15 min TTL) and publishes deltas on Redis pub/sub.
- **Live gateway**: WebSocket/SSE fan-out service. Each dashboard tile subscribes to a channel such as `project:123:event:signup:1s`.
- Fallback: anything older than 15 minutes, or with high cardinality, is served by ClickHouse, which already has data within about 1–5 s of ingest.

### 3.6 ClickHouse (analytics store)

Core table, simplified:

```sql
CREATE TABLE events
(
  project_id      UInt32,
  event_date      Date        DEFAULT toDate(timestamp),
  timestamp       DateTime64(3, 'UTC'),
  event           LowCardinality(String),
  message_id      UUID,
  distinct_id     String,          -- resolved person id
  anonymous_id    String,
  user_id         String,
  session_id      String,
  properties      JSON,            -- native JSON type (ClickHouse 25.x+)
  -- hot columns promoted out of JSON for speed:
  country         LowCardinality(String),
  os              LowCardinality(String),
  browser         LowCardinality(String),
  path            String,
  referrer_domain LowCardinality(String),
  received_at     DateTime64(3, 'UTC'),
  _version        UInt64           -- for ReplacingMergeTree
)
ENGINE = ReplicatedReplacingMergeTree(_version)
PARTITION BY toYYYYMM(event_date)
ORDER BY (project_id, event, event_date, distinct_id, message_id)
TTL event_date + INTERVAL 30 DAY TO VOLUME 'warm',     -- S3-backed disk
    event_date + INTERVAL 13 MONTH DELETE
SETTINGS storage_policy = 'hot_warm';
```

- **Materialized views** for rollups: `events_per_minute`, `daily_active_users` (`uniqCombined` state), and `funnel_steps`. Dashboards read rollups first and raw data only when needed.
- **Persons table** (`ReplacingMergeTree` keyed on `distinct_id`) for user properties and cohort membership.
- Sharding: by `cityHash64(project_id, distinct_id)` once we need more than one shard. A single replicated shard handles roughly 1–3B events per day of ingest.

### 3.7 Object storage archive (long-term)

- Raw events as **Parquet (zstd)**, written by a Kafka → S3 sink (Kafka Connect S3, Redpanda Connect, or a small custom consumer) every 5 minutes or 128 MB.
- Layout: `s3://archive/project_id=…/dt=YYYY-MM-DD/hour=HH/*.parquet`
- Managed as an **Apache Iceberg** table so DuckDB, Trino/Athena, Spark, and Snowflake/BigQuery external tables can query it. Iceberg also supports row-level deletes for GDPR.
- Lifecycle: S3 Standard (0–90 d) → Standard-IA or Glacier Instant Retrieval (90 d+). See [03](./03-storage-and-pricing.md).
- **Replay**: rebuild or backfill ClickHouse from the archive after schema changes or bugs.

### 3.8 Metadata store (Postgres)

Holds organizations, projects, write keys, users and RBAC (sign-in via OAuth and passkeys, see [06 — Auth](./06-auth.md#10-scale-out-doc-02)), dashboards, saved queries, tracking plans, cohort definitions, and alert rules. Small, relational, and transactional, so plain Postgres (RDS, Neon, or Supabase) is enough.

### 3.9 Query API and frontend

- **Query API** (Go, or TypeScript on Bun/Node): turns a typed query spec (insights, funnels, retention, paths) into ClickHouse SQL. It enforces `project_id` tenancy, query timeouts, and `max_execution_time`, and caches results in Redis, keyed on the query hash and time bucket.
- **Frontend**: React + TypeScript. Charts use **uPlot** for time series (canvas, handles millions of points) and **Apache ECharts** for funnels, sankeys, and heatmaps. Live tiles subscribe through the live gateway and append points without re-rendering the whole chart.

---

## 4. Reliability and data guarantees

| Failure | Behavior |
|---|---|
| Collector node dies | LB routes around it. SDK retries the un-acked batch, and `messageId` dedupes it |
| Kafka unavailable | Collector returns 503 and SDKs buffer locally (web holds hours, mobile holds days) |
| Enricher bug | Fix it, reset the consumer offset on `raw_events` (7-day buffer), and reprocess |
| ClickHouse down or slow | Kafka absorbs the backlog. ClickHouse catches up on recovery, and live tiles keep running from Redis |
| Data corruption found weeks later | Rebuild the affected partitions from the Iceberg archive |
| Region loss | Archive is on cross-region-replicated S3. Kafka and ClickHouse are rebuilt from it (RPO ≈ sink interval, ~5 min) |

**Delivery semantics:** at-least-once end to end, made effectively-once by `messageId` dedupe in two places: the Enricher (24 h window) and ClickHouse `ReplacingMergeTree` (eventual, plus `FINAL` or `argMax` on critical queries).

---

## 5. Privacy and deletion

- **Deletion request:** write a tombstone to Postgres, then run ClickHouse lightweight `DELETE WHERE distinct_id IN (…)` in batches nightly, then an Iceberg row-level delete and compaction weekly. Must complete within 30 days.
- **Residency:** separate US and EU stacks, with project pinned to region at creation. Collector hostnames are `us.ingest…` and `eu.ingest…`.
- **Retention:** configurable per project. The default is 13 months in ClickHouse and indefinite in the archive. It can be capped.

---

## 6. Recommended tech stack summary

| Layer | Choice | Alternatives considered |
|---|---|---|
| Collector | **Rust** (axum, rdkafka) | Go (simpler hiring), Node (too slow at the edge) |
| Log | **Redpanda** (self-host or BYOC) or **MSK** | WarpStream (cheapest at high volume, adds ~400 ms latency), Kinesis |
| Stream processing | **Rust/Go consumers** | Flink (for complex stateful work later), Kafka Streams |
| Analytics DB | **ClickHouse** (Cloud to start, self-host at scale) | Druid/Imply, Pinot/StarTree, Tinybird, BigQuery |
| Real-time cache | **Redis** (or Valkey) | DragonflyDB |
| Archive | **S3 + Parquet + Iceberg** | Cloudflare R2 (no egress fees), GCS |
| Ad-hoc / cold query | **DuckDB** (embedded) + Athena/Trino | Snowflake/BigQuery external tables |
| Metadata | **Postgres** | — |
| API | **Go** or TypeScript | — |
| Frontend | **React + TS, uPlot, ECharts** | Recharts (too slow for large series), Visx |
| Infra | Kubernetes (EKS) + Terraform | ECS / Fly.io for v0 |

---

## 7. Phased delivery

| Phase | Scope | Scale |
|---|---|---|
| **v0 (4–6 wks)** | Web SDK, Collector, Redpanda (1 node), ClickHouse Cloud, basic insights chart, live event stream | ≤ 10M events/mo |
| **v1** | Enricher with identity, archive to S3/Iceberg, funnels and retention, live tiles over WebSocket, mobile SDKs | ≤ 500M events/mo |
| **v2** | Multi-region (EU), tracking plans and schema governance, GDPR tooling, alerting, cohort sync | ≤ 10B events/mo |

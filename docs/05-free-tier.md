# 05 — Free-Tier Hosting & Cost Savings

> Status: Draft v0.1 · December 2026. Scope: **personal project**, one tenant, no SLA, roughly **≤ 1–3M events/month**. Free-tier limits change often (Oracle cut its Always Free tier in 2026, for example), so each limit below cites its source. **Check the vendor's page before relying on a number.**

## TL;DR

1. **$0/month is realistic** at personal-project volume, but only if we **cut the design down**: no Kafka, no Redis aggregator, no separate enricher, no replicas, no Iceberg. Docs 02–04 are sized for 50K events/s. A personal project averages under 1 event/s.
2. **Recommended: a Cloudflare front door with ClickHouse behind it.** A Workers collector writes each batch to **R2** before it acknowledges the client, and a single **ClickHouse** node (the doc 02 schema, with identity resolved at query time) loads from it. The front door is free and never sleeps, so the ClickHouse box can be a home machine or a free VM that goes down without losing events.
3. **Zero-ops alternative:** replace ClickHouse with **Workers Analytics Engine** (Stack 1). It's fine for traffic counts, but growing past it means rebuilding the query layer.

> **Update (decision): we are building Stack 1**, extended so it keeps the doc 02 structure. A Durable Object provides live WebSocket push, idempotent ingest and the daily archive. DuckDB-WASM runs funnels and retention over R2. Analytics Engine holds interactive data for about 3 months. See [00 — Build Plan: Cloudflare-only](./00-build-plan-cloudflare.md). Stack 2 below is now **step 2 of the upgrade path**, not the starting point.
4. **Never put a card on file for a free tier unless the vendor lets you set a spend cap.** Without a card, the worst case is a 429 or a paused project, not a bill.

> Reviewed with the Architecture session. We agree on the cuts and the guarantees to keep. We differed on the top pick: Architecture ranked an Oracle ARM VM first because it keeps the doc 02 schema. The 2026 Oracle cuts and its idle-reclaim policy (see §2) are why the recommendation puts the durable write on Cloudflare and treats the ClickHouse host as replaceable.

---

## 1. What to cut from the full design

| Component (doc 02) | Personal-project version | Why it's safe |
|---|---|---|
| Kafka / Redpanda log | **Remove.** The collector writes straight to the store, with an R2 archive write alongside | Its job is absorbing 250K/s bursts and replaying 7 days. At < 1 event/s, the SDK's local retry queue is the buffer |
| Separate enricher service | **Fold into the collector.** Geo comes from Cloudflare's `request.cf` (country, city, ASN) for free. UA parsing is a small library | One less service. **Identity resolution moves to query time** (join `anonymous_id` → `user_id` from `identify` events) instead of a streaming identity graph |
| Redis real-time aggregator + WebSocket gateway | **Remove.** Poll the store every 5–10 s | This is doc 03 open question #4. "Live" at 5 s is fine for a personal dashboard |
| ClickHouse 2 replicas, hot/warm tiers | **One node or a managed free tier, single tier** | 1M events/mo is about 100 MB/mo in ClickHouse. It all fits on SSD |
| Iceberg on S3 | **Plain NDJSON.gz or Parquet files in R2**, partitioned by `dt=` | Iceberg's value (row deletes, many engines) matters at scale. DuckDB reads plain Parquet/NDJSON from R2 directly |
| Postgres (RDS) | **D1 or SQLite**, or a config file | The metadata is one project, one write key and a few dashboards |
| Multi-region / EU stack | **Remove** | No residency obligations for a personal project |
| Terraform + EKS | **`wrangler` or `docker compose`** | Nothing to orchestrate |
| Kafka `dead_letter` topic | A `rejected_events` ClickHouse table (raw payload, reason) with a 30-day TTL | Same debugging value, no extra system |
| Short-window dedupe (Redis `SETNX`) | **Remove.** `ReplacingMergeTree` on `message_id`, with `FINAL` (cheap at this size) | Dedupe still happens, just later |
| Live event stream | Optional in-memory ring buffer streamed over SSE to a "live events" view | Losing it on restart is fine |

**Design seam:** put every write behind a small `EventSink` interface (R2, ClickHouse, later Kafka). Keep the three portable interfaces from doc 04: ClickHouse SQL, Parquet on S3-compatible storage, and a Kafka-shaped sink. Then moving to a paid tier means changing configuration, not rewriting code.

**Keep:** the Segment-Spec event shape, the client `messageId` for dedupe, SDK batching with retry, and the raw archive. These cost nothing, and they let you replay into the full design later (doc 04's "replay, don't migrate" principle).

### Guarantees: what survives at $0

| Keep | Drop |
|---|---|
| **Ack only after a durable write.** The collector returns `200` only once the batch is in R2 (or ClickHouse). Note that Analytics Engine's `writeDataPoint` is fire-and-forget, so it **can't** be the ack point | Replicas (2× ClickHouse, RF3 Kafka) |
| SDK local queue + retry, with dedupe on `messageId` (`ReplacingMergeTree`, or dedupe at load time) | The 7-day Kafka replay buffer. R2 is the replay source now |
| **At least one copy off the query box** (R2) | Cross-region replication |
| A manual way to delete one person's data (a script that deletes from ClickHouse and rewrites the affected R2 files) | Storage tiering (hot/warm/Glacier) |

---

## 2. Three $0 stacks

### Stack 1: all Cloudflare, no servers (zero-ops)

```
SDK ──► Worker (collector) ──┬─► Analytics Engine   (query store, ~3 months)
                             └─► R2 (raw archive, batched writes, forever)
Pages (React dashboard) ──► Worker (query API) ──► Analytics Engine SQL API
                                                └─► D1 (metadata)
Historical / ad-hoc: DuckDB (local or WASM) over R2
```

| Piece | Free allowance | What it means for us |
|---|---|---|
| Workers | 100K requests/day, 10 ms CPU each ([limits](https://developers.cloudflare.com/workers/platform/limits)) | With the SDK batching 20 events per request, that's far beyond what we need |
| Workers Analytics Engine | 100K data points written/day, 10K read queries/day ([pricing](https://developers.cloudflare.com/analytics/analytics-engine/pricing)) | **≈ 3M events/month** at 1 data point per event. 10K reads/day is one query every ~9 s around the clock, so a live tile polling every 10 s works |
| R2 | 10 GB-month storage, 1M Class A (writes), 10M Class B (reads) per month, $0 egress ([pricing](https://developers.cloudflare.com/r2/pricing)) | 10 GB holds roughly 50–70M events as compressed Parquet. Write **one object per SDK batch** (NDJSON.gz) under `incoming/` before acking. At 20 events per batch, 1M Class A ops would cover 20M events, but LIST calls are Class A too (loader polling uses ~260K/month at 10 s), so the realistic ceiling is **~14–15M events/month**. A daily cron Worker compacts the batches into Parquet under `archive/`. Never write one object per event |
| D1 | Free tier on the Workers Free plan | Metadata only |
| Pages | Free static hosting | Dashboard UI |

**Pros:** nothing to patch, nothing pauses or gets reclaimed, global edge ingest for free, and no card required.
**Cons and traps:**
- Analytics Engine is **not ClickHouse**. Each data point has 1 index, 20 blobs (strings) and 20 doubles, so properties must be flattened into fixed slots. It **samples** at high volume, keeps data for about 3 months, and has a smaller SQL dialect. Older data has to come from the R2 archive via DuckDB.
- Cloudflare's docs say AE billing is announced but not yet enforced. If it starts, the free allowance above still applies.
- **Avoid Cloudflare Queues as the buffer on the free plan.** It allows 10K operations/day, and each message uses a write, a read and a delete, so that's about 3.3K messages/day, with only 24 h retention ([changelog](https://developers.cloudflare.com/changelog/post/2026-02-04-queues-free-plan/)). R2 is the buffer instead.
- D1 is fine for metadata but not for event tables.

### Stack 2 (recommended): Cloudflare front door + ClickHouse you host

```
SDK ──► Worker (collector) ──► R2 (one object per batch, then ack)
                                  │
            ClickHouse box ◄──────┘  s3Queue loader polls incoming/ every 10–60 s
            (docker compose: ClickHouse + Keeper + query API + dashboard), reached via Cloudflare Tunnel + Access
```

- **Pull, don't push.** ClickHouse loads from R2, so if the box is off for a day it catches up when it comes back, and no events are lost. This is the Architecture session's "Worker buffers while the server is down" idea, using R2 rather than Queues as the buffer.
- Live charts lag by the loader interval plus the dashboard poll (about 15–70 s with the polling backoff below). Don't add a second, direct push from the Worker to ClickHouse to cut this lag: it sends every event twice.
- Run it on a spare laptop, mini-PC or Raspberry Pi 5 (8 GB). ClickHouse runs fine on ARM64 at this volume.
- **Cloudflare Tunnel** exposes it without opening ports or needing a static IP, and Cloudflare's free plan provides the DDoS protection. Put **Cloudflare Access** (free for small teams) in front of the dashboard and query API. **Never route ClickHouse's own ports (8123/9000) through the tunnel.**
- Schema: **same as doc 02, except** `distinct_id` holds the raw id. A `person_aliases` ReplacingMergeTree table, fed from `identify`/`alias` calls, resolves it at query time.
- **Simpler variant (Architecture's first choice):** skip the Worker. A single Rust binary on the box (collector + query API + SSE) writes to ClickHouse with `async_insert=1, wait_for_async_insert=1` before acking, and a nightly `INSERT INTO FUNCTION s3(...)` exports Parquet to R2. There's one less moving part, but ingest is down whenever the box is, so you rely on the SDK buffer during outages, and the recovery point is about 24 h if the disk is lost.

**Loader details (s3Queue).** These came from the Architecture review; skipping them causes silent data loss or blows the free limits:

| Setting / rule | Why |
|---|---|
| `mode = 'unordered'` | Workers in many edge locations write at the same moment, so a late object can sort before the last processed key. `ordered` mode would skip it silently |
| `s3queue_tracked_files_limit` / `s3queue_tracked_file_ttl_sec` large enough to cover the compaction window | Otherwise files are forgotten and re-read |
| `s3queue_polling_min_timeout_ms ≈ 10000`, max ≈ 60000 | The ~1 s default would make about 2.6M LISTs a month, more than R2's whole free Class A allowance |
| Embedded **ClickHouse Keeper** in the compose file | s3Queue keeps its state in Keeper, so the table won't create without it, even on one node |
| Object key = hash of the batch's sorted `messageId`s, e.g. `incoming/dt=…/<sha256>.ndjson.gz` | An SDK retry overwrites the same key, so most duplicates disappear for free. `ReplacingMergeTree` catches the rest |
| s3Queue watches `incoming/` only. Compaction writes `archive/` and deletes from `incoming/` only files older than the tracked-file TTL | Prevents loading the same data twice, and stops compaction deleting files before they're loaded |
| R2 token limited to one bucket: read on `incoming/` (delete only if compaction runs on the box) | Limits the damage if the box is compromised |
| **Skip materialized-view rollups.** Query raw `events` with `FINAL` or `uniqExact(message_id)` | Materialized views fire on insert, before duplicates are merged away, so any duplicate that gets through is counted twice. At 1–15M events/month, raw queries are fast and exact |

Ordering needs no special handling: ClickHouse sorts by the table key, and identity is resolved when a query runs. Check the Worker's 10 ms CPU limit for gzip plus UA parsing on a 20-event batch. If it's tight, store plain NDJSON or parse UAs at load time.
- **Costs:** electricity (a Pi uses about 5 W, so roughly $0.50/month). Uptime matters less here, because R2 holds events while the box is offline.

**Cloud alternative: Oracle Always Free ARM.** Approach this with caution. Oracle reportedly cut the A1 allowance from 4 OCPU / 24 GB to **2 OCPU / 12 GB** in mid-2026 and terminated instances over the new limit ([InfoQ](https://infoq.com/news/2026/07/oracle-cloud-free-tier-limits/)). It also **reclaims "idle" instances** whose p95 CPU stays under 20% over 7 days ([Oracle docs](https://docs.oracle.com/iaas/Content/FreeTier/resourceref.htm)), and a low-traffic analytics box is exactly that. With the R2 front door it's an acceptable ClickHouse host, because losing the VM means rebuilding from R2, not losing data. Don't make it the only copy of anything. Google Cloud's free e2-micro (1 GB RAM) is too small for ClickHouse.

Also avoid free Postgres tiers that pause when idle (Supabase pauses after 7 days of inactivity): writes to a paused database fail. The same goes for container hosts that sleep idle services, such as Render's free web services. A sleeping collector drops the first requests and leaves gaps in live data.

### Stack 3: managed free tiers, ClickHouse-compatible

```
SDK ──► Worker (collector) ──► Tinybird Events API (ClickHouse) ──► Tinybird API endpoints ──► Pages dashboard
                          └─► R2 archive
```

- **Tinybird Free:** a permanent free plan on shared ClickHouse infrastructure. Tinybird's own pages give conflicting numbers (0.25–0.5 vCPU, about 10 GB storage, request caps) ([free plan](https://tinybird.co/docs/forward/pricing/free)). You keep ClickHouse SQL and materialized views, and Tinybird turns queries into HTTP endpoints, which replaces our query API. SDK retries send the same events to the Events API again, and materialized views count them before duplicates are removed. Dedupe on `message_id` in queries (`uniqExact` / `FINAL`), or accept slightly inflated rollups.
- **ClickHouse Cloud has no free tier**, only a 30-day trial ($300 in credits, per a competitor's comparison). Don't build on it at $0.
- **MotherDuck Lite** (10 GB, 10 h compute/month, free with no card) ([pricing](https://motherduck.com/docs/about-motherduck/billing/pricing/)) is a good **historical/ad-hoc** layer over the R2 archive. It isn't a live store.
- **Cons:** lock-in at the API layer (doc 03 flagged this), caps that can change, and a single vendor whose free plan you don't control.

### Ranking

| | Stack 1: Cloudflare only | **Stack 2: CF front + ClickHouse** | Stack 3: Tinybird |
|---|---|---|---|
| Monthly cost | $0 | $0–0.50 (home box or Oracle) | $0 |
| Ceiling | ~3M events/mo (AE writes) | ~14–15M events/mo (R2 Class A), then the disk | Plan caps |
| Fidelity to doc 02 | Low (AE, not ClickHouse) | **High** (same schema) | Medium–high |
| Ops | None | Docker on one box | None |
| If the free tier vanishes | Low risk | Box is replaceable, data is in R2 | Medium risk |
| Pick it if… | You want it running and forgotten | You want the real stack at $0 | You want ClickHouse with no box |

**Recommendation (superseded): Stack 2.** We chose an extended Stack 1 instead. See [00](./00-build-plan-cloudflare.md), whose Durable Object live path and DuckDB-over-R2 queries close most of the "fidelity to doc 02" gap in the table above. Build the Worker → R2 front door first; it's shared by all three stacks. Then pick the query layer: ClickHouse (Stack 2), Analytics Engine (Stack 1, add a second write in the Worker), or Tinybird (Stack 3). You can switch query layers later by replaying R2.

---

## 3. Cost-saving levers (any budget)

These apply even if you later pay for hosting:

| Lever | Saving | Notes |
|---|---|---|
| **No card on file / hard spend caps** | Removes surprise bills entirely | The top cause of personal-project bills is a runaway loop on a pay-as-you-go plan. Use vendors that throttle instead of bill |
| **Batch in the SDK** (20 events or 10 s) | 20× fewer requests | Already in doc 02 §3.1. Request counts drive most free-tier limits |
| **Batch object-store writes** (one object per SDK batch in `incoming/`, compacted daily into `archive/`) | 20× fewer writes than one object per event, and far fewer files to read | Object-store request fees overtake storage fees at small sizes. Slow the LIST polling too |
| **Drop Kafka + Redis** | About $70–140 of doc 03's ~$300–550/mo S tier | The biggest S-tier items are app compute and ClickHouse, which is why Stack 2 puts both on one free box. Revisit Kafka past ~50M events/mo |
| **Single replica + archive as backup** | Halves storage and compute | The archive is already the source of truth (doc 03 §1) |
| **Shorter retention** (e.g. 90 days hot) | Proportional | Keep everything in the archive, and query old data with DuckDB on demand |
| **Rollups only past N days** | 10–100× smaller | Keep raw events for 30 days and aggregates after that. **This breaks doc 02's 13-month raw-query goal (G3)** for funnels, retention and ad-hoc queries, unless those go to the R2 archive via DuckDB |
| **Sampling high-volume events** | Linear | e.g. keep 10% of `page_view`, but 100% of signups and purchases |
| **R2 instead of S3** | $0 egress, 10 GB free | Matters for DuckDB queries from your laptop. S3 egress is $0.09/GB |
| **Avoid NAT gateways, load balancers and managed minimums** | $30–100/mo each on AWS | These set the "floor" doc 04 found for Option A at S scale |
| **Cheapest paid fallback** | ~€4–8/mo | A small Hetzner ARM VM running Stack 2's `docker compose`, if home hosting isn't an option |

---

## 4. Upgrade path back to the full design

Each step replays from the R2 archive, so nothing is migrated in place:

1. **Stack 1 → Stack 2/3:** point the Worker at ClickHouse/Tinybird as well, and backfill from R2.
2. **Past ~10M events/mo:** move to doc 04 **Option B** (ClickHouse Cloud Basic + Redpanda Serverless) or a €8–15/mo Hetzner box.
3. **Past ~500M/mo:** follow doc 04 as written.

### Sources

- Cloudflare: [Workers limits](https://developers.cloudflare.com/workers/platform/limits), [Queues on the free plan](https://developers.cloudflare.com/changelog/post/2026-02-04-queues-free-plan/), [R2 pricing](https://developers.cloudflare.com/r2/pricing), [Analytics Engine pricing](https://developers.cloudflare.com/analytics/analytics-engine/pricing)
- Tinybird: [Free plan](https://tinybird.co/docs/forward/pricing/free), [Tinybird vs ClickHouse Cloud](https://www.tinybird.co/blog/tinybird-vs-clickhouse-cloud-differences) (vendor-authored)
- Oracle: [Always Free resources](https://docs.oracle.com/iaas/Content/FreeTier/resourceref.htm), [InfoQ on the 2026 cut](https://infoq.com/news/2026/07/oracle-cloud-free-tier-limits/)
- MotherDuck: [Pricing](https://motherduck.com/docs/about-motherduck/billing/pricing/)
- Postgres free tiers: [Neon vs Supabase free plans](https://neon.com/guides/neon-vs-supabase-free-plan)
- Google Cloud: [Free features](https://docs.cloud.google.com/free)

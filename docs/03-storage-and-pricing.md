# 03 — Storage, Persistence & Pricing Trade-offs

> Prices: list prices, US East region, December 2026, mostly from third-party pricing trackers (sources at the bottom). They are approximate. **Check each vendor's official page before committing a budget.** Every cost model below states its assumptions so you can rerun the numbers.
>
> **Current plan:** we start on Cloudflare's free plan ([00](./00-build-plan-cloudflare.md)), with R2 as the buffer and archive, Analytics Engine as the interactive store, and a Durable Object for live data. The tiers and costs below apply once we scale out to the [doc 02](./02-architecture.md) design.

## TL;DR

1. **Storage is cheap; compute and query patterns are what cost money.** One million events take about 100 MB in ClickHouse, which is about $0.0025/month on ClickHouse Cloud storage. The bill comes from always-on query compute, the streaming log, and engineers.
2. **Use four tiers:** Redis (minutes) → ClickHouse on SSD (30 days) → ClickHouse on S3-backed disk (13 months) → Parquet/Iceberg on S3 (forever, the source of truth).
3. **ClickHouse is the recommended primary store.** It is sub-second on billions of rows, ingests in seconds, uses open formats, and lets us start managed and move to self-hosted. BigQuery and Snowflake are good warehouses but **poor backends for high-refresh dashboards**, because they bill per scan or per running warehouse.
4. **Building our own beats buying above roughly 500M–1B events/month**, or sooner if real-time and custom features are core to the product. Below that, a vendor (PostHog, Amplitude) costs less than the engineering time.

---

## 1. Storage tiers

| Tier | Technology | Holds | Query latency | Approx. $/TB-month | Persistence |
|---|---|---|---|---|---|
| **T0 Live** | Redis / Valkey (in-memory) | Last 15 min of pre-aggregated counters | < 10 ms | **~$11,000** (ElastiCache memory ≈ $11/GB) | Volatile. Rebuildable from Kafka |
| **T1 Hot** | ClickHouse on local NVMe / gp3 SSD | 0–30 days, full detail | 50–500 ms | ~$80–160 (gp3 $0.08/GB × replicas), *or* $25.30 on ClickHouse Cloud | Replicated (2×) |
| **T2 Warm** | ClickHouse on S3-backed disk (TTL move) | 30 days – 13 months | 0.5–5 s | ~$23 (S3 Standard) | Durability of S3 (11 nines) |
| **T3 Archive** | Parquet + Iceberg on S3 / R2 | Everything, forever (raw) | 5 s – minutes (DuckDB / Athena / Trino) | $23 → **$4** (Glacier Instant Retrieval after 90 d) | Source of truth. Cross-region replicated |
| **Buffer** | Kafka / Redpanda | Last 7 days of raw events | n/a (replay only) | ~$100–300 (broker disks × RF3) | Replicated 3×, `acks=all` |

### Why this shape?

- **Compression does most of the work.** An event is about 1 KB as JSON on the wire. In ClickHouse, with columnar storage, `LowCardinality`, and ZSTD, it compresses to about **80–150 bytes** (8–12× smaller). Parquet+zstd lands at about 120–200 bytes.
- **Memory is about 500× the price of S3 per TB**, so T0 holds only aggregates for a few minutes.
- **The archive is the durability anchor.** ClickHouse and Kafka can both be rebuilt from it, so we don't need to pay for heavy backups of ClickHouse itself. Daily ClickHouse snapshots are only there to speed up recovery.

---

## 2. Analytics database options

| Option | Real-time ingest | Dashboard query speed | Pricing model | Ops burden | Verdict |
|---|---|---|---|---|---|
| **ClickHouse Cloud** | ~1–5 s (ClickPipes / Kafka) | Sub-second on billions of rows | Compute ~$0.22–0.39 per unit-hour (8 GiB / 2 vCPU) by tier, storage **$25.30/TB-mo**, billed separately per minute, idle scaling | Low | ✅ **Start here** |
| **ClickHouse self-hosted** | Same | Same | EC2 + EBS + S3 only. About 40–60% below Cloud at scale | Medium–High (Keeper, upgrades, rebalancing) | ✅ **Move here past ~5B events/mo** |
| **Tinybird** (managed ClickHouse + API layer) | ~1–2 s | Sub-second | vCPU-based plans from about $25/mo (Developer), then enterprise | Very low | Good for a fast v0. Adds lock-in at the API layer |
| **Apache Druid / Imply Polaris** | < 1 s (native Kafka) | Sub-second at very high concurrency | Polaris from about $100/mo, metered ingest $/GB, storage $/GB-mo | High (many node types) | Strong for very high concurrency. Harder to run |
| **Apache Pinot / StarTree** | < 1 s | Sub-second, built for user-facing analytics | Quote-based | High | Similar to Druid |
| **BigQuery** | Seconds (Storage Write API: $0.025/GiB, first 2 TiB/mo free) | 1–10 s | **$6.25/TiB scanned** on-demand, *or* slots at $0.04–0.10/slot-hour. Storage about $0.02/GiB active, $0.01 long-term (logical) | Very low | ⚠️ Ad-hoc and warehouse use only, **not** for live dashboards |
| **Snowflake** | ~1 min (Snowpipe Streaming is faster) | 1–10 s, warehouse cold starts | ~$2/credit (Standard), XS warehouse = 1 credit/hr, storage ~$23/TB-mo | Low | ⚠️ Same as BigQuery. Keep as a downstream export target |
| **Postgres + TimescaleDB** | Immediate | Fine to about 100M rows, slows after | Timescale Cloud from about $30/mo | Low | OK for a prototype. Hits a wall quickly |

### The scan-pricing trap (why not BigQuery for dashboards)

One 20-tile dashboard set to auto-refresh every 5 minutes, where each tile scans 2 GB:

```
20 tiles × 12/hr × 24 h × 30 d × 2 GB ≈ 345 TB scanned/month
345 TiB × $6.25 ≈ $2,150 / month   ← for ONE dashboard left open
```

Now multiply by every customer's open dashboards. ClickHouse serves the same queries from a fixed-cost cluster, with result caching. BigQuery slot reservations cap the cost (100 slots × $0.04 × 730 h ≈ $2.9K/mo) but latency still won't meet live-chart targets.

---

## 3. Streaming log options

| Option | Latency | Cost profile | Notes |
|---|---|---|---|
| **Redpanda** (self-hosted or BYOC) | ~ms | Fewer, larger nodes. No ZooKeeper or JVM | Kafka API. Simple to run. **Recommended for v0–v1** |
| **Amazon MSK (Provisioned)** | ~ms | ~$0.21/broker-hr and up (Express brokers ~$0.41–13/hr) + storage | Fully managed on AWS. Predictable |
| **WarpStream / AutoMQ** (diskless, on S3) | ~400 ms–1 s | Cheapest at high volume. Little cross-AZ traffic | Good fit for the *archive* path at 10B+/mo. Latency is tolerable for us because live tiles read the aggregator |
| **Confluent Cloud** | ~ms | Highest list price | Rich ecosystem. Usually overkill |
| **Kinesis** | ~70–200 ms | Per-shard-hour + PUT units | AWS-native but not the Kafka API. Rules out ClickHouse's Kafka engine |

**Cross-AZ traffic** ($0.01–0.02/GB each way on AWS) is the hidden Kafka cost at scale: producers to leaders in other zones, plus RF3 replication on self-run clusters. Mitigate it with rack-aware producers and consumers (fetch-from-follower), or a diskless log.

---

## 4. Object storage (archive) options

| Option | Storage $/GB-mo | Egress | Requests | Best for |
|---|---|---|---|---|
| **S3 Standard** | $0.023 (first 50 TB) | $0.09/GB to the internet | PUT ~$5/M, GET ~$0.40/M | Default, 0–90 days |
| **S3 Glacier Instant Retrieval** | **$0.004** | Same + retrieval fee | Higher per request, 90-day minimum | Archive older than 90 days (still millisecond access) |
| **S3 Intelligent-Tiering** | Tier rates + monitoring fee | Same | — | When access patterns are unknown |
| **Cloudflare R2** | $0.015 (**rising to $0.0185** on 1 Jan 2027 for new subscriptions and 15 Mar 2027 for existing ones) | **$0** | Class A $4.50/M, Class B $0.36/M | Multi-cloud setups, or customers who export a lot of raw data |

**Format:** Parquet + zstd, written as an **Apache Iceberg** table. Iceberg gives us schema evolution, row-level deletes (GDPR), time travel, and readers in DuckDB, Trino/Athena, Spark, Snowflake, BigQuery, and ClickHouse (`iceberg()` table function). Keep target files at about 128–512 MB and compact small files hourly.

---

## 5. Cost model at three scales

**Assumptions:** 1 KB average raw event. 100 B/event in ClickHouse. 150 B/event in Parquet. 13-month ClickHouse retention. Archive kept forever (year-3 shown). 2 ClickHouse replicas. Peak traffic at 10× average. AWS us-east-1 list prices. Excludes engineering salaries (covered in §6).

| | **S — Startup** | **M — Growth** | **L — Scale** |
|---|---|---|---|
| Events / month | 10M | 500M | 10B |
| Avg / peak events/s | 4 / 40 | 190 / 2K | 3.9K / 40K |
| Raw ingress / month | 10 GB | 500 GB | 10 TB |
| ClickHouse data (13 mo) | 13 GB | 650 GB | 13 TB |
| Archive size (year 3) | 54 GB | 2.7 TB | 54 TB |
| **ClickHouse** | $70–160 (Cloud Basic, 1 unit, idle scaling) | $900–1,800 (Cloud Scale, ~4–8 units) | $5K–10K (Cloud) **or** ~$5.5K self-hosted (6× r7i.4xlarge + gp3 + S3 warm) |
| **Streaming log** | $50–100 (1 Redpanda node or serverless) | ~$500 (3-broker MSK/Redpanda) | $2K–3K (6 brokers, or WarpStream) |
| **Archive storage** | < $5 | ~$20–60 | ~$300 with Glacier IR tiering (≈ $1,240 if left in S3 Standard) |
| **App compute** (collector, enricher, aggregator, API, gateway) | $100–200 | $500–800 | $2K–4K |
| **Redis + Postgres** | $40–80 | ~$200 | ~$800 |
| **Network / misc.** | ~$20 | ~$100 | $500–1,500 (cross-AZ, NAT, LB) |
| **Infra total / month** | **~$300–550** | **~$2.2K–3.5K** | **~$11K–20K** |
| Infra cost per 1M events | ~$30–55 | **~$4–7** | **~$1.1–2** |

### Vendor comparison at the same volumes (list price, approximate)

| | S (10M) | M (500M) | L (10B) |
|---|---|---|---|
| Mixpanel Growth (~$0.28 / 1K events) | ~$2.5K/mo | Enterprise quote (list rate ≈ $140K) | Enterprise quote |
| Amplitude | Plus, ~$700/mo | Growth/Enterprise quote ($22K–70K+/yr reported) | Enterprise quote |
| PostHog (tiered usage pricing) | ~$300–450/mo | ~$10K–15K/mo | Enterprise quote |
| **Self-built (infra only)** | ~$300–550/mo | ~$2.2K–3.5K/mo | ~$11K–20K/mo |

---

## 6. Build-vs-buy break-even (the honest version)

Infrastructure is the small number. A system like this needs about **1.5–3 engineers** to build in year one and **~1 FTE** to run (on-call, upgrades, schema work). At a fully loaded $15K–20K per FTE per month:

| Scale | Vendor | Self-built (infra + ~1 FTE to run) | Who wins on cost alone |
|---|---|---|---|
| S | $300–2.5K | $15K–20K | **Vendor**, by a wide margin |
| M | $1K–15K | $17K–24K | **Vendor**, roughly break-even with Mixpanel/Amplitude at enterprise list |
| L | $30K–150K+ (negotiated) | $26K–40K | **Self-built** |

**So we build if at least one of these holds:**
- Analytics *is* the product (we're selling it, or embedding it for our customers), or
- Real-time requirements (< 2 s) and custom visualizations aren't available from vendors, or
- We expect to pass about 1B events/month, or we need data ownership or residency that vendor contracts don't give us.

Otherwise, use PostHog (open source and self-hostable) or Amplitude, and keep our own **archive** in S3/Iceberg so we're never locked in.

---

## 7. Persistence and durability decisions

| Decision | Choice | Trade-off |
|---|---|---|
| When to ack the client | After Kafka `acks=all`, `min.insync.replicas=2` | +5–15 ms latency in exchange for no loss on broker failure |
| Delivery semantics | At-least-once + `messageId` dedupe | Rare transient duplicates before merges. Use `FINAL`/`argMax` for billing-grade counts |
| Kafka retention | 7 days on `raw_events` | Bigger disks, but a week to catch and replay processor bugs |
| ClickHouse replication | 2 replicas per shard | Twice the hot storage. Survives one node failing |
| ClickHouse backups | Daily snapshot to S3 (7 kept) | Speeds up recovery. The real backup is the Iceberg archive |
| Archive replication | S3 Cross-Region Replication | About 2× archive cost. Survives a region outage |
| Archive tiering | Standard → Glacier IR at 90 d | About 80% cheaper. 90-day minimum and per-GB retrieval fee |
| Hot → warm in ClickHouse | TTL move at 30 d to S3-backed disk | Warm queries are 2–10× slower. Hot SSD footprint drops about 13× |
| ClickHouse retention | 13 months (year-over-year comparisons) | Older data goes to DuckDB/Athena over the archive |
| GDPR deletes | ClickHouse lightweight deletes + Iceberg row deletes, nightly/weekly batches | Fits the 30-day SLA. Avoid per-request mutations |

---

## 8. Open questions

1. **Managed or self-hosted ClickHouse at v1?** Recommendation: Cloud until infra spend passes about $8K/mo, then re-evaluate.
2. **Multi-tenant cluster or one cluster per customer?** Recommendation: shared cluster with `project_id` first in the sort key, plus dedicated clusters as an enterprise add-on.
3. **AWS or GCP?** The design is cloud-neutral. On GCP, swap S3 for GCS and MSK for Redpanda BYOC.
4. **Is sub-second live latency required?** If 5 s is acceptable, drop the Redis aggregator and poll ClickHouse rollups (one fewer component).

---

### Sources

- ClickHouse Cloud pricing: [devshot](https://devshot.co/blog/clickhouse-cloud-pricing), [getbeton](https://www.getbeton.ai/blog/clickhouse-pricing-teardown/), [chronicle](https://chronicle.fi/product/clickhouse-cloud), [Tinybird: self-hosting cost](https://www.tinybird.co/blog/self-hosted-clickhouse-cost)
- BigQuery pricing: [usage.ai](https://www.usage.ai/blogs/gcp/bigquery-pricing/), [masthead](https://mastheadata.com/bigquery/pricing), [stackscored](https://www.stackscored.com/pricing/data-warehouse/bigquery/), [datastudios](https://www.datastudios.org/post/bigquery-pricing-on-demand-per-tib-vs-editions-slot-hours)
- Snowflake: [Credit consumption table](https://snowflake.com/legal/creditconsumptiontable), [Orb pricing atlas](https://www.withorb.com/pricing-atlas/snowflake), [Finout](https://www.finout.io/blog/the-complete-guide-to-snowflake-pricing-2025)
- S3: [CloudZero](https://www.cloudzero.com/blog/s3-pricing/), [costgoat](https://costgoat.com/pricing/amazon-s3), [cloudburn](https://cloudburn.io/blog/amazon-s3-pricing)
- Cloudflare R2: [Upstash KB](https://upstash.com/kb/cloudflare-r2-pricing-in-2026-storage-operations-and-real-monthly-bills), [R2 2027 price change](https://mlq.ai/news/cloudflare-raises-r2-storage-price-23-in-2027-while-keeping-egress-free/)
- Streaming: [Redpanda vs MSK](https://redpanda.com/compare/redpanda-vs-amazon-msk), [AutoMQ comparison](https://www.automq.com/blog/confluent-vs-msk-vs-redpanda-vs-warpstream-vs-automq), [tech-insider](https://tech-insider.org/confluent-vs-msk-vs-redpanda-2026) (vendor-authored; read critically)
- Real-time OLAP: [Tinybird pricing](https://tinybird.co/pricing), [Imply Polaris pricing](https://imply.io/pricing)
- Vendor analytics pricing: see [01 — Platform Landscape](./01-platform-landscape.md#sources)

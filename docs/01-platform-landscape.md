# 01 — Platform Landscape: What We Can Learn From Existing Tools

> Research snapshot: December 2026. Pricing comes mostly from third-party pricing trackers that disagree with each other in places. Check each vendor's official pricing page before using any figure in a budget.

This doc collects the reference docs for the main analytics and tracking platforms. It also records the design decisions worth copying, or avoiding, in our own system.

---

## 1. Reference documentation index

| Platform | What to read | Why it matters to us |
|---|---|---|
| **Amplitude** | [HTTP V2 API](https://amplitude.com/docs/apis/analytics/http-v2) · [Batch Event Upload API](https://amplitude.com/docs/apis/analytics/batch-event-upload) · [Batching & retries](https://amplitude.com/docs/apis/analytics/http-api-batching-retries) · [Which API should I use?](https://amplitude.com/docs/en/faq/api-choice) | Industry-standard ingestion contract: batching, `insert_id` dedupe, 429/5xx backoff |
| **PostHog** | [How PostHog works](https://posthog.com/docs/how-posthog-works) · [Ingestion pipeline](https://posthog.com/docs/how-posthog-works/ingestion-pipeline.md) · [ClickHouse at PostHog](https://posthog.com/docs/how-posthog-works/clickhouse) · [Handbook: data ingestion](https://posthog.com/handbook/engineering/clickhouse/data-ingestion) | An open-source reference architecture (Rust capture → Kafka → ClickHouse) closest to what we'll build |
| **Segment (Twilio)** | [The Spec](https://www.twilio.com/docs/segment/connections/spec) · [Common fields](https://www.twilio.com/docs/segment/connections/spec/common) · [Track](https://www.twilio.com/docs/segment/connections/spec/track) | De-facto event *schema* (identify / track / page / screen / group / alias). Adopting it gives us SDK and integration compatibility |
| **Mixpanel** | [Docs home](https://docs.mixpanel.com/) · [Segment integration](https://docs.mixpanel.com/docs/tracking/integrations/segment) | Per-event pricing benchmark. Strong funnels and retention UX to learn from |
| **ClickHouse** | [ClickHouse docs](https://clickhouse.com/docs) | Our proposed primary analytics store (see [03](./03-storage-and-pricing.md)) |
| **Tinybird / Imply (Druid)** | [Tinybird pricing](https://tinybird.co/pricing) · [Imply Polaris pricing](https://imply.io/pricing) | Managed real-time OLAP alternatives |

---

## 2. Amplitude: key takeaways

**Ingestion contract** (from the HTTP V2 and Batch docs):

- `POST /2/httpapi`: up to **2,000 events per request** and under 1 MB per request. Amplitude recommends it for real-time data.
- `POST /batch`: up to a **20 MB** payload and 2,000 events per batch. Amplitude recommends it for backfills, migrations, and any single device sending more than about 30 events per second.
- **Deduplication:** each event carries an `insert_id`. Amplitude drops a repeated `insert_id` seen in the last **7 days**, so clients can retry safely.
- **Retries:** clients retry 429 and 5xx responses with exponential backoff.
- US and EU ingestion hosts are separate, for data residency.

**Pricing (Dec 2026, third-party sources):**

- Free: about 2M events per month.
- Plus: event-based self-serve pricing up to about 70M events per month. Reported price points range from about $94/mo at 3M events to about $5.9K/mo at 70M. Sources disagree here.
- Growth and Enterprise: sales quote. Third-party estimates put Growth at **$22K–$70K+/yr**.
- Amplitude has moved between MTU-based and event-based billing, and overage can be assessed on both.

**What we copy:** the `insert_id` dedupe window, two ingestion endpoints (real-time and bulk), per-request limits, and regional hosts.

---

## 3. PostHog: the closest reference architecture

From PostHog's architecture docs:

1. **Capture**: a stateless HTTP server written in **Rust** accepts events and writes them to **Kafka** straight away. Kafka is the durability boundary.
2. **Processing**: a separate stage reads Kafka, resolves the *person* from `distinct_id` (identity merge), runs transformations, and writes the enriched event to a second Kafka topic.
3. **Storage**: **ClickHouse pulls from Kafka** using the Kafka table engine. A materialized view feeds a distributed table, which is backed by sharded, replicated `ReplacingMergeTree` tables.
4. **Why pull, not push:** this keeps ingestion working through traffic spikes and short ClickHouse outages, because events wait in Kafka until ClickHouse catches up.

**Pricing (Dec 2026, third-party sources):** 1M events per month free, then usage pricing starting around **$0.00005 per event** with volume tiers. Identified ("person profile") events cost extra, about $0.0002 per event at low volume. There are no seat fees.

**What we copy:** the capture → Kafka → process → Kafka → ClickHouse pipeline, `ReplacingMergeTree` for dedupe, and a stateless capture tier.
**What we do differently:** we add an object-storage archive (Parquet/Iceberg) as the long-term source of truth, and a dedicated real-time push path for live charts.

---

## 4. Segment: adopt the event schema

Segment's Spec defines six call types. Every event needs a `userId` or an `anonymousId`.

| Call | Meaning | Key fields |
|---|---|---|
| `identify` | Who the user is | `userId`, `traits` |
| `track` | What they did | `event`, `properties` |
| `page` / `screen` | Where they are | `name`, `properties` |
| `group` | Account or org membership | `groupId`, `traits` |
| `alias` | Merge identities | `previousId`, `userId` |

Common fields: `messageId`, `timestamp`, `sentAt`, `receivedAt`, `context` (device, OS, app, locale, IP, user agent, campaign).

**Decision:** our wire format is **Segment-Spec compatible**, with Amplitude-style `insert_id` mapped to `messageId`. This lets us accept existing Segment and RudderStack SDKs on day one and makes migrating off Amplitude or Mixpanel straightforward.

---

## 5. Mixpanel: pricing benchmark

- Free: 1M events per month.
- Growth: first 1M events free, then about **$0.28 per 1,000 events** ($0.00028 per event), with volume discounts on the calculator.
- Example: 10M events per month costs about **$2.5K/mo** at list price.
- Enterprise is custom; one estimate puts it around $25K–$30K/yr as a starting point.

---

## 6. Vendor cost at a glance (list price, approximate)

| Monthly events | Amplitude | Mixpanel Growth | PostHog |
|---|---|---|---|
| 1M | Free | Free | Free |
| 10M | ~$700/mo (Plus) | ~$2,500/mo | ~$300–450/mo |
| 500M | Growth/Enterprise quote (likely $5K+/mo) | Enterprise quote (list would be about $140K/mo) | ~$10K–15K/mo (tiered) |
| 10B | Enterprise quote | Enterprise quote | Enterprise quote |

Compare this with the self-built cost model in [03 — Storage & Pricing](./03-storage-and-pricing.md#5-cost-model-at-three-scales). Building our own becomes clearly cheaper somewhere around **100M+ events per month**, *if* we account for engineering and on-call time honestly.

---

## 7. Design principles we take away

1. **Durability first, processing second.** Acknowledge an event to the client only after it is durably in the log (Kafka). Everything downstream can be replayed.
2. **Idempotency over exactly-once.** Use client-generated `insert_id` plus dedupe at storage. Don't pay for distributed transactions.
3. **Columnar OLAP for queries, object storage for history.** No vendor keeps raw history in its hot store forever. Neither will we.
4. **Standard schema at the edge.** Segment-compatible payloads.
5. **Price on events, not seats.** Event volume is what drives cost, so it should drive the price.

### Sources

- Amplitude: [HTTP V2](https://amplitude.com/docs/apis/analytics/http-v2), [Batch](https://amplitude.com/docs/apis/analytics/batch-event-upload), [Batching & retries](https://amplitude.com/docs/apis/analytics/http-api-batching-retries), [HTTP V2 vs Batch](https://amplitude.com/docs/faq/http-v2-api-vs-batch-event-upload-api)
- Amplitude pricing: [userpilot](https://userpilot.com/blog/amplitude-pricing/), [mitzu](https://mitzu.io/post/amplitude-pricing/), [humblytics](https://humblytics.com/blog/amplitude-pricing), [vendr](https://www.vendr.com/marketplace/amplitude)
- PostHog: [Architecture](https://posthog.com/docs/how-posthog-works), [ClickHouse](https://posthog.com/docs/how-posthog-works/clickhouse), [Data ingestion handbook](https://posthog.com/handbook/engineering/clickhouse/data-ingestion)
- PostHog pricing: [flexprice](https://flexprice.io/blog/posthog-pricing-guide), [rybbit](https://rybbit.com/blog/posthog-pricing), [schematic](https://schematichq.com/blog/posthog-pricing)
- Segment: [Spec](https://www.twilio.com/docs/segment/connections/spec), [Common fields](https://www.twilio.com/docs/segment/connections/spec/common), [Track](https://www.twilio.com/docs/segment/connections/spec/track)
- Mixpanel pricing: [seline](https://seline.com/blog/mixpanel-pricing), [humblytics](https://humblytics.com/blog/mixpanel-pricing), [stackscored](https://www.stackscored.com/pricing/product-analytics/mixpanel/)

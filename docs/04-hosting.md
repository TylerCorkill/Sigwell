# 04 — Hosting Options

> Status: Proposal v0.1 · December 2026. The cost figures build on the assumptions in [03 — Storage & Pricing](./03-storage-and-pricing.md#5-cost-model-at-three-scales): 1 KB per raw event, ~100 B per event in ClickHouse, 13-month retention, 2 replicas. They cover **infrastructure only**. Staffing is listed separately. Treat them as planning estimates, not quotes.
>
> **Current plan:** v0 runs entirely on Cloudflare's free plan ([00](./00-build-plan-cloudflare.md)), which replaces Option B below as the starting point. The options here apply from step 3 of [00 §9](./00-build-plan-cloudflare.md#9-upgrade-path-nothing-is-migrated-in-place) onward.

## TL;DR

| Phase | Volume | Hosting | Why |
|---|---|---|---|
| **v0** | ≤ 10M events/mo | **Option B**: separate managed services in one region | Running in days, near-zero ops |
| **v1** | ≤ 500M events/mo | **Option A**: AWS-native managed | Private networking, one bill, no egress between vendors |
| **v2** | billions/mo | **Option C or D**, and optionally **E** for the ClickHouse hot tier | Managed-service markup now costs more than an engineer |

The design is portable across every option because it depends only on three open interfaces: the **Kafka protocol**, **ClickHouse SQL**, and **Parquet/Iceberg on S3-compatible storage**. Moving between options means replaying data from the archive, not migrating it.

---

## Option A: AWS managed

| Component | Service |
|---|---|
| Edge | CloudFront → ALB, or ALB alone |
| Collector, enricher, aggregator, query API, live gateway | ECS on Fargate (start), EKS (once there are more than ~6 services or we need operators) |
| Durable log | Amazon MSK Provisioned (MSK Serverless at low volume) |
| Analytics DB | ClickHouse Cloud on AWS, same region, connected over PrivateLink |
| Cache / pub-sub | ElastiCache (Redis/Valkey) |
| Metadata | RDS Postgres (or Aurora) |
| Archive | S3 + lifecycle to Glacier Instant Retrieval, Cross-Region Replication |
| Infra as code | Terraform + GitHub Actions |

**Pros**
- All traffic stays on the AWS network. ClickHouse Cloud reads MSK over private links.
- IAM, KMS encryption, VPC isolation, and CloudTrail cover most of SOC 2 for us.
- Every component is managed, so on-call is mostly about our own services.

**Cons**
- Managed services cost roughly 30–60% more than self-hosting at scale.
- Cross-AZ data transfer ($0.01–0.02/GB each way) adds up at 10B+ events. Use rack-aware Kafka clients to reduce it.
- Depends on AWS. GCP is an equivalent swap (GKE, Redpanda BYOC, ClickHouse Cloud on GCP, GCS).

---

## Option B: separate managed services

| Component | Service |
|---|---|
| App services | Fly.io, Render, or Railway (containers) |
| Durable log | Redpanda Cloud Serverless |
| Analytics DB | ClickHouse Cloud (Basic tier) |
| Cache / pub-sub | Upstash Redis |
| Metadata | Neon or Supabase Postgres |
| Archive | Cloudflare R2 (no egress fees) |

**Pros**
- Free or near-free tiers across the board. A working stack in days.
- No clusters, no VPCs, no Terraform needed at the start.
- R2's free egress helps if customers export raw data.

**Cons**
- Traffic crosses vendor networks, so we pay egress and add latency. **Pin every vendor to the same cloud region** (for example AWS us-east-1).
- ClickHouse has to reach Redpanda. Check that both support private networking, or fall back to authenticated public endpoints with TLS.
- Five bills, five sets of access controls, five status pages. A compliance review covers five vendors.
- Gets expensive and awkward past ~500M events/mo. Plan to move to Option A.

---

## Option C: BYOC (vendor runs it inside our cloud account)

Redpanda BYOC, ClickHouse BYOC, and WarpStream BYOC, deployed into our AWS or GCP account. App services, Redis, Postgres, and S3 are the same as Option A.

**Pros**
- Data never leaves our account, which makes residency and compliance straightforward. This matters for the EU stack.
- Our own cloud discounts (Savings Plans, committed use) apply to the compute and storage underneath.
- The vendor handles upgrades, scaling, and on-call for the hard stateful systems.

**Cons**
- Usually requires an enterprise contract with a minimum commitment. It only makes sense from the M–L range up.
- Responsibilities are split. The vendor runs the service, but quotas, networking, and IAM are ours to get right.

---

## Option D: self-hosted on Kubernetes

| Component | How |
|---|---|
| Cluster | EKS or GKE, Karpenter for node autoscaling |
| ClickHouse | [Altinity ClickHouse Operator](https://github.com/Altinity/clickhouse-operator) + ClickHouse Keeper. NVMe instances (i4i / r7gd) for the hot tier, S3 disk for warm |
| Log | Redpanda Operator, or Strimzi for Apache Kafka |
| Redis | Helm chart (or keep ElastiCache) |
| Postgres | Keep RDS. Not worth self-hosting |
| Archive | Keep S3 managed |
| Observability | Prometheus + Grafana, ClickHouse system tables, Redpanda metrics |

**Pros**
- Lowest cost on a hyperscaler at scale. Doc 03's L-tier self-hosted ClickHouse comes to about $5.5K/mo, versus $5–10K on ClickHouse Cloud.
- Full control over hardware, versions, and settings.
- Portable across AWS, GCP, Azure, and on-prem.

**Cons**
- Needs real ClickHouse and Kafka experience on call. We own upgrades, Keeper quorum, shard rebalancing, disk-full incidents, and backups.
- Stateful workloads on Kubernetes need care: PodDisruptionBudgets, topology spread across AZs, local PV handling.

---

## Option E: dedicated servers / bare metal

Providers: Hetzner, OVH, and Latitude.sh, among others. Archive on Cloudflare R2 or the provider's S3-compatible object storage.

**Pros**
- ClickHouse and Redpanda are built for local NVMe. Dedicated hardware is often several times cheaper per core and per TB than cloud VMs, and bandwidth is cheap or included.
- Hetzner's German and Finnish data centers cover EU residency.
- The lowest cost per event at 10B+ events/mo.

**Cons**
- We build high availability ourselves: replicas across data centers, load-balancer failover, and DDoS protection (put Cloudflare in front).
- Provisioning new hardware takes days, not minutes. Capacity has to be planned ahead, and we handle disk failures.
- Object storage is less mature than S3, so pair it with R2.
- **Hybrid variant:** run the ClickHouse hot tier on bare metal and keep the collector, Kafka, and archive in the cloud. This captures most of the savings with less risk.

---

## Optional: collector at the edge

Run the collector as **Cloudflare Workers** (or Fastly Compute) near users. It authenticates, validates, and batches events, then forwards them over HTTPS to Redpanda's HTTP Proxy or to a thin regional collector.

- **Pros:** lower SDK latency worldwide. Absorbs traffic spikes and abuse before they reach our infrastructure. Lets us route EU traffic to the EU stack at the edge.
- **Cons:** Workers can't speak Kafka's native protocol, so this adds an HTTP hop. The collector must not acknowledge the client until the upstream write succeeds, or we lose the durability guarantee from [02 §4](./02-architecture.md#4-reliability-and-data-guarantees). Cloudflare Queues can act as a buffer, but it would become a second durability boundary to reason about.

---

## Cost comparison (infrastructure, per month, estimates)

| Option | S: 10M events | M: 500M events | L: 10B events | Ops staffing |
|---|---|---|---|---|
| **A: AWS managed** | $400–700 | $2.2K–3.5K | $11K–20K | ~0.5 FTE |
| **B: separate managed services** | **$100–400** | $2.5K–4.5K (incl. egress) | not recommended | ~0.25 FTE |
| **C: BYOC** | not offered | $3K–5K (incl. vendor fee / minimum) | $10K–16K | ~0.5 FTE |
| **D: self-hosted K8s** | not worth it | $1.8K–3K | $8K–13K | ~1–1.5 FTE |
| **E: bare metal (+ R2)** | not worth it | $1K–2K | **$4K–8K** | ~1.5–2 FTE |

How to read this:
- **S on Option A** costs more than doc 03's baseline. Fargate, ALB, NAT gateways, and the RDS/ElastiCache minimums set a floor of a few hundred dollars.
- **Option C pricing** depends on the vendor contract. The range assumes vendor fees on top of our own cloud costs, reduced by our own discounts.
- **Options D and E** save money on infrastructure but cost more in people. At a fully loaded $15–20K per FTE per month, one extra engineer cancels the savings until roughly the L scale.

## Decision criteria

| If this matters most… | Choose |
|---|---|
| Speed to first dashboard | B |
| Security review, single vendor, private networking | A |
| Data residency / customer data stays in our account | C (or A/D with region-pinned stacks) |
| Lowest cost at billions of events, with strong infra skills on the team | D, or E (hybrid) |
| Global ingest latency | Add the edge collector to any option |

## Migration path

1. **B → A:** create MSK + ClickHouse Cloud on AWS → mirror topics (MirrorMaker 2 or Redpanda Connect) → backfill ClickHouse from the R2/S3 archive → move collector DNS → retire the old services.
2. **A → C/D:** stand up the new ClickHouse → load from the Iceberg archive → dual-write from `enriched_events` → compare query results → switch the query API → stop dual-writing.
3. **Hot tier → bare metal (E hybrid):** add bare-metal replicas to the ClickHouse cluster → let them replicate → shift reads → retire the cloud replicas. Keep warm data on S3.

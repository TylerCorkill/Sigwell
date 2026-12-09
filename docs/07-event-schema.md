# 07 — Event Schema: Wire, Stored and Derived Shapes

> Status: proposal v0.2 · December 2026. v0.2 follows the stack decisions in [08](./08-stack-decisions.md): the archive is Parquet (#3) and validation uses TypeBox (#7). Applies to the v0 plan in [00](./00-build-plan-cloudflare.md) and carries over unchanged to [02](./02-architecture.md). Storage engines are out of scope; this fixes **what an event looks like** at each hop so the engines can change underneath it.

The schemas, types and worked examples are in [`packages/spec/`](../packages/spec/):

| What | Where |
|---|---|
| JSON Schemas (source of truth) | [`schema/`](../packages/spec/schema/) |
| TypeScript types mirroring them | [`src/index.ts`](../packages/spec/src/index.ts) |
| Worked examples, one user story end to end | [`examples/`](../packages/spec/examples/) |
| Validator (schemas + cross-checks such as skew math and batch keys) | `npm run validate` in `packages/spec` |

## TL;DR

- **Three layers, each versioned on its own.** *Wire* is what SDKs send (Segment Spec, so existing SDKs work). *Stored* is one archive row, the source of truth. *Derived* is everything rebuilt from stored rows: Analytics Engine points, live WebSocket frames, rollups.
- **A stored row has three blocks.** The client's event, kept verbatim. `ingest`: facts only knowable at receipt (receive time, geo, which key). These are never edited. `enriched`: anything we can recompute, with its own version, so a replay can regenerate it.
- **One bad event never fails a batch.** The collector stores the good events and quarantines the bad ones with a reason, then returns `200` with a per-event `rejected` list. SDKs decide whether to retry from a `retryable` field, not from status codes.
- **The archive is Parquet** (one zstd file per project per day). `incoming/` and `rejected/` stay NDJSON.gz. All three hold the same row shape (§3).
- **Archive files are partitioned by receive day, not event day.** A per-day `_manifest.json` records which event days each file holds, so late mobile events are never lost to a query and closed days are never rewritten.
- **The decisions that are expensive to undo are made now:** string project ids, `project_id=` in every R2 path, group analytics (`context.groups`), session ids, SDK sampling weights, a frozen Analytics Engine slot layout, and identity resolved only at read time. §6 lists each with the trap it avoids.

---

## 1. The layers

```
SDK ──WireEvent──▶ Collector ──StoredEvent──▶ R2 incoming/ + DO ──▶ R2 archive/ (+ _manifest.json)
                      │                          │
                      ├─ QuarantinedEvent ─▶ R2 rejected/
                      │                          ├─ LiveServerMessage ─▶ dashboard (WebSocket)
                      └─ AeDataPoint ─▶ Analytics Engine   └─ rollup_5m / rollup_day (SQLite)
```

| Layer | Shape | Version field | Who may change it |
|---|---|---|---|
| Wire | `BatchRequest` → `WireEvent` × n | `context.library.version` | SDK releases. The collector must accept every SDK version still in the field |
| Response | `BatchResponse` | open `code` sets | Collector. New codes only, never new meanings for old ones |
| Stored | `StoredEvent` (one row: an NDJSON line in `incoming/`, a Parquet row in `archive/`) | `schemaVersion` (row), `enriched.version` | Collector. Old rows are upcast on read, never rewritten |
| Quarantine | `QuarantinedEvent` | `schemaVersion` | Collector |
| Manifest | `ArchiveManifest` | `schemaVersion` | Durable Object alarm |
| Analytics Engine | `AeDataPoint` | `double5` = layout version | Collector. Slots frozen per layout |
| Live | `LiveServerMessage` / `LiveClientMessage` | `v` per frame | DO and dashboard ship together, but old tabs stay open, so clients ignore unknown types |

## 2. Wire format (SDK → collector)

`POST https://ingest.example.com/v1/batch` · example: [`wire/01-web-batch.json`](../packages/spec/examples/wire/01-web-batch.json)

```jsonc
{
  "sentAt": "2026-12-08T15:04:07.010Z",        // device clock at flush; drives skew correction
  "attempt": 1,                                 // diagnostic only, not hashed
  "context": { "library": { "name": "analytics-web", "version": "0.4.2" }, "userAgent": "…" },  // batch defaults
  "batch": [
    {
      "type": "track",
      "messageId": "01a2562e-eb89-7632-a2ca-6399525dbbae",   // UUIDv7 from our SDKs; any string ≤128 accepted
      "timestamp": "2026-12-08T15:04:05.257Z",
      "anonymousId": "a3f1c9e2-5b7d-4e8a-9c1f-2d6b8e4a7c13",
      "event": "signed_up",
      "properties": { "method": "github" },
      "context": { "session": { "id": "sess_8kq2m4x7" }, "seq": 42, "page": { "path": "/signup" } }
    }
  ]
}
```

**Auth.** Prefer `Authorization: Basic base64(writeKey:)`. The body's `writeKey` exists because `navigator.sendBeacon`, which the web SDK uses on page hide, can't set headers. Beacons also send `Content-Type: text/plain` to avoid a CORS preflight, so the collector parses JSON regardless of content type.

**Limits.** `/v1/batch`: ≤ 1 MB decoded, ≤ 100 events, ≤ 32 KB per event. `/v1/import`: server key only, ≤ 20 MB, ≤ 10,000 events, any timestamp age, no skew correction ([`wire/04`](../packages/spec/examples/wire/04-import-batch.json)).

**Batch context** is shallow-merged under each event's own `context` (the event's keys win). The stored row holds the merged result, flagged `batch_context_merged`.

### Call types

| `type` | Required beyond the base* | Stored `event` | Notes |
|---|---|---|---|
| `track` | `event` | the given name | The only type with a free-form name |
| `page` | — | `$page` | Web. `name`, `category`, `properties.path/url/title/referrer` |
| `screen` | — | `$screen` | Mobile |
| `identify` | — | `$identify` | Links `anonymousId` ↔ `userId` and sets traits. Never rewrites earlier rows |
| `group` | `groupId` | `$group` | `groupType` is our extension (default `company`) |
| `alias` | `previousId`, `userId` | `$alias` | Merges two user ids |

\*Base: `type`, `messageId`, `timestamp`, and at least one of `anonymousId` / `userId`.

Our `context` extensions, alongside Segment's own keys:

| Key | Shape | Why it's on the wire from day one |
|---|---|---|
| `session` | `{ id, start? }` | Sessions computed later from timestamps disagree across engines. A client id is unambiguous |
| `groups` | `{ company: "acct_4471", … }` | Account-level (B2B) analytics. Retrofitting group membership onto old events isn't possible |
| `sampling` | `{ rate }` | Lets an SDK sample noisy events without breaking counts: readers weight by `1/rate` |
| `seq` | integer per `anonymousId` | Gaps show client-side loss, and it breaks timestamp ties when ordering a user's events |

### Response

Examples: [`responses/`](../packages/spec/examples/responses/).

| Status | Body | SDK action |
|---|---|---|
| `200` | `{ ok: true, batchKey, duplicate, accepted, rejected: [{index, code, …}], warnings }` | Remove the batch from the queue. Never retry `rejected` items |
| `413` | `error.split: true` | Split in half and resend both halves |
| `401` / `403` | `retryable: false` | Drop the batch and stop sending until reconfigured |
| `429` / `503` | `retryable: true`, `retryAfterSec` | Keep the batch and retry with backoff and jitter |

SDKs branch on `error.retryable` (and `split`), never on a hard-coded status table, so the collector can add error codes without an SDK release. `400` is only for a body that isn't JSON or has no `batch` array. Anything wrong with an individual event is a per-event rejection inside a `200`.

## 3. Stored row (source of truth)

Examples: [`stored/`](../packages/spec/examples/stored/) (page, track, identify, group, server-side, late mobile, import).

```jsonc
{
  "schemaVersion": 1,
  "projectId": "prj_01JEXW3K8P5Q2R7T9V4M6N8B1C",   // from the write key
  "environment": "production",                      // from the write key
  // ── 1. client event, verbatim (context.ip removed) ──
  "messageId": "…", "type": "track", "event": "signed_up",
  "anonymousId": "a3f1…", "userId": null,
  "properties": { "method": "github" },
  "context": { … },
  // ── time ──
  "timestamp":         "2026-12-08T15:04:02.497Z",  // corrected, used by all queries
  "originalTimestamp": "2026-12-08T15:04:05.257Z",  // as sent
  "sentAt":            "2026-12-08T15:04:07.010Z",
  "receivedAt":        "2026-12-08T15:04:04.250Z",  // decides dt= partition
  // ── 2. ingest: facts captured at receipt, immutable ──
  "ingest": {
    "endpoint": "batch", "batchKey": "sha256:a526…", "writeKeyId": "key_01JE…",
    "collectorVersion": "2026.12.1", "skewMs": -2760, "ip": null,
    "geo": { "country": "US", "regionCode": "IL", "city": "Chicago", "asn": 7922, "isEU": false },
    "flags": ["clock_skew_corrected", "batch_context_merged", "ip_dropped"]
  },
  // ── 3. enriched: recomputable, versioned ──
  "enriched": {
    "version": 1,
    "ua": { "browser": "Chrome", "os": "macOS", "deviceType": "desktop", "isBot": false },
    "page": { "host": "acme.example", "path": "/signup", "referrerDomain": "(direct)" },
    "campaign": {}, "sessionId": "sess_8kq2m4x7", "groups": {}, "sampleRate": 1,
    "plan": { "planVersion": 3, "status": "valid", "violations": [] }
  }
}
```

**Why `ingest` and `enriched` are separate.** Geo comes from the connecting IP, which we don't keep, so it can only be captured once and belongs in `ingest`. A user-agent parse can be redone from `context.userAgent` at any time, so it belongs in `enriched`. When the UA parser or bot list improves, a replay rewrites only `enriched` and bumps its version. The rest of the row is never touched.

### Time

| Field | Source | Used for |
|---|---|---|
| `originalTimestamp` | Client, as sent | Redoing the correction |
| `timestamp` | `originalTimestamp + (receivedAt − sentAt)`, then clamped to `receivedAt + 1 h` | Every event-time query |
| `sentAt` | Client clock at flush | Skew correction |
| `receivedAt` | Collector clock | Archive partition, AE `double6`, debugging |

- `/v1/batch` accepts event times in `[receivedAt − 31 days, receivedAt + 1 h]`. Older events are quarantined with `timestamp_out_of_range` and belong on `/v1/import`.
- Events older than 24 h at receipt are flagged `late_arrival`.

### R2 layout (matches doc 00 §2, §3.3, §3.5)

```
incoming/project_id=<id>/dt=<receive day>/<batchKey>.ndjson.gz     # one per batch, 30-day lifecycle
archive/project_id=<id>/dt=<receive day>/events.parquet            # one per project per day, zstd, forever
archive/project_id=<id>/dt=<receive day>/_manifest.json            # event-time index
archive/_import/project_id=<id>/dt=<import day>/*.parquet          # backfills
rejected/project_id=<id>/dt=<receive day>/<batchKey>.ndjson.gz     # 90-day lifecycle
```

The same row shape is written in two encodings. `incoming/` and `rejected/` are NDJSON.gz, written by the collector on the hot path, where encoding Parquet would cost too much CPU. `archive/` is Parquet, written by the Durable Object's daily alarm ([08 #3](./08-stack-decisions.md)).

### Parquet column mapping (`archive/`)

| Stored-row field | Parquet column | Why |
|---|---|---|
| Top-level scalars: `schemaVersion`, `projectId`, `environment`, `messageId`, `type`, `event`, `name`, `category`, `anonymousId`, `userId`, `groupId`, `groupType`, `previousId` | One column each (`VARCHAR` / `INTEGER`) | Filtered and grouped on constantly. Dictionary encoding makes `event` and `type` almost free |
| `timestamp`, `originalTimestamp`, `sentAt`, `receivedAt` | `TIMESTAMP(MILLIS, UTC)` | Row-group min/max stats on `timestamp` let DuckDB skip row groups. Sort each file by `(event, timestamp)` so those stats are tight |
| `ingest`, `enriched` | `STRUCT` columns | Their fields are defined by our schema, so the struct is stable. New fields are additive, and readers use `union_by_name = true` |
| `properties`, `traits`, `context`, `integrations` | JSON **string** columns | Keys are chosen by customers. A struct per key would give every file a different schema and could reach thousands of columns. Queried with `json_extract` / `->>` |
| *(file metadata)* | Parquet key-value metadata `row_schema_version`, `enrichment_version`, `writer` | Lets a reader pick the upcast path from the footer, before reading any rows |

Rules that keep this from becoming a corner:

- **The row shape is defined once.** Parquet is an encoding of `StoredEvent`, not a second schema. A new stored-row field becomes a new column, and an `upcast` step handles both.
- **Never change a column's type in place.** A type change needs a new column name and a `schemaVersion` bump, because DuckDB's `union_by_name` can't reconcile `VARCHAR` with `INTEGER` across files.
- **Promoting a hot property** (for example `properties.plan` → a `prop_plan` column) is a read-side optimisation, added as a new column. It never replaces the JSON string, which stays the source of truth.

The **batch key** is `sha256` of the batch's sorted `messageId`s joined with `\n`. It covers every event in the request, including rejected ones, so a retry always hashes to the same key.

**Partitioning by receive day** means the daily alarm only ever closes yesterday, and no closed file is rewritten when a phone comes back online three days later. The cost is that an event-time query has to know which receive-day files hold its days. The **manifest** ([example](../packages/spec/examples/derived/archive-manifest.json)) answers that: `eventTimeDays` maps each event day to a row count for that file. The DuckDB query planner reads the small manifests first, then fetches only the files it needs, without guessing a slack window. Parquet footers also carry min/max `timestamp`, but footer stats can't say *how many* rows fall on each day, and reading every footer costs a range request per file. The manifest makes it one small fetch per day.

## 4. Derived and side-channel shapes

| Shape | Example | Notes |
|---|---|---|
| Quarantined event | [`quarantined-event.json`](../packages/spec/examples/derived/quarantined-event.json) | Written to `rejected/` before the `200` is sent. Holds the raw event and the reason, so it can be replayed once the cause is fixed |
| Analytics Engine point | [`ae-datapoint.json`](../packages/spec/examples/derived/ae-datapoint.json) | Layout v1 below |
| Live WebSocket frames | [`live-messages.json`](../packages/spec/examples/derived/live-messages.json) | `hello` (with a 10 s backfill), `tick`, `events`, `rollup_delta` (late events adjusting a past day), `error` |
| Deletion request | [`deletion-request.json`](../packages/spec/examples/derived/deletion-request.json) | D1 row. Drives the DuckDB rewrite and a collector suppression list |

### Analytics Engine layout v1

| Slot | Meaning |
|---|---|
| `index1` | `projectId` |
| `blob1–12` | `event`, `distinctIdHash` (HMAC of `userId ?? anonymousId`), `sessionId`, `path`, `referrerDomain`, `country`, `regionCode`, `os`, `browser`, `deviceType`, `utmSource`, `utmCampaign` |
| `blob13–20` | Per-project promoted properties (top-level scalars only), assigned in D1 |
| `double1` | Event time, ms |
| `double2` | `value`: `properties.revenue ?? properties.value ?? 0` |
| `double3` | `duration_ms` |
| `double4` | Count weight `1 / sampleRate`. Counts are `SUM(_sample_interval * double4)` |
| `double5` | Layout version (1) |
| `double6` | `receivedAt`, ms |

The layout is frozen once published. A change creates layout v2, and queries branch on `double5` for the 90 days while both are live. Promoted-property slots are append-only: a retired property's slot isn't reused until its data has aged out (90 days). Otherwise old points would be read under the new property's name.

## 5. Conventions

- **Envelope keys are camelCase** (Segment). **Event names and property keys are snake_case.** Event names follow `object_action` in the past tense: `signed_up`, `plan_upgraded`.
- **Names starting with `$` are reserved** for platform events: the five call types above, plus future SDK auto-events such as `$web_vital` and `$exception`. A client `track` with an unknown `$` name is rejected with `reserved_event_name`.
- **Event names are stable keys.** Display names, descriptions and renames ("`page_viewed` is now `$page`") live in the tracking plan in D1 and are applied at query time. Historical rows are never renamed.
- **Tracking-plan violations never drop data.** They're recorded in `enriched.plan` and returned as `warnings`. Only structural problems (no identity, no name, too large, bad timestamp) are rejected, and those are quarantined, not discarded.
- **Ids are opaque, prefixed strings:** `prj_`, `key_`, `del_`, `usr_` (ours), `acct_`, `sess_`. Nothing parses meaning out of them. That includes `messageId`, even though ours happen to be UUIDv7.
- **No PII in `userId`, `anonymousId` or `properties`.** Traits may hold it (archive only, deletable). Raw IPs are never stored. Analytics Engine gets only HMAC ids.
- **Money:** `revenue` is a number in major units, and `currency` (ISO 4217) is required whenever `revenue` is present (a tracking-plan rule). This is for analytics only, never for billing reconciliation.

## 6. Corners we're avoiding

Each row is a decision that's cheap now and expensive to retrofit.

| # | Decision | Corner it avoids | Cost now |
|---|---|---|---|
| 1 | **`schemaVersion` on every stored row, plus `upcast()` on read** | Changing the row shape would otherwise mean rewriting years of archive files, or readers guessing which shape they hold | One integer per row |
| 2 | **Client event kept verbatim; `ingest` and `enriched` kept apart** | A bug in UA parsing or bot detection would otherwise be baked into history. A replay can now fix `enriched` and leave everything else alone | Slightly bigger rows |
| 3 | **Geo captured at receipt, raw IP not stored** | Storing IPs creates GDPR exposure. Not capturing geo would leave nothing to recompute it from later | None |
| 4 | **`projectId` is a prefixed string and appears in every row and every R2 path** | The app's current `Project.id: number` and doc 00's `incoming/dt=…/` paths both assume one project. Moving to multi-tenant, multi-region or sharded storage would mean re-keying everything | Change two lines in doc 00 and one type in the app |
| 5 | **Environment comes from the write key, not the client** | Dev and test traffic leaking into production metrics, with no reliable way to filter it out afterwards | One key per environment |
| 6 | **Partial acceptance plus a quarantine store** | With a whole-batch `400`, one malformed event drops 19 good ones. Silently dropping bad events hides SDK bugs | One more R2 prefix |
| 7 | **SDK retry logic driven by `retryable` and `split`** | A status table hard-coded in shipped mobile SDKs, which we can't change for years | None |
| 8 | **Receive-day partitioning plus an event-time manifest** | Event-day partitioning rewrites closed files whenever late events arrive. Receive-day partitioning without a manifest makes funnels miss late events | One small JSON file a day |
| 9 | **Identity resolved only at read time** (`$identify` / `$alias` rows) | Writing a resolved `distinct_id` into rows freezes today's merge decisions. A wrong merge, or a GDPR unmerge, would mean rewriting history | DuckDB does a join |
| 10 | **`context.groups` keyed by group type, plus `groupType` on `group` calls** | Segment's single implicit `groupId` can't express company plus workspace. The catalog is B2B, so account analytics will be asked for | Optional field |
| 11 | **Client session id** | Each engine sessionizing by its own idle rule (AE, DuckDB, ClickHouse later), giving different answers | One string per event |
| 12 | **`sampling.rate` and an AE count weight** | Adding SDK-side sampling later would silently under-count every existing query | One number, `1` today |
| 13 | **AE slot layout versioned and append-only** | Changing a slot's meaning makes 90 days of points lie with no way to tell them apart | Discipline in D1 |
| 14 | **Open enums on read** (`type`, flags, reject and error codes, live message types) | Adding `$exception` or a new flag would crash older readers and dashboards | Readers must `default:` |
| 15 | **`messageId` required and treated as opaque** | Server-generated ids differ on every retry, so dedupe and the batch key break. Parsing time out of it breaks third-party SDKs | If an SDK omits it, the collector derives it from a content hash (`message_id_derived`) |
| 16 | **`writeKeyId` and `library.version` on every row** | Without them, a leaked key or a bad SDK release can't be traced to the events it sent, so they can't be purged or excluded | Two short strings |
| 17 | **Server events never take geo from the connecting IP** | Every server-side purchase would be attributed to the datacenter's city | `geo_unavailable` flag |
| 18 | **JSON Schema is the published contract, authored in TypeBox** (§7.1) | Doc 02 loads the archive into ClickHouse, and non-TypeScript SDKs and tools need the contract. A TS-only contract would have to be rewritten | A build step that emits `schema/*.json` |
| 19 | **Live protocol versioned per frame, clients ignore unknown types** | Dashboard tabs stay open for days across deploys. Without this, any change to a pushed frame breaks them | One field per frame |

### What we're deliberately *not* deciding yet

- **Formats past Parquet** (Iceberg, ClickHouse). The stored row and the Parquet mapping in §3 load into both. The JSON string columns become ClickHouse `JSON` or Iceberg `variant`.
- **Per-event schemas in the tracking plan.** The plan validates `properties` against a per-event JSON Schema stored in D1, but that shape isn't fixed here.
- **Auto-capture events** (`$autocapture`, `$web_vital`, `$exception`). The `$` namespace is reserved for them. Each gets defined when it's built.

## 7. Evolution rules

| Change | Kind | How to ship it |
|---|---|---|
| New optional field on the wire, in `context`, or in `enriched` | Additive | Ship it. Readers ignore unknown keys |
| New flag, error code, reject code, live message type or `$` event | Additive | Ship it. Readers have a `default:` |
| New call `type` | Additive on write, breaking for readers without a default | Add it to `wire-event.schema.json`. Until then the collector quarantines it as `unsupported_type`, so nothing is lost |
| Better enrichment (UA, bot list, referrer parsing) | Additive | Bump `enriched.version`. Optionally replay old days to regenerate it |
| Rename, retype or remove a stored field | Breaking | Bump `schemaVersion`, add an `upcast` step, and write both shapes for one release |
| Change an AE slot's meaning | Breaking | New layout version in `double5`. Queries branch on it for 90 days |
| Change the batch key formula | Breaking for dedupe | Don't. If it's unavoidable, run both formulas for 30 days (the `incoming/` lifecycle) |

### 7.1 Schema source: TypeBox (decision 08 #7)

**Recommendation: option (a).** TypeBox definitions in `packages/spec/src/schema/*.ts` become the only place the schemas are written. A build step emits the JSON Schemas in `schema/` (checked in, published, with a CI check that they're current) and the validators.

| | (a) TypeBox generates the JSON Schemas | (b) Hand-written JSON Schema, TypeBox only for API inputs |
|---|---|---|
| Places a field is defined | 1 (`Static<typeof T>` gives the TS type) | 3 (JSON Schema, hand-mirrored TS, TypeBox) |
| Drift risk | None: CI regenerates and diffs | High. Today's `src/index.ts` is already a hand mirror |
| Non-TS consumers | Read `schema/*.json`, unchanged | Same |
| Cost | Port the 6 schema files once (~1 day) | None now, recurring sync cost later |

**Workers constraint, either way:** Workers block `eval` and `new Function`, so `TypeCompiler.Compile` can't run in the collector. The build runs `TypeCompiler.Code` and checks in the generated validator modules (`packages/spec/generated/validators/*.ts`). `Value.Check` is the fallback for cold paths only. On a 10 ms CPU budget for a 100-event batch, the compiled checks are the ones to use.

Porting notes for (a):
- `format: "date-time"` needs a `FormatRegistry.Set` with a dependency-free checker, the same one in the build and in generated code.
- `wire-event`'s `oneOf` on `type` becomes `Type.Union` of literal-tagged objects (`anyOf` in the emitted schema). It's equivalent here because each branch has a distinct `type` const.
- Keep `$id`s and `additionalProperties: true` on `context`, so the emitted files stay byte-compatible with what consumers see today.
- The validator script keeps working, because it reads the emitted `schema/*.json`.

**Package tooling:** the monorepo uses pnpm + Turborepo ([08 #17](./08-stack-decisions.md)). `packages/spec`'s `package-lock.json` goes away and the package moves to pnpm when the workspace root is created.

## 8. What this changes elsewhere

Items 1–3 were applied to doc 00 by the Architecture session, and item 4 in `app/`. Item 5 needs no change.

1. ~~**Doc 00 §3.5 / §2:** `project_id=<id>/` in every R2 path, plus the `rejected/` prefix and `_manifest.json`.~~ Done.
2. ~~**Doc 00 §3.4:** `double4` count weight, `double5` layout version, `double6` `receivedAt`; counts are `SUM(_sample_interval * double4)`.~~ Done (`double4 = n / sampleRate`).
3. ~~**Doc 00 §2 step 2.2:** per-event rejection and quarantine replace "drop on 4xx validation errors".~~ Done.
4. ~~**`app/src/api/types.ts`:** `Project.id` → `string`; `EnrichedEvent` → a view over `StoredEvent`; `page_viewed` → `$page`.~~ Done. The app imports `@analytics/spec`; `EventRow` is built only by `toEventRow(StoredEvent)`, and the mock generates full stored rows.
5. **`prototypes/v0-simulator.html`:** its events are a flattened subset of the stored row. They stay valid as a demo and don't need changes.

## 9. Open questions

1. **IP truncation opt-in:** do we want the truncated IP at all, or is `ip: null` always fine? (Bot detection by IP range is the main reason to keep it.)
2. **Clock-skew threshold:** we currently apply the correction every time, so network latency shows up as tens of ms of "skew". An alternative is to correct only when `|receivedAt − sentAt| > 5 s`. The always-correct rule is simpler and matches Segment.
3. **`distinctIdHash` for anonymous-then-identified users** counts one person twice in AE unique counts on the day they sign up. DuckDB is exact. Is that acceptable for v0 dashboards?
4. **Consent:** should `consent_denied` events be quarantined (keeping data the user declined) or dropped outright? This doc assumes **dropped and counted**, never stored.
5. **TypeBox direction (§7.1):** confirm option (a) before the port starts.

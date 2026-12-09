# @analytics/spec

Event shapes for every hop of the pipeline. The design and rationale are in [docs/07-event-schema.md](../../docs/07-event-schema.md).

```
schema/                       JSON Schema 2020-12 (source of truth)
  common.schema.json          ids, timestamps, context (+ our extensions)
  wire-event.schema.json      one SDK event: track/page/screen/identify/group/alias
  batch-request.schema.json   POST /v1/batch and /v1/import body
  batch-response.schema.json  200 partial-accept / error replies
  stored-event.schema.json    one stored row (NDJSON in incoming/, Parquet in archive/)
  derived.schema.json         quarantine row, archive manifest, AE point, live frames, deletion request
src/index.ts                  TypeScript mirror of the schemas + upcast() + AE layout
examples/                     one user story end to end (web signup → server upgrade → offline mobile → import)
scripts/validate.mjs          validates every example and cross-checks wire → stored (skew math, batch keys, names)
```

Lives in the pnpm workspace (docs/08 #17); TypeBox authoring per docs/07 §7.1 comes in T05.

```bash
pnpm install && pnpm --filter @analytics/spec test
```

# @analytics/spec

Event shapes for every hop of the pipeline. The design and rationale are in [docs/07-event-schema.md](../../docs/07-event-schema.md).

The TypeBox sources in `src/schema/` are the only place a field is defined. `schema/` (JSON Schema 2020-12) and `generated/validators/` are emitted from them by `scripts/build.ts` and checked in.

```
src/schema/                   TypeBox sources (the source of truth), one file per emitted JSON file
  common.ts                   ids, timestamps, context (+ our extensions)
  wire-event.ts               one SDK event: track/page/screen/identify/group/alias
  batch-request.ts            POST /v1/batch and /v1/import body
  batch-response.ts           200 partial-accept / error replies
  stored-event.ts             one stored row (NDJSON in incoming/, Parquet in archive/)
  derived.ts                  quarantine row, archive manifest, AE point, live frames, deletion request
  ref.ts, helpers.ts          `$ref` / `enum` / loose-object helpers for the emitter
src/index.ts                  Static<> types, validate*() helpers, upcast() + AE layout
src/checks.ts                 hasIdentity, propertyNamesOk (JSON Schema keywords the compiler ignores)
src/formats.ts                RFC 3339 date-time checker
scripts/build.ts              emits schema/*.json and generated/validators/*.ts
schema/                       GENERATED JSON Schema (read by non-TS consumers and validate.mjs)
generated/validators/         GENERATED ahead-of-time compiled checks (no eval: safe in Workers)
examples/                     one user story end to end (web signup → server upgrade → offline mobile → import)
scripts/validate.mjs          validates every example and cross-checks wire → stored (skew math, batch keys, names)
test/                         parity test against the frozen pre-port schemas (test/fixtures/legacy-schema), no-eval test
```

Lives in the pnpm workspace (docs/08 #17).

```bash
pnpm install && pnpm --filter @analytics/spec build && pnpm --filter @analytics/spec test
```

## Changing the schema

1. Edit `src/schema/*.ts` (never `schema/*.json` or `generated/`).
2. `pnpm --filter @analytics/spec build`.
3. Commit `schema/` and `generated/` together with the source change.

`pnpm --filter @analytics/spec test` runs the Vitest suites, then `check:generated` (rebuilds and fails if `schema/` or `generated/` differ from what is committed), then `validate.mjs`.

## Using it

```ts
import { validateWireEvent, type WireEvent } from '@analytics/spec'
import { checkWireEvent } from '@analytics/spec/validators' // compiled, no eval

validateWireEvent(ev) // { ok: true } | { ok: false, path: '/context/session/id', message }
```

Use `validate*` (compiled check plus the extras in `src/checks.ts`) rather than the bare `check*` functions; the bare checks do not enforce the identity rule or `propertyNames`. `validateBatchRequest` checks the envelope only; call `validateWireEvent` per item.

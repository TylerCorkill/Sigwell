# @analytics/collector

Worker `pulse-collector` (`ingest.example.com`): `POST /v1/batch` (T09). `/v1/import` comes with T48.

Pipeline (fixed order, see `src/routes/batch.ts`): Content-Length check, bounded read + gzip + UTF-8 (`src/body.ts`),
JSON parse, write-key resolve (`src/auth/resolve-key.ts`) and 60 s cached D1 lookup (`src/auth/write-key-cache.ts`),
origin allow-list, rate-limit hook (`src/rate-limit.ts`, stub until T13), event-count and per-event size checks,
then `runPipeline` (`src/pipeline.ts`, a 503 stub until T10/T11). `createApp({ runPipeline, now? })` takes the pipeline
as a parameter so tests can inject a fake.

Tests: `pnpm --filter @analytics/collector test` (Vitest + `@cloudflare/vitest-pool-workers`, config in `test/wrangler.toml`).

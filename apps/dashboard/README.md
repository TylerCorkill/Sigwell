# @analytics/dashboard

Pages: React + Vite + TanStack + React Aria + DuckDB-WASM

Filled in by: T27.

## Observability (T08)

`src/observability.ts` exports `initSentry()`, `reportChartsPanics(setPanicReporter)` and `SentryErrorBoundary`. It is a no-op while `VITE_SENTRY_DSN` is empty. Events go through `scrubBrowserEvent` from `@analytics/obs/scrub` (never import the main `@analytics/obs` entry in the browser: it pulls in `@sentry/cloudflare`).

T27: call `initSentry()` first thing in `src/main.tsx`, call `reportChartsPanics(setPanicReporter)` after `loadCharts()`, wrap the router in `<SentryErrorBoundary fallback={…}>`. T27 owns those three lines.

T27 also sets Vite `build.sourcemap: 'hidden'` (CI uploads the maps to Sentry, then deletes `dist/**/*.map` before `wrangler pages deploy`, so maps are never served).

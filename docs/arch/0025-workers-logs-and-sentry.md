---
type: adr
project: "[[sigwell]]"
summary: "Observability uses Workers Logs plus Sentry's free plan for the Workers and the dashboard, including WASM panics through a hook, via a shared packages/obs logger with scrubbing."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Workers Logs and Sentry's free plan for observability

## Context
We need errors and logs from the Workers, the dashboard and the WASM renderer, at $0 ([08](../08-stack-decisions.md) #20).

## Decision
- **Workers Logs** for structured logs, plus **Sentry free** for the Workers and the dashboard.
- `@analytics/obs` holds the structured logger and the Sentry helpers. `@analytics/obs/scrub` is the browser-safe scrubber.
- WASM panics are reported through `reportChartsPanics(setPanicReporter)`.

## Alternatives considered
- Doc 08 records only the option chosen, which matched the recommendation. The other options offered in the stack decisions round aren't recorded.

## Consequences
- Sentry is optional: without a DSN, the app runs and just doesn't report ([doc 11](../11-setup-guide.md) Part 6).

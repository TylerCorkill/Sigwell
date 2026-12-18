---
type: adr
project: "[[sigwell]]"
summary: "Tests use Vitest with @cloudflare/vitest-pool-workers (real Miniflare storage), Playwright for end-to-end and visual snapshots, and cargo test / wasm-bindgen-test for the chart renderer."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Vitest with the Workers pool, Playwright, and cargo test

## Context
Workers code depends on Durable Objects, R2 and D1. The chart renderer is Rust ([08](../08-stack-decisions.md) #18).

## Decision
- **Vitest** with `@cloudflare/vitest-pool-workers`, so tests run against real Miniflare storage.
- **Playwright** for end-to-end tests and visual snapshots, including the custom renderer.
- **`cargo test`** and **`wasm-bindgen-test`** for `packages/charts`.
- Time limits were raised for slower CI runners: 20 seconds for the Workers apps, 30 seconds for the test that inserts 1,001 keys, and 5 seconds for Testing Library's async waits in the dashboard.

## Alternatives considered
- Doc 08 records only the option chosen, which matched the recommendation. The other options offered in the stack decisions round aren't recorded.

## Consequences
- Visual snapshot baselines need Docker, and the `wasm-pack` browser tests need chromedriver. Neither has been run yet ([doc 11](../11-setup-guide.md) Part 12).

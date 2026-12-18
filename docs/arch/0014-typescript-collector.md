---
type: adr
project: "[[sigwell]]"
summary: "The collector Worker is written in TypeScript; Go was considered and dropped because it would need experimental TinyGo/WASM bindings or paid Containers."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Write the collector in TypeScript

## Context
The collector has a 10 ms CPU budget per request on Workers Free. Go was raised as an option for its performance ([08](../08-stack-decisions.md) #5).

## Decision
Write the collector in **TypeScript**, like the query Worker, the dashboard and the SDK. Rust is used only for the chart renderer ([[0018-own-rust-wasm-chart-renderer]]).

## Alternatives considered
- **Go,** through TinyGo/WASM bindings (experimental) or Cloudflare Containers (paid, from $5 a month). Dropped.

## Consequences
- One language and one toolchain across the Workers. Validators and types are shared from `packages/spec`.
- Whether a 100-event batch fits in 10 ms of CPU is on the list to verify against a deployed Worker.

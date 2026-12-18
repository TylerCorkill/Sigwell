---
type: adr
project: "[[sigwell]]"
summary: "The repo is a pnpm + Turborepo monorepo (apps/, packages/, infra/), with Turborepo also running the wasm-pack build for the chart renderer."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# pnpm workspaces with Turborepo

## Context
The project has several Workers, a dashboard, shared packages and a Rust crate ([08](../08-stack-decisions.md) #17).

## Decision
Use a **pnpm** workspace with **Turborepo**. Turborepo runs the `wasm-pack` build for `packages/charts`. The earlier npm lockfiles in `app/` and `packages/spec` were replaced.

## Alternatives considered
- Doc 08 records only the option chosen, which matched the recommendation. The other options offered in the stack decisions round aren't recorded.

## Consequences
- Turborepo's cache must list every input a task reads. A collector typecheck that compiled query-Worker files without listing them as inputs reused a stale passing result locally while CI failed; the missing inputs were added.

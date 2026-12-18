---
type: adr
project: "[[sigwell]]"
summary: "The dashboard UI uses Adobe's React Aria Components for accessible behaviour, styled with Tailwind, and we build the visual layer ourselves instead of using shadcn/ui."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Tailwind with React Aria Components for the UI kit

## Context
shadcn/ui was the recommended UI kit ([08](../08-stack-decisions.md) #11).

## Decision
Use **React Aria Components** for accessible behaviour, styled with **Tailwind** through the `tailwindcss-react-aria-components` plugin for state variants. React Aria Table also serves the chart overlay's tables and number tiles ([[0018-own-rust-wasm-chart-renderer]]).

## Alternatives considered
- **shadcn/ui** (recommended). Ready-made styled components built on Radix.

## Consequences
- Accessible keyboard and screen-reader behaviour comes from React Aria.
- The whole visual layer is ours to build. The design mocks set the look (Inter and Space Grotesk, one fixed colour per event).

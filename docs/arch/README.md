# Architecture Decision Records

Each ADR is also kept in the brain vault at `Projects/pulse/decisions/`, with the same filename and content. Write and change ADRs with the `adr` skill (`/adr <topic>`).

| ADR | Status | Date | Decision |
|---|---|---|---|
| [0001 — Use Kysely for D1 access](./0001-use-kysely-for-d1-access.md) | accepted | 2026-12-08 | D1 is accessed through Kysely with the kysely-d1 dialect, with hand-written SQL migrations in infra/migrations/ and hand-kept TypeScript table types in packages/db. |

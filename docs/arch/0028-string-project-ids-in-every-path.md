---
type: adr
project: "[[sigwell]]"
summary: "Project ids are prefixed strings (prj_…) present in every stored row and every R2 path (project_id=<id>/), and a row's environment comes from the write key rather than the client."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# String project ids in every row and R2 path; environment from the write key

## Context
The `app/` prototype had `Project.id: number`, and doc 00's first R2 paths had no project id. Both assumed a single project, and re-keying stored data later is expensive ([doc 07](../07-event-schema.md) §6 #4–5).

## Decision
- `projectId` is an opaque prefixed string (`prj_<ULID>`). It's in every stored row and every R2 path: `incoming/`, `archive/` and `rejected/` are all under `project_id=<id>/`.
- `environment` (production, staging or development) comes from the write key, not the client. One key per environment.
- The `app/` types were changed to match: `Project.id` became a string.

## Alternatives considered
- **Numeric ids and paths without a project.** Moving to multiple tenants, regions or shards would mean re-keying everything stored.

## Consequences
- Multiple tenants, regions or shards are possible without rewriting data.
- Dev and test traffic can't leak into production metrics.

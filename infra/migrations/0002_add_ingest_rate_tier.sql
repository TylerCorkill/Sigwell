-- Migration 0002_add_ingest_rate_tier
-- Created 2026-12-09
-- Never edit after merge: add a new migration instead. Update packages/db/src/schema.ts and TABLE_COLUMNS in the same PR.

ALTER TABLE projects ADD COLUMN ingest_rate_tier TEXT NOT NULL DEFAULT 'standard'
  CHECK (ingest_rate_tier IN ('low','standard','high'));

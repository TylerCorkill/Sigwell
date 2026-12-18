// LiveDO SQLite schema (T14). All statements are idempotent.

export const SCHEMA_VERSION = '2'

export const DDL = [
  `CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS batches (
    key         TEXT PRIMARY KEY,
    day         TEXT NOT NULL,
    received_at INTEGER NOT NULL,
    events      INTEGER NOT NULL,
    gz          BLOB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS batches_day ON batches(day)`,
  // live_10s: ingest writes one row per bucket with event = '' (all events); rows with an event
  // name come only from objects written before that change and age out within 15 min.
  `CREATE TABLE IF NOT EXISTS live_10s (
    bucket INTEGER NOT NULL,
    event  TEXT NOT NULL,
    dim    TEXT NOT NULL DEFAULT '',
    count  REAL NOT NULL,
    PRIMARY KEY (bucket, event, dim)
  ) WITHOUT ROWID`,
  // rollup_5m: no longer written (T04, rows-written budget); kept for readRollup5m and old rows.
  `CREATE TABLE IF NOT EXISTS rollup_5m (
    bucket INTEGER NOT NULL,
    event  TEXT NOT NULL,
    count  REAL NOT NULL,
    PRIMARY KEY (bucket, event)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS rollup_day (
    day     TEXT NOT NULL,
    event   TEXT NOT NULL,
    country TEXT NOT NULL,
    count   REAL NOT NULL,
    PRIMARY KEY (day, event, country)
  ) WITHOUT ROWID`,
  // T16 (schema_version 2): parts written to R2 whose day has no final manifest yet.
  `CREATE TABLE IF NOT EXISTS archive_parts (
    day             TEXT NOT NULL,
    path            TEXT NOT NULL,
    bytes           INTEGER NOT NULL,
    events          INTEGER NOT NULL,
    sha256          TEXT NOT NULL,
    min_ts          INTEGER NOT NULL,
    max_ts          INTEGER NOT NULL,
    event_days      TEXT NOT NULL,
    row_versions    TEXT NOT NULL,
    enrich_versions TEXT NOT NULL,
    PRIMARY KEY (day, path)
  ) WITHOUT ROWID`,
]

/**
 * Bring the DO's SQLite to the current schema. Throws on an unknown stored version so the
 * object fails every call (collector -> 503) until matching code is deployed.
 */
export function migrate(sql: SqlStorage): void {
  const hasMeta =
    sql.exec(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'`).toArray().length > 0
  if (hasMeta) {
    const rows = sql.exec(`SELECT value FROM meta WHERE key = 'schema_version'`).toArray()
    if (rows.length > 0) {
      const v = String(rows[0]!.value)
      if (v !== '1' && v !== SCHEMA_VERSION) {
        throw new Error(`unsupported LiveDO schema_version ${v}`)
      }
    }
  }
  for (const stmt of DDL) sql.exec(stmt)
  // 1 -> 2 only adds archive_parts (above, idempotent); fresh objects start at the current version.
  sql.exec(
    `INSERT INTO meta (key, value) VALUES ('schema_version', ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    SCHEMA_VERSION,
  )
}

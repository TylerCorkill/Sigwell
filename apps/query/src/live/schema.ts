// LiveDO SQLite schema (T14). All statements are idempotent.

export const SCHEMA_VERSION = '1'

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
  `CREATE TABLE IF NOT EXISTS live_10s (
    bucket INTEGER NOT NULL,
    event  TEXT NOT NULL,
    dim    TEXT NOT NULL DEFAULT '',
    count  REAL NOT NULL,
    PRIMARY KEY (bucket, event, dim)
  ) WITHOUT ROWID`,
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
      if (v !== SCHEMA_VERSION) throw new Error(`unsupported LiveDO schema_version ${v}`)
    }
  }
  for (const stmt of DDL) sql.exec(stmt)
  sql.exec(`INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', ?)`, SCHEMA_VERSION)
}

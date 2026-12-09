// Pure StoredEvent[] -> Parquet bytes (T16). No I/O, no logging: problems come back in `issues`.
// Used by the alarm and by the Node DuckDB test.
import { zstdCompressSync } from 'node:zlib'
import { ByteWriter, parquetWrite } from 'hyparquet-writer'
import type { StoredEvent } from '@analytics/spec'
import { COLUMNS, type Column } from './columns'
import { WRITER_NAME, WRITER_VERSION, limits } from './constants'

type WriteOptions = Parameters<typeof parquetWrite>[0]
type SchemaElement = NonNullable<WriteOptions['schema']>[number]

export interface EncodeStats {
  /** Rows in the file (after skipped rows). */
  events: number
  minTs: number
  maxTs: number
  /** Rows per UTC day of `timestamp`. */
  eventDays: Record<string, number>
  rowVersions: number[]
  enrichVersions: number[]
}

export interface FieldIssue {
  count: number
  /** Origin batch of the first offending row (null when unknown). */
  batchKey: string | null
}

export interface EncodeIssues {
  /** Non-nullable column could not be produced: the row was skipped. Key = field path. */
  badRows: Map<string, FieldIssue>
  /** Nullable column had a bad value: written as null. */
  coerced: Map<string, FieldIssue>
  /** Field present in the row but not in columns.ts: not written. */
  unmapped: Map<string, FieldIssue>
}

export interface EncodeResult {
  bytes: Uint8Array
  stats: EncodeStats
  issues: EncodeIssues
}

export interface EncodeOptions {
  /** Origin batch key of each input row (same length as `rows`), for issue reporting. */
  batchKeys?: (string | null)[]
}

class BadField extends Error {
  constructor(readonly field: string) {
    super(`bad field ${field}`)
  }
}

// ------------------------------------------------------------------------------------ schema

function leafElement(c: Column, repetition: 'REQUIRED' | 'OPTIONAL'): SchemaElement[] {
  const base = { name: c.name, repetition_type: repetition }
  switch (c.type) {
    case 'string':
    case 'json': // JSON text stays a plain UTF8 column (DuckDB: VARCHAR)
      return [{ ...base, type: 'BYTE_ARRAY', converted_type: 'UTF8' }]
    case 'int32':
      return [{ ...base, type: 'INT32' }]
    case 'int64':
      return [{ ...base, type: 'INT64' }]
    case 'double':
      return [{ ...base, type: 'DOUBLE' }]
    case 'boolean':
      return [{ ...base, type: 'BOOLEAN' }]
    case 'timestamp':
      return [
        {
          ...base,
          type: 'INT64',
          converted_type: 'TIMESTAMP_MILLIS',
          logical_type: { type: 'TIMESTAMP', isAdjustedToUTC: true, unit: 'MILLIS' },
        },
      ]
    case 'struct':
    case 'list':
      throw new Error('unreachable')
  }
}

function schemaElements(c: Column): SchemaElement[] {
  const repetition = c.nullable ? 'OPTIONAL' : 'REQUIRED'
  if (c.type === 'struct') {
    return [
      { name: c.name, repetition_type: repetition, num_children: c.fields.length },
      ...c.fields.flatMap(schemaElements),
    ]
  }
  if (c.type === 'list') {
    return [
      { name: c.name, repetition_type: repetition, converted_type: 'LIST', num_children: 1 },
      { name: 'list', repetition_type: 'REPEATED', num_children: 1 },
      { name: 'element', type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'REQUIRED' },
    ]
  }
  return leafElement(c, repetition)
}

/** Parquet schema (root + columns) built from columns.ts. */
export function parquetSchema(): SchemaElement[] {
  return [{ name: 'root', num_children: COLUMNS.length }, ...COLUMNS.flatMap(schemaElements)]
}

// ------------------------------------------------------------------------------- conversion

interface Ctx {
  issues: EncodeIssues
  batchKey: string | null
}

function note(map: Map<string, FieldIssue>, field: string, batchKey: string | null): void {
  const cur = map.get(field)
  if (cur) cur.count++
  else map.set(field, { count: 1, batchKey })
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Convert one value. Throws BadField when a non-nullable column cannot be produced. */
function convert(v: unknown, c: Column, path: string, ctx: Ctx): unknown {
  if (v === null || v === undefined) {
    if (c.nullable) return null
    throw new BadField(path)
  }
  const bad = (): null => {
    if (!c.nullable) throw new BadField(path)
    note(ctx.issues.coerced, path, ctx.batchKey)
    return null
  }
  switch (c.type) {
    case 'string':
      return typeof v === 'string' ? v : bad()
    case 'boolean':
      return typeof v === 'boolean' ? v : bad()
    case 'int32':
      return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 2 ** 31
        ? Math.trunc(v)
        : bad()
    case 'int64': // hyparquet-writer wants bigint for INT64
      return typeof v === 'number' && Number.isFinite(v) ? BigInt(Math.trunc(v)) : bad()
    case 'double':
      return typeof v === 'number' && Number.isFinite(v) ? v : bad()
    case 'timestamp': {
      const ms = typeof v === 'string' ? Date.parse(v) : NaN
      return Number.isNaN(ms) ? bad() : new Date(ms)
    }
    case 'json':
      return JSON.stringify(v) ?? bad()
    case 'list': {
      if (!Array.isArray(v)) return bad()
      const out: string[] = []
      for (const e of v) {
        if (typeof e === 'string') out.push(e)
        else note(ctx.issues.coerced, path, ctx.batchKey) // drop a non-string element
      }
      return out
    }
    case 'struct': {
      if (!isObject(v)) return bad()
      const out: Record<string, unknown> = {}
      const known = new Set(c.fields.map((f) => f.name))
      for (const key of Object.keys(v)) {
        if (!known.has(key)) note(ctx.issues.unmapped, `${path}.${key}`, ctx.batchKey)
      }
      for (const f of c.fields) out[f.name] = convert(v[f.name], f, `${path}.${f.name}`, ctx)
      return out
    }
  }
}

interface Converted {
  values: unknown[]
  key: [event: string, ts: number, messageId: string]
  ts: number
  schemaVersion: number
  enrichVersion: number | null
}

const IDX = Object.fromEntries(COLUMNS.map((c, i) => [c.name, i])) as Record<string, number>

function convertRow(row: unknown, ctx: Ctx): Converted | null {
  if (!isObject(row)) {
    note(ctx.issues.badRows, '(row)', ctx.batchKey)
    return null
  }
  const known = new Set(COLUMNS.map((c) => c.name))
  for (const key of Object.keys(row)) {
    if (!known.has(key)) note(ctx.issues.unmapped, key, ctx.batchKey)
  }
  const values: unknown[] = []
  try {
    for (const c of COLUMNS) values.push(convert(row[c.name], c, c.name, ctx))
  } catch (e) {
    if (e instanceof BadField) {
      note(ctx.issues.badRows, e.field, ctx.batchKey)
      return null
    }
    throw e
  }
  const ts = (values[IDX.timestamp] as Date).getTime()
  const enriched = values[IDX.enriched] as { version: number | null }
  return {
    values,
    key: [values[IDX.event] as string, ts, values[IDX.messageId] as string],
    ts,
    schemaVersion: values[IDX.schemaVersion] as number,
    enrichVersion: enriched.version,
  }
}

function compareKeys(a: Converted, b: Converted): number {
  if (a.key[0] !== b.key[0]) return a.key[0] < b.key[0] ? -1 : 1
  if (a.key[1] !== b.key[1]) return a.key[1] - b.key[1]
  if (a.key[2] !== b.key[2]) return a.key[2] < b.key[2] ? -1 : 1
  return 0
}

// ----------------------------------------------------------------------------------- encode

/**
 * Accumulates converted rows of one part, then writes the file. Rows are converted as they are added so
 * the raw JSON objects can be garbage collected batch by batch (the isolate has 128 MB).
 * Keeps the first row per messageId; rows that cannot be represented are skipped and reported in `issues`.
 */
export class PartBuilder {
  readonly issues: EncodeIssues = { badRows: new Map(), coerced: new Map(), unmapped: new Map() }
  private readonly rows: Converted[] = []
  private readonly seen = new Set<string>()

  get size(): number {
    return this.rows.length
  }

  /** Record a row that was dropped before it reached add() (e.g. unknown schemaVersion). */
  skip(field: string, batchKey: string | null): void {
    note(this.issues.badRows, field, batchKey)
  }

  add(row: unknown, batchKey: string | null = null): void {
    const id = isObject(row) ? row.messageId : undefined
    if (typeof id === 'string') {
      if (this.seen.has(id)) return
      this.seen.add(id)
    }
    const converted = convertRow(row, { issues: this.issues, batchKey })
    if (converted) this.rows.push(converted)
  }

  /** Sort by (event, timestamp, messageId) and write zstd Parquet. Never throws for bad data. */
  finish(): EncodeResult {
    const converted = this.rows
    converted.sort(compareKeys)
    const stats: EncodeStats = {
      events: converted.length,
      minTs: Infinity,
      maxTs: -Infinity,
      eventDays: {},
      rowVersions: [],
      enrichVersions: [],
    }
    const rowV = new Set<number>()
    const enrV = new Set<number>()
    for (const c of converted) {
      if (c.ts < stats.minTs) stats.minTs = c.ts
      if (c.ts > stats.maxTs) stats.maxTs = c.ts
      const day = new Date(c.ts).toISOString().slice(0, 10)
      stats.eventDays[day] = (stats.eventDays[day] ?? 0) + 1
      rowV.add(c.schemaVersion)
      if (c.enrichVersion !== null) enrV.add(c.enrichVersion)
    }
    stats.rowVersions = [...rowV].sort((a, b) => a - b)
    stats.enrichVersions = [...enrV].sort((a, b) => a - b)
    if (converted.length === 0) {
      stats.minTs = 0
      stats.maxTs = 0
      return { bytes: new Uint8Array(0), stats, issues: this.issues }
    }

    const columnData = COLUMNS.map((c, i) => ({
      name: c.name,
      data: converted.map((r) => r.values[i]),
    }))
    const writer = new ByteWriter()
    parquetWrite({
      writer,
      columnData: columnData as WriteOptions['columnData'],
      schema: parquetSchema(),
      codec: 'ZSTD',
      // Native zstd from node:zlib (workerd with nodejs_compat; Node in tests). Level 3 = zlib default.
      compressors: { ZSTD: (input: Uint8Array) => zstdCompressSync(input) },
      statistics: true,
      rowGroupSize: limits.rowGroupRows,
      createdBy: `${WRITER_NAME} ${WRITER_VERSION}`,
      kvMetadata: [
        { key: 'row_schema_version', value: stats.rowVersions.join(',') },
        { key: 'enrichment_version', value: stats.enrichVersions.join(',') },
        { key: 'writer', value: `pulse-live-do ${WRITER_NAME}@${WRITER_VERSION}` },
      ],
    })
    return { bytes: writer.getBytes(), stats, issues: this.issues }
  }
}

/** Convenience for tests and benchmarks: encode already-upcast rows (first messageId wins). */
export function encodeParquet(
  rows: readonly StoredEvent[],
  options: EncodeOptions = {},
): EncodeResult {
  const b = new PartBuilder()
  for (let i = 0; i < rows.length; i++) b.add(rows[i], options.batchKeys?.[i] ?? null)
  return b.finish()
}

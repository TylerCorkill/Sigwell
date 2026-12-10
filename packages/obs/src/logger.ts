import * as Sentry from '@sentry/cloudflare'

export type Service = 'collector' | 'query' | 'live-do'
export type Level = 'debug' | 'info' | 'warn' | 'error'

/** The ONLY keys that may be logged. */
export interface LogFields {
  requestId?: string
  route?: string
  method?: string
  status?: number
  durationMs?: number
  projectId?: string
  writeKeyId?: string
  batchKey?: string
  clerkUserId?: string
  events?: number
  accepted?: number
  rejected?: number
  bytes?: number
  isNew?: boolean
  errorCode?: string
  engine?: string
  op?: string
  dbSizeBytes?: number
  attempt?: number
  /** T20 `live_upgrade`: result of one /api/live attempt. */
  outcome?: string
  /** T20 `live_upgrade`: handler duration in milliseconds. */
  ms?: number
  // T11 collector pipeline
  consentDropped?: number
  rejectCodes?: Record<string, number>
  r2Ms?: number
  doMs?: number
  gzBytes?: number
  /** failing sink: 'r2' | 'live-do' */
  sink?: string
  /** failing R2 object: 'incoming' | 'rejected' */
  object?: string
  /** String(error) of a swallowed failure; never a payload */
  error?: string
  // T12 collector AE writer
  /** why a sink wrote nothing, e.g. 'hmac_key_invalid' */
  reason?: string
  /** rows/points that failed */
  failed?: number
  /** rows attempted */
  total?: number
  // T16 LiveDO archive
  /** UTC day being archived, YYYY-MM-DD */
  day?: string
  /** R2 key of an archive part */
  path?: string
  encodeMs?: number
  files?: number
  /** a column name (archive_bad_row, archive_coerced_field) */
  field?: string
  count?: number
  archive_cpu_ms?: number
  archive_rows?: number
  archive_bytes?: number
  archive_sql_rows_written?: number
}

export interface Logger {
  debug(msg: string, f?: LogFields): void
  info(msg: string, f?: LogFields): void
  warn(msg: string, f?: LogFields): void
  error(msg: string, f?: LogFields, err?: unknown): void
  child(f: LogFields): Logger
}

const ALLOWED = new Set<string>([
  'requestId',
  'route',
  'method',
  'status',
  'durationMs',
  'projectId',
  'writeKeyId',
  'batchKey',
  'clerkUserId',
  'events',
  'accepted',
  'rejected',
  'bytes',
  'isNew',
  'errorCode',
  'engine',
  'op',
  'dbSizeBytes',
  'attempt',
  'outcome',
  'ms',
  'consentDropped',
  'rejectCodes',
  'r2Ms',
  'doMs',
  'gzBytes',
  'sink',
  'object',
  'error',
  'reason',
  'failed',
  'total',
  'day',
  'path',
  'encodeMs',
  'files',
  'field',
  'count',
  'archive_cpu_ms',
  'archive_rows',
  'archive_bytes',
  'archive_sql_rows_written',
])
const TAG_KEYS = ['requestId', 'projectId', 'route', 'errorCode', 'status'] as const
const MAX_STR = 200

function truncate(s: string): string {
  return s.length > MAX_STR ? s.slice(0, MAX_STR) + '…' : s
}

function clean(f: LogFields | undefined): {
  kept: Record<string, string | number | boolean>
  dropped: string[]
} {
  const kept: Record<string, string | number | boolean> = {}
  const dropped: string[] = []
  for (const [k, v] of Object.entries(f ?? {})) {
    if (!ALLOWED.has(k)) {
      dropped.push(k)
      continue
    }
    if (v === undefined || v === null) continue
    if (typeof v === 'number' || typeof v === 'boolean') kept[k] = v
    else if (typeof v === 'string') kept[k] = truncate(v)
    else kept[k] = truncate(JSON.stringify(v) ?? String(v))
  }
  return { kept, dropped }
}

export function createLogger(base: { service: Service; env: string; requestId?: string }): Logger {
  return make(base, {})
}

function make(
  base: { service: Service; env: string; requestId?: string },
  inherited: LogFields,
): Logger {
  const baseFields: Record<string, unknown> = { service: base.service, env: base.env }
  if (base.requestId !== undefined) baseFields.requestId = base.requestId

  function emit(level: Level, msg: string, f?: LogFields): Record<string, unknown> {
    const { kept, dropped } = clean({ ...inherited, ...f })
    const sink = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log
    const ts = new Date().toISOString()
    if (dropped.length > 0) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          msg: 'dropped log fields',
          ...baseFields,
          ts,
          dropped,
        }),
      )
    }
    const line = { level, msg: String(msg), ...baseFields, ts, ...kept }
    sink(JSON.stringify(line))
    return kept
  }

  return {
    debug(msg, f) {
      if (base.env !== 'dev') return
      emit('debug', msg, f)
    },
    info: (msg, f) => void emit('info', msg, f),
    warn: (msg, f) => void emit('warn', msg, f),
    error(msg, f, err) {
      const kept = emit('error', msg, f)
      const all: Record<string, unknown> = {
        ...(base.requestId !== undefined ? { requestId: base.requestId } : {}),
        ...kept,
      }
      const tags: Record<string, string> = {}
      for (const k of TAG_KEYS) if (all[k] !== undefined) tags[k] = String(all[k])
      Sentry.captureException(err ?? new Error(msg), { tags, contexts: { log: all } })
    },
    child: (f) => make(base, { ...inherited, ...f }),
  }
}

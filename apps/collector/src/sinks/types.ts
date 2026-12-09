import type { QuarantinedEvent, StoredEvent } from '@analytics/spec'

export interface SinkBatch {
  projectId: string
  /** "sha256:<hex>" */
  batchKey: string
  hex: string
  /** Receive day, UTC YYYY-MM-DD */
  day: string
  receivedAtMs: number
  /** batchKey already filled */
  rows: StoredEvent[]
  quarantined: QuarantinedEvent[]
  /** gzip NDJSON of `rows` */
  gzRows: Uint8Array
  /** projects.hmac_secret (64 hex chars) for the AE distinctIdHash. Never log it. */
  hmacSecret: string
}

export type SinkResult =
  | { ok: true; isNew?: boolean } // isNew only from the DO sink
  | { ok: false; code: 'unavailable' | 'storage_full'; retryAfterSec: number; error?: unknown }

/** Doc 00 s3.2: sinks sit behind one interface so a later Kafka/ClickHouse sink is one more implementation. */
export interface EventSink {
  name: 'r2' | 'live-do' | 'ae' | string
  /** Durable sinks gate the 200; derived sinks never do. */
  durable: boolean
  write(batch: SinkBatch, env: Env, ctx: ExecutionContext): Promise<SinkResult>
}

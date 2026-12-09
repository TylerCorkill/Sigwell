import { jsonError } from '@analytics/http'
import type { WriteKeyInfo } from './auth/write-key-cache'

export interface BatchInput {
  requestId: string
  receivedAt: Date
  key: WriteKeyInfo
  origin: string | null
  /** `writeKey` is removed before hand-off. Everything else is unvalidated (T10 validates). */
  body: { batch: unknown[]; sentAt?: unknown; context?: unknown; attempt?: unknown }
  /** index -> UTF-8 byte length, for events larger than MAX_EVENT_BYTES (T10 rejects them). */
  oversized: Map<number, number>
}

export type RunPipeline = (input: BatchInput, env: Env, ctx: ExecutionContext) => Promise<Response>

/** Stub: never acks. T10/T11 replace it. An ack without a durable write would lose data. */
export const runPipeline: RunPipeline = async () =>
  jsonError({
    status: 503,
    code: 'unavailable',
    message: 'pipeline not implemented',
    retryable: true,
    retryAfterSec: 5,
  })

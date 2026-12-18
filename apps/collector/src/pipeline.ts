import { json, jsonError } from '@analytics/http'
import { createLogger, type LogFields, type Logger } from '@analytics/obs'
import type { BatchAccepted } from '@analytics/spec'
import type { WriteKeyInfo } from './auth/write-key-cache'
import { logSummary, normaliseBatch } from './normalise'
import { computeBatchKey } from './sinks/batch-key'
import { aeSink } from './sinks/ae'
import { liveDoSink } from './sinks/live-do'
import { gzipText, R2PutError, r2Sink, toNdjson } from './sinks/r2'
import type { EventSink, SinkBatch, SinkResult } from './sinks/types'

export interface BatchInput {
  requestId: string
  receivedAt: Date
  key: WriteKeyInfo
  origin: string | null
  /** `writeKey` is removed before hand-off. Everything else is unvalidated (T10 validates). */
  body: { batch: unknown[]; sentAt?: unknown; context?: unknown; attempt?: unknown }
  /** index -> UTF-8 byte length, for events larger than MAX_EVENT_BYTES (T10 rejects them). */
  oversized: Map<number, number>
  /** request.cf, for geo (T10) */
  cf?: IncomingRequestCfProperties
}

/** The request's logger and log line; the pipeline merges its fields into `log`. */
export interface PipelineObs {
  log: LogFields
  logger: Logger
}

export type RunPipeline = (
  input: BatchInput,
  env: Env,
  ctx: ExecutionContext,
  obs?: PipelineObs,
) => Promise<Response>

export const DEFAULT_SINKS: EventSink[] = [r2Sink, liveDoSink, aeSink]

/** EXPERIMENT (do not merge): steps to skip for the current request (x-exp-skip). */
export const expSkip = new Set<string>()

const FAIL_MESSAGE = {
  unavailable: 'durable write failed; retry',
  storage_full: 'project storage is full; retry later',
} as const

/**
 * Order (doc 00 s2 steps 3-6): normalise, batch key, gzip, then every durable sink in list
 * order (r2 -> live-do), strictly sequential: a later sink is not called if an earlier one
 * failed. Only then the derived sinks (AE) via ctx.waitUntil, and only for a new, non-empty
 * batch. Nothing is retried here (the SDK retries) and no durable write is waitUntil'd.
 *
 * Known, accepted inconsistency: a retry has a later receivedAt, so its rows (same events,
 * different receivedAt/timestamp) overwrite incoming/, while the DO keeps (and later archives)
 * the first copy. A retry that crosses UTC midnight lands under the next dt= in incoming/; the
 * DO still dedupes it, and the old object stays until the 30-day lifecycle rule deletes it.
 * DuckDB dedupes on messageId anyway (doc 00 s4).
 */
export function createPipeline(sinks: EventSink[]): RunPipeline {
  return async (input, env, ctx, obs) => {
    const logger =
      obs?.logger ??
      createLogger({ service: 'collector', env: env.ENVIRONMENT, requestId: input.requestId })
    const log: LogFields = obs?.log ?? {}
    const day = input.receivedAt.toISOString().slice(0, 10)
    if (expSkip.has('pipeline')) return json({ ok: true, exp: 'pipeline skipped' })

    const normalised = await normaliseBatch(input, {
      cf: input.cf,
      collectorVersion: env.COLLECTOR_VERSION,
    })
    Object.assign(log, logSummary(normalised))

    const { key, hex } = await computeBatchKey(normalised.allMessageIds)
    log.batchKey = key
    for (const row of normalised.rows) row.ingest.batchKey = key
    for (const q of normalised.quarantined) q.batchKey = key

    const gzRows = await gzipText(toNdjson(normalised.rows))
    log.gzBytes = gzRows.byteLength
    const batch: SinkBatch = {
      projectId: input.key.projectId,
      batchKey: key,
      hex,
      day,
      receivedAtMs: input.receivedAt.getTime(),
      rows: normalised.rows,
      quarantined: normalised.quarantined,
      gzRows,
      hmacSecret: input.key.hmacSecret,
    }

    let isNew = false
    for (const sink of sinks.filter((s) => s.durable)) {
      if (expSkip.has(sink.name)) {
        isNew = true
        continue
      }
      const t0 = Date.now()
      let res: SinkResult
      try {
        res = await sink.write(batch, env, ctx)
      } catch (error) {
        res = { ok: false, code: 'unavailable', retryAfterSec: 5, error }
      }
      const ms = Date.now() - t0
      if (sink.name === 'r2') log.r2Ms = ms
      else if (sink.name === 'live-do') log.doMs = ms
      if (!res.ok) {
        log.sink = sink.name
        log.errorCode = res.code
        if (res.error instanceof R2PutError) log.object = res.error.object
        if (res.error !== undefined) log.error = String(res.error)
        logger.warn('sink_failed', log)
        return jsonError({
          status: 503,
          code: res.code,
          message: FAIL_MESSAGE[res.code],
          retryable: true,
          retryAfterSec: res.retryAfterSec,
        })
      }
      if (res.isNew !== undefined) isNew = res.isNew
    }
    log.isNew = isNew

    if (isNew && batch.rows.length > 0) {
      for (const sink of sinks.filter((s) => !s.durable)) {
        if (expSkip.has(sink.name)) continue
        ctx.waitUntil(
          Promise.resolve()
            .then(() => sink.write(batch, env, ctx))
            .catch((err: unknown) =>
              logger.warn('ae_write_failed', {
                batchKey: key,
                projectId: batch.projectId,
                error: String(err),
              }),
            ),
        )
      }
    }

    const body: BatchAccepted = {
      ok: true,
      batchKey: key,
      duplicate: !isNew,
      accepted: normalised.rows.length,
      rejected: normalised.rejected,
      warnings: [], // tracking-plan warnings come with T40
    }
    return json(body)
  }
}

export const runPipeline: RunPipeline = createPipeline(DEFAULT_SINKS)

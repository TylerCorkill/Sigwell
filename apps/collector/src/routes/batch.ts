import { HttpError, json, jsonError, type Handler } from '@analytics/http'
import { createLogger, type LogFields } from '@analytics/obs'
import { sha256Hex } from '@analytics/db'
import { parseBatchBody, readBody } from '../body'
import { resolveKey } from '../auth/resolve-key'
import { lookupWriteKey, type WriteKeyInfo } from '../auth/write-key-cache'
import { MAX_BODY_BYTES, MAX_EVENT_BYTES, MAX_EVENTS } from '../limits'
import type { BatchInput, RunPipeline } from '../pipeline'
import { checkRateLimit } from '../rate-limit'
import { originNotAllowed, tooLarge, unauthorized, unavailable } from '../responses'

/** sha256 of the empty string: the batchKey of an empty batch. */
const EMPTY_BATCH_KEY = 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

export interface BatchDeps {
  runPipeline: RunPipeline
  /** Clock for the key cache TTL (tests inject one). */
  now?: () => number
}

export function batchHandler(deps: BatchDeps): Handler<Env> {
  const now = deps.now ?? Date.now
  return async (ctx) => {
    const receivedAt = new Date()
    const logger = createLogger({
      service: 'collector',
      env: ctx.env.ENVIRONMENT,
      requestId: ctx.requestId,
    })
    // LogFields only: never the key, Authorization or payloads.
    const log: LogFields = { route: '/v1/batch', method: 'POST' }
    let res: Response
    try {
      res = await handle(ctx, receivedAt, log)
    } catch (err) {
      if (err instanceof HttpError) {
        res = jsonError(err.spec)
      } else {
        log.errorCode = 'internal_error'
        logger.error('batch failed', log, err)
        res = jsonError({
          status: 500,
          code: 'internal_error',
          message: 'internal error',
          retryable: true,
          retryAfterSec: 5,
        })
      }
    }
    log.status = res.status
    log.durationMs = Date.now() - receivedAt.getTime()
    if (res.status !== 200 && log.errorCode === undefined) {
      log.errorCode = await errorCode(res)
    }
    // warn (not error) for failures: Sentry only gets unexpected throws.
    if (res.status < 400) logger.info('batch request', log)
    else logger.warn('batch request', log)
    return res
  }

  async function handle(
    ctx: Parameters<Handler<Env>>[0],
    receivedAt: Date,
    log: LogFields,
  ): Promise<Response> {
    const { request, env } = ctx

    // 1. Content-Length pre-check
    const cl = request.headers.get('Content-Length')
    if (cl !== null && /^\d+$/.test(cl.trim()) && Number(cl) > MAX_BODY_BYTES) {
      return tooLarge(`body is ${Number(cl)} bytes; limit is ${MAX_BODY_BYTES} bytes`)
    }

    // 2-3. read, decode, parse
    const { text, bytes } = await readBody(request)
    log.bytes = bytes
    const body = parseBatchBody(text)
    log.events = body.batch.length

    // 4. resolve key
    const key = resolveKey(request.headers.get('Authorization'), body)
    delete body.writeKey
    if (key === null) return unauthorized()
    let row
    try {
      row = await lookupWriteKey(env, await sha256Hex(key), now)
    } catch {
      log.errorCode = 'unavailable'
      return unavailable('key lookup failed; retry')
    }
    if (row !== null && 'corrupt' in row) {
      log.writeKeyId = row.id
      log.errorCode = 'key_row_invalid'
      return unauthorized()
    }
    if (
      row === null ||
      (row.kind !== 'write' && row.kind !== 'server') ||
      row.revokedAt !== null ||
      (row.expiresAt !== null && row.expiresAt <= receivedAt.getTime())
    ) {
      return unauthorized()
    }
    const info: WriteKeyInfo = { ...row, kind: row.kind }
    log.projectId = info.projectId
    log.writeKeyId = info.id

    // 5. origin allow-list
    const origin = request.headers.get('Origin')
    if (
      info.allowedOrigins.length > 0 &&
      origin !== null &&
      !info.allowedOrigins.includes(origin)
    ) {
      return originNotAllowed(origin)
    }

    // 6. rate-limit hook (T13)
    const rl = await checkRateLimit(info, env)
    if (!rl.ok) return rl.response

    // 7. event count
    const n = body.batch.length
    if (n > MAX_EVENTS) return tooLarge(`batch has ${n} events; limit is ${MAX_EVENTS}`)
    if (n === 0) {
      return json({
        ok: true,
        batchKey: EMPTY_BATCH_KEY,
        duplicate: false,
        accepted: 0,
        rejected: [],
      })
    }

    // 8. per-event size
    const encoder = new TextEncoder()
    const oversized = new Map<number, number>()
    body.batch.forEach((item, i) => {
      const size = encoder.encode(JSON.stringify(item)).length
      if (size > MAX_EVENT_BYTES) oversized.set(i, size)
    })

    // 9. hand off
    const input: BatchInput = {
      requestId: ctx.requestId,
      receivedAt,
      key: info,
      origin,
      body,
      oversized,
    }
    return deps.runPipeline(input, env, ctx.exec as ExecutionContext)
  }
}

async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const b = (await res.clone().json()) as { error?: { code?: string } }
    return b.error?.code
  } catch {
    return undefined
  }
}

import { validateWireEvent } from '@analytics/spec'
import type { QuarantinedEvent, RejectCode, StoredEvent } from '@analytics/spec'
import type { BatchInput } from '../pipeline'
import { deriveMessageId } from './message-id'
import { buildQuarantine, buildRow, isObj, type Obj } from './row'
import { computeTime, parseInstant } from './time'

export interface NormaliseOptions {
  cf: IncomingRequestCfProperties | undefined // request.cf, for geo
  collectorVersion: string // env.COLLECTOR_VERSION
}

export interface RejectedItem {
  index: number
  messageId?: string
  code: RejectCode
  message: string
  path: string
}

export interface NormalisedBatch {
  /** accepted events, in batch order; ingest.batchKey = '' (T11 fills it) */
  rows: StoredEvent[]
  /** batchKey = '' (T11 fills it) */
  quarantined: QuarantinedEvent[]
  rejected: RejectedItem[]
  /** count of consent_denied items (also listed in `rejected`) */
  consentDropped: number
  /** one per batch item, in batch order, used by T11 for the batch key */
  allMessageIds: string[]
}

const TYPES = ['track', 'page', 'screen', 'identify', 'group', 'alias']
const nonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/** Counts for the per-request log line (no payloads, ids or IPs). T11 merges this into `log`. */
export function logSummary(n: NormalisedBatch): {
  accepted: number
  rejected: number
  consentDropped: number
  rejectCodes: Record<string, number>
} {
  const rejectCodes: Record<string, number> = {}
  for (const r of n.rejected) rejectCodes[r.code] = (rejectCodes[r.code] ?? 0) + 1
  return {
    accepted: n.rows.length,
    rejected: n.rejected.length,
    consentDropped: n.consentDropped,
    rejectCodes,
  }
}

/** `/context/<key>/...` -> key (JSON Pointer unescaped), else null. */
function contextKey(path: string): string | null {
  const m = /^\/context\/([^/]+)/.exec(path)
  return m ? m[1]!.replace(/~1/g, '/').replace(/~0/g, '~') : null
}

/**
 * Validate and normalise every item of a batch. Pure: no I/O, no clock (time comes from
 * `input.receivedAt`). One bad item never fails the batch: it is rejected and quarantined.
 */
export async function normaliseBatch(
  input: BatchInput,
  opts: NormaliseOptions,
): Promise<NormalisedBatch> {
  const { key, body } = input
  const receivedMs = input.receivedAt.getTime()
  const receivedIso = input.receivedAt.toISOString()
  const out: NormalisedBatch = {
    rows: [],
    quarantined: [],
    rejected: [],
    consentDropped: 0,
    allMessageIds: [],
  }
  const batchCtx: Obj = isObj(body.context) ? body.context : {}
  const batchContextMerged = Object.keys(batchCtx).length > 0
  const batchSentAtMs = parseInstant(body.sentAt)

  for (let i = 0; i < body.batch.length; i++) {
    const item: unknown = body.batch[i]
    const rec: Obj | null = isObj(item) ? item : null
    const rawId = rec?.messageId
    const given = nonEmptyString(rawId) ? rawId : undefined
    // allMessageIds is set for every item so the batch key is stable across retries.
    const messageIdForKey = given ?? (await deriveMessageId(item))
    out.allMessageIds.push(messageIdForKey)

    const reject = (code: RejectCode, message: string, path: string) => {
      const r: RejectedItem = { index: i, code, message, path }
      if (typeof rawId === 'string') r.messageId = rawId
      out.rejected.push(r)
      out.quarantined.push(
        buildQuarantine({ key, receivedAt: receivedIso, index: i, code, message, path, item }),
      )
    }
    const at = `/batch/${i}`

    // 1. too large
    const bytes = input.oversized.get(i)
    if (bytes !== undefined) {
      reject('event_too_large', `event is ${bytes} bytes; limit is 32768`, at)
      continue
    }
    // 2. not an object
    if (rec === null) {
      reject('invalid_event', 'event must be a JSON object', at)
      continue
    }
    // 3. merge context (shallow; the event's keys win)
    const evCtx: Obj = isObj(rec.context) ? rec.context : {}
    const merged: Obj = { ...batchCtx, ...evCtx }
    // 4. consent
    const consent = isObj(merged.consent) ? merged.consent : undefined
    const prefs = isObj(consent?.categoryPreferences) ? consent.categoryPreferences : undefined
    if (prefs?.analytics === false) {
      const r: RejectedItem = {
        index: i,
        code: 'consent_denied',
        message: 'analytics consent denied',
        path: `${at}/context/consent`,
      }
      if (typeof rawId === 'string') r.messageId = rawId
      out.rejected.push(r)
      out.consentDropped++
      continue
    }
    // 5. type
    if (typeof rec.type !== 'string' || !TYPES.includes(rec.type)) {
      reject('unsupported_type', `unsupported type ${String(rec.type)}`, `${at}/type`)
      continue
    }
    // 6. identity
    if (!nonEmptyString(rec.anonymousId) && !nonEmptyString(rec.userId)) {
      reject('missing_identity', 'anonymousId or userId is required', at)
      continue
    }
    // 7. messageId
    const derived = rec.messageId === undefined
    const messageId: unknown = derived ? messageIdForKey : rec.messageId
    // 8. schema
    const verdict = validateWireEvent({
      ...rec,
      messageId,
      context: rec.context !== undefined && !isObj(rec.context) ? rec.context : merged,
    })
    if (!verdict.ok) {
      const k = contextKey(verdict.path)
      const fromBatch = k !== null && !Object.hasOwn(evCtx, k)
      // T05's validator says "Expected required property"; the documented text is friendlier.
      const trackNoName =
        rec.type === 'track' &&
        verdict.path === '/event' &&
        (rec.event === undefined || rec.event === '')
      const message = trackNoName ? 'track requires a non-empty `event`' : verdict.message
      reject('invalid_event', message, fromBatch ? verdict.path : `${at}${verdict.path}`)
      continue
    }
    // 9. reserved names
    if (rec.type === 'track' && typeof rec.event === 'string' && rec.event.startsWith('$')) {
      reject('reserved_event_name', 'event names starting with $ are reserved', `${at}/event`)
      continue
    }
    // 10. time
    const originalMs = parseInstant(rec.timestamp)
    if (originalMs === null) {
      reject('invalid_event', 'timestamp is not a valid date-time', `${at}/timestamp`)
      continue
    }
    let sentAtMs = batchSentAtMs
    if (rec.sentAt !== undefined) {
      sentAtMs = parseInstant(rec.sentAt)
      if (sentAtMs === null) {
        reject('invalid_event', 'sentAt is not a valid date-time', `${at}/sentAt`)
        continue
      }
    }
    const time = computeTime(originalMs, sentAtMs, receivedMs)
    if (time.outOfRange) {
      reject(
        'timestamp_out_of_range',
        `event time ${time.timestamp} is more than 31 days before receipt; use /v1/import`,
        `${at}/timestamp`,
      )
      continue
    }
    // 11. row
    out.rows.push(
      buildRow({
        item: rec,
        merged,
        messageId: messageId as string,
        messageIdDerived: derived,
        batchContextMerged,
        time,
        key,
        cf: opts.cf,
        collectorVersion: opts.collectorVersion,
      }),
    )
  }
  return out
}

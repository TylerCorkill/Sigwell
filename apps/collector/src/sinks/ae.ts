import { createLogger } from '@analytics/obs'
import { AE_LAYOUT_V1, type AeDataPoint, type StoredEvent } from '@analytics/spec'
import { getHmacKey, hashWithKey } from './ae-hash'
import type { EventSink, SinkBatch } from './types'

/** AE allows 16 KB of blobs per point (doc 00 s8); per-blob cap = min(256, floor(16384 / 20)). */
const TOTAL_BLOB_LIMIT_BYTES = 16 * 1024
export const MAX_BLOB_BYTES = Math.min(
  256,
  Math.floor(TOTAL_BLOB_LIMIT_BYTES / AE_LAYOUT_V1.blobs.length),
)

const encoder = new TextEncoder()

/** Cuts to at most `maxBytes` UTF-8 bytes on a character boundary, no ellipsis. */
export function truncateUtf8(s: string, maxBytes: number = MAX_BLOB_BYTES): string {
  if (s.length * 3 <= maxBytes || encoder.encode(s).length <= maxBytes) return s
  let bytes = 0
  let end = 0
  for (const ch of s) {
    const n = encoder.encode(ch).length
    if (bytes + n > maxBytes) break
    bytes += n
    end += ch.length
  }
  return s.slice(0, end)
}

const blob = (v: string | null | undefined): string | null =>
  v === undefined || v === null || v === '' ? null : truncateUtf8(v)

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined

/** Pure. Order comes from AE_LAYOUT_V1 so it cannot drift from the spec / query compiler. */
export function buildAePoint(row: StoredEvent, distinctIdHash: string): AeDataPoint {
  const props = row.properties as Record<string, unknown> | undefined
  const e = row.enriched
  const blobBySlot: Record<(typeof AE_LAYOUT_V1.blobs)[number], string | null | undefined> = {
    event: row.event,
    distinctIdHash,
    sessionId: e.sessionId,
    path: e.page?.path,
    referrerDomain: e.page?.referrerDomain,
    country: row.ingest.geo.country,
    regionCode: row.ingest.geo.regionCode,
    os: e.ua?.os,
    browser: e.ua?.browser,
    deviceType: e.ua?.deviceType,
    utmSource: e.campaign?.source,
    utmCampaign: e.campaign?.name,
    // Promoted properties: always null in v0 (T41 fills them).
    promoted1: null,
    promoted2: null,
    promoted3: null,
    promoted4: null,
    promoted5: null,
    promoted6: null,
    promoted7: null,
    promoted8: null,
  }
  const duration = num(props?.duration_ms)
  const doubleBySlot: Record<(typeof AE_LAYOUT_V1.doubles)[number], number> = {
    eventTimeMs: Date.parse(row.timestamp),
    value: num(props?.revenue) ?? num(props?.value) ?? 0,
    durationMs: duration !== undefined && duration >= 0 ? duration : 0,
    countWeight: 1 / (e.sampleRate ?? 1),
    layoutVersion: AE_LAYOUT_V1.version,
    receivedAtMs: Date.parse(row.receivedAt),
  }
  return {
    indexes: [row.projectId],
    blobs: AE_LAYOUT_V1.blobs.map((name) => blob(blobBySlot[name])),
    doubles: AE_LAYOUT_V1.doubles.map((name) => doubleBySlot[name]),
  }
}

/** Derived sink: never gates the ack, never throws. Failures are logged without ids or values. */
export const aeSink: EventSink = {
  name: 'ae',
  durable: false,
  async write(batch: SinkBatch, env: Env) {
    const logger = createLogger({ service: 'collector', env: env.ENVIRONMENT })
    const { rows, batchKey, projectId } = batch
    const total = rows.length

    let key: CryptoKey
    try {
      key = await getHmacKey(projectId, batch.hmacSecret)
    } catch {
      logger.warn('ae_write_failed', {
        batchKey,
        projectId,
        reason: 'hmac_key_invalid',
        failed: total,
        total,
      })
      return { ok: true as const }
    }

    const hashes = await Promise.allSettled(
      rows.map((r) => hashWithKey(key, (r.userId ?? r.anonymousId) as string)),
    )
    let failed = 0
    // A batch has <= 100 rows (T09), under AE's 250 writeDataPoint calls per invocation: no chunking.
    rows.forEach((row, i) => {
      const h = hashes[i]!
      if (h.status === 'rejected') {
        failed++
        return
      }
      try {
        env.EVENTS_AE.writeDataPoint(buildAePoint(row, h.value))
      } catch {
        failed++
      }
    })
    if (failed > 0) logger.warn('ae_write_failed', { batchKey, projectId, failed, total })
    return { ok: true as const }
  },
}

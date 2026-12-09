import type { LiveIngestEvent, StoredEvent } from '@analytics/spec'

/** T10 guarantees every row passed validateStoredEvent, so no edge cases here. */
export function toLiveIngestEvent(row: StoredEvent): LiveIngestEvent {
  const e: LiveIngestEvent = {
    messageId: row.messageId,
    event: row.event,
    ts: Date.parse(row.timestamp),
    country: row.ingest.geo.country,
    weight: 1 / (row.enriched.sampleRate ?? 1),
    who: row.userId ? 'user:' + row.userId : 'anon:' + (row.anonymousId ?? '').slice(0, 8),
  }
  const os = row.enriched.ua?.os
  if (os !== undefined) e.os = os
  const path = row.enriched.page?.path
  if (path !== undefined) e.path = path
  return e
}

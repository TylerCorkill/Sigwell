// Internal RPC contract between the collector and the project's Live Durable Object (T14).
// Plain TypeScript, not TypeBox: it is not a published JSON Schema.

/** One accepted (stored) event, pre-digested by the collector so the DO never decompresses on the hot path. */
export interface LiveIngestEvent {
  messageId: string
  /** StoredEvent.event ("$page", "signed_up", ...) */
  event: string
  /** StoredEvent.timestamp (skew-corrected event time) as ms epoch */
  ts: number
  /** StoredEvent.ingest.geo.country, "XX" if unknown */
  country: string
  /** 1 / (StoredEvent.enriched.sampleRate ?? 1); 1 when not sampled */
  weight: number
  /** LiveEvent.who: "user:<userId>" or "anon:<first 8 chars of anonymousId>" */
  who: string
  /** enriched.ua.os */
  os?: string
  /** enriched.page.path */
  path?: string
}

export interface LiveIngestSummary {
  /** "prj_...", must equal the DO's project */
  projectId: string
  /** ms epoch, the collector's receive time for the whole request */
  receivedAt: number
  /** Receive day, UTC "YYYY-MM-DD" = the dt= partition of the incoming/ object */
  day: string
  /** Accepted events only, same order as the NDJSON lines in gz; may be [] */
  events: LiveIngestEvent[]
}

export type LiveIngestResult =
  { ok: true; isNew: boolean } | { ok: false; code: 'storage_full'; retryable: true }

/** The RPC surface the collector and query Worker see. LiveDO implements it. */
export interface LiveDOApi {
  ingest(key: string, gz: Uint8Array, summary: LiveIngestSummary): Promise<LiveIngestResult>
  readRollupDay(q: {
    fromDay: string
    toDay: string
    events?: string[]
    byCountry?: boolean
  }): Promise<{ day: string; event: string; country?: string; count: number }[]>
  readRollup5m(q: {
    fromSec: number
    toSec: number
    events?: string[]
  }): Promise<{ bucket: number; event: string; count: number }[]>
  /** T15: close every live WebSocket of this user (error `revoked`, close 4003). Idempotent. */
  revoke(userId: string): Promise<{ closed: number }>
}

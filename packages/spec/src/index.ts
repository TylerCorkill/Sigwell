// Event shapes for the analytics pipeline (docs/07-event-schema.md).
//
// The TypeBox definitions in ./schema are the only place a field is defined.
// `pnpm --filter @analytics/spec build` emits ../schema/*.json (read by non-TS
// consumers: the future Rust collector, ClickHouse loader, third-party SDK
// authors) and ../generated/validators/*.ts (ahead-of-time compiled checks,
// because Workers forbid eval so TypeCompiler.Compile cannot run there).
// TypeScript types below are Static<> of those schemas, so they cannot drift.
//
// Three layers, each with its own version field:
//   Wire*    what SDKs send           (Segment Spec, versioned by SDK library)
//   Stored*  one stored row           (schemaVersion, enriched.version)
//            NDJSON.gz in incoming/, Parquet in archive/ (docs/07 §3)
//   derived  AE points, live frames   (AE layout version, live protocol v)
import type { Static, TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { hasIdentity, propertyNamesOk } from './checks'
import './formats'
import { checkBatchRequest, checkStoredEvent, checkWireEvent } from '../generated/validators'
import * as schemas from './schema'
import type { JsonValue } from './json-value'

export * as schemas from './schema'
export type { JsonValue } from './json-value'
export { LIVE_CLOSE } from './live-protocol'
export type { LiveCloseCode, LiveErrorFrame } from './live-protocol'

// ---------------------------------------------------------------------------
// Shared (hand-written: JSON Schema types these as plain `string`)

/** RFC 3339 string. Wire: any offset. Stored: UTC with milliseconds. */
export type IsoTimestamp = string

export type Properties = Record<string, JsonValue>

/** Segment context plus our extensions. Unknown keys are preserved. */
export type Context = Static<typeof schemas.Context>

// ---------------------------------------------------------------------------
// Wire (SDK -> collector)

export type WireTrack = Static<typeof schemas.WireTrack>
export type WirePage = Static<typeof schemas.WirePage>
export type WireScreen = Static<typeof schemas.WireScreen>
export type WireIdentify = Static<typeof schemas.WireIdentify>
export type WireGroup = Static<typeof schemas.WireGroup>
export type WireAlias = Static<typeof schemas.WireAlias>

/** At least one of anonymousId / userId is required (checked by validateWireEvent). */
export type WireEvent = Static<typeof schemas.WireEvent>
export type CallType = WireEvent['type']

/** Body of POST /v1/batch and /v1/import. */
export type BatchRequest = Static<typeof schemas.BatchRequest>

export type RejectCode =
  | 'invalid_event'
  | 'missing_identity'
  | 'event_too_large'
  | 'timestamp_out_of_range'
  | 'unsupported_type'
  | 'reserved_event_name'
  | 'consent_denied'
  | 'subject_suppressed'
  | (string & {}) // open set

export type BatchAccepted = Static<typeof schemas.BatchAccepted>

export type ErrorCode =
  | 'malformed_body'
  | 'batch_too_large'
  | 'unauthorized'
  | 'origin_not_allowed'
  | 'rate_limited'
  | 'unavailable'
  | 'storage_full'
  | (string & {})

export type BatchFailed = Static<typeof schemas.BatchFailed>

export type BatchResponse = Static<typeof schemas.BatchResponse>

// ---------------------------------------------------------------------------
// Stored (one archive row). Source of truth; everything else is derived.

export type StoredFlag =
  | 'clock_skew_corrected'
  | 'future_timestamp_clamped'
  | 'late_arrival'
  | 'message_id_derived'
  | 'ip_dropped'
  | 'bot_suspected'
  | 'batch_context_merged'
  | 'geo_unavailable'
  | (string & {})

/** Facts captured at receipt. Can't be recomputed, never edited. */
export type Ingest = Static<typeof schemas.Ingest>

/** Recomputable from the row + ingest. A replay may regenerate it with a newer version. */
export type Enriched = Static<typeof schemas.Enriched>

export type StoredEventV1 = Static<typeof schemas.StoredEventV1>

/** Union of every row version ever written. Readers call upcast() first. */
export type StoredEventAny = StoredEventV1
export type StoredEvent = StoredEventV1

/** Stored event name for each call type. */
export const SYSTEM_EVENT_NAME = {
  page: '$page',
  screen: '$screen',
  identify: '$identify',
  group: '$group',
  alias: '$alias',
} as const satisfies Record<Exclude<CallType, 'track'>, string>

/**
 * Bring any archived row up to the current shape. Today there is only v1;
 * each future version adds one step here instead of rewriting archive files.
 */
export function upcast(row: StoredEventAny): StoredEvent {
  switch (row.schemaVersion) {
    case 1:
      return row
    default: {
      const v: never = row.schemaVersion
      throw new Error(`unknown stored event schemaVersion ${String(v)}`)
    }
  }
}

// ---------------------------------------------------------------------------
// Derived and side-channel records

export type QuarantinedEvent = Static<typeof schemas.QuarantinedEvent>

export type ArchiveManifest = Static<typeof schemas.ArchiveManifest>

/** Analytics Engine layout v1. Slot meaning is frozen per layout version. */
export const AE_LAYOUT_V1 = {
  version: 1,
  index1: 'projectId',
  blobs: [
    'event',
    'distinctIdHash',
    'sessionId',
    'path',
    'referrerDomain',
    'country',
    'regionCode',
    'os',
    'browser',
    'deviceType',
    'utmSource',
    'utmCampaign',
    'promoted1',
    'promoted2',
    'promoted3',
    'promoted4',
    'promoted5',
    'promoted6',
    'promoted7',
    'promoted8',
  ],
  doubles: ['eventTimeMs', 'value', 'durationMs', 'countWeight', 'layoutVersion', 'receivedAtMs'],
} as const

export type AeDataPoint = Static<typeof schemas.AeDataPoint>

// Live WebSocket protocol v1 (/api/live)

export type LiveChannel = `all:${'1s' | '10s'}` | `event:${string}:${'1s' | '10s'}` | 'stream'

export type LiveClientMessage = Static<typeof schemas.LiveClientMessage>

/** Trimmed event for the live stream. No traits, no properties, no raw ids. */
export type LiveEvent = Static<typeof schemas.LiveEvent>

export type LiveServerMessage = Static<typeof schemas.LiveServerMessage>

export type DeletionRequest = Static<typeof schemas.DeletionRequest>

// ---------------------------------------------------------------------------
// Runtime validation (collector, tests). Compiled checks + hand-written extras.

export type ValidationResult = { ok: true } | { ok: false; path: string; message: string }

const OK: ValidationResult = { ok: true }

const WIRE_BRANCHES = {
  track: schemas.WireTrack,
  page: schemas.WirePage,
  screen: schemas.WireScreen,
  identify: schemas.WireIdentify,
  group: schemas.WireGroup,
  alias: schemas.WireAlias,
} as const

/** First error with a JSON Pointer path, relative to `v`. Interpretive, cold path only. */
function firstError(schema: TSchema, v: unknown): { path: string; message: string } {
  const e = Value.Errors(schema, v).First()
  return e ? { path: e.path, message: e.message } : { path: '', message: 'invalid value' }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function validateWireEvent(v: unknown): ValidationResult {
  if (!checkWireEvent(v)) {
    // The union reports a bare "Expected union value"; descend into the branch
    // picked by `type` so the path points at the offending field.
    const type = isObject(v) ? v.type : undefined
    const branch =
      typeof type === 'string' && Object.hasOwn(WIRE_BRANCHES, type)
        ? WIRE_BRANCHES[type as keyof typeof WIRE_BRANCHES]
        : undefined
    if (!branch) {
      return {
        ok: false,
        path: isObject(v) ? '/type' : '',
        message: `Expected type to be one of ${Object.keys(WIRE_BRANCHES).join(', ')}`,
      }
    }
    return { ok: false, ...firstError(branch, v) }
  }
  const ev = v as Record<string, unknown>
  if (!hasIdentity(ev)) return { ok: false, path: '', message: 'anonymousId or userId is required' }
  for (const field of ['properties', 'traits'] as const) {
    const bad = isObject(ev[field]) ? propertyNamesOk(ev[field], `/${field}`) : null
    if (bad) return { ok: false, path: bad.path, message: 'property name must be 1-255 characters' }
  }
  return OK
}

/** Envelope only: batch items are typed loosely on purpose (doc 07 §2). Items go through validateWireEvent. */
export function validateBatchRequest(v: unknown): ValidationResult {
  if (checkBatchRequest(v)) return OK
  return { ok: false, ...firstError(schemas.BatchRequest, v) }
}

export function validateStoredEvent(v: unknown): ValidationResult {
  if (!checkStoredEvent(v)) return { ok: false, ...firstError(schemas.StoredEventV1, v) }
  const row = v as Record<string, unknown>
  for (const field of ['properties', 'traits'] as const) {
    const bad = isObject(row[field]) ? propertyNamesOk(row[field], `/${field}`) : null
    if (bad) return { ok: false, path: bad.path, message: 'property name must be 1-255 characters' }
  }
  return OK
}

export type { LiveIngestEvent, LiveIngestSummary, LiveIngestResult, LiveDOApi } from './live-do'
export { isDateTime } from './formats'

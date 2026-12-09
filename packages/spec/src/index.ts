// Event shapes for the analytics pipeline (docs/07-event-schema.md).
//
// The JSON Schemas in ../schema are the source of truth: the collector may be
// rewritten in Rust (doc 02) and the archive is read by DuckDB and ClickHouse,
// none of which read TypeScript. These types mirror the schemas by hand for
// now. Plan (docs/07 §7.1): author in TypeBox, emit schema/*.json and
// validators at build time (Workers forbid eval, so no TypeCompiler.Compile).
//
// Three layers, each with its own version field:
//   Wire*    what SDKs send           (Segment Spec, versioned by SDK library)
//   Stored*  one stored row           (schemaVersion, enriched.version)
//            NDJSON.gz in incoming/, Parquet in archive/ (docs/07 §3)
//   derived  AE points, live frames   (AE layout version, live protocol v)

// ---------------------------------------------------------------------------
// Shared

/** RFC 3339 string. Wire: any offset. Stored: UTC with milliseconds. */
export type IsoTimestamp = string

/** JSON value allowed in properties and traits. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue }
export type Properties = Record<string, JsonValue>

/** Segment context plus our extensions. Unknown keys are preserved. */
export interface Context {
  active?: boolean
  app?: { name?: string; version?: string; build?: string; namespace?: string }
  campaign?: { name?: string; source?: string; medium?: string; term?: string; content?: string }
  device?: { id?: string; manufacturer?: string; model?: string; name?: string; type?: string }
  /** Server SDKs relaying the end user's IP. Used for geo, then dropped or truncated. */
  ip?: string
  library?: { name: string; version: string }
  locale?: string
  network?: Record<string, JsonValue>
  os?: { name?: string; version?: string }
  page?: { path?: string; referrer?: string; search?: string; title?: string; url?: string }
  screen?: { width?: number; height?: number; density?: number }
  timezone?: string
  userAgent?: string
  userAgentData?: Record<string, JsonValue>
  /** Segment-compatible single group. Prefer `groups`. */
  groupId?: string
  consent?: { categoryPreferences?: Record<string, boolean> }
  traits?: Record<string, JsonValue>

  // ---- our extensions ----
  session?: { id: string; start?: boolean }
  /** Group memberships keyed by group type, e.g. { company: 'acct_42' }. Max 5 types. */
  groups?: Record<string, string>
  /** SDK-side sampling. rate 0.1 = 1 in 10 kept; readers weight by 1/rate. */
  sampling?: { rate: number }
  /** Per-anonymousId counter from the SDK queue. Gaps = client-side loss. */
  seq?: number

  [extra: string]: unknown
}

// ---------------------------------------------------------------------------
// Wire (SDK -> collector)

interface WireBase {
  messageId: string
  timestamp: IsoTimestamp
  sentAt?: IsoTimestamp
  anonymousId?: string
  userId?: string
  context?: Context
  integrations?: Record<string, JsonValue>
}

export interface WireTrack extends WireBase {
  type: 'track'
  event: string
  properties?: Properties
}
export interface WirePage extends WireBase {
  type: 'page'
  name?: string
  category?: string
  properties?: Properties
}
export interface WireScreen extends WireBase {
  type: 'screen'
  name?: string
  category?: string
  properties?: Properties
}
export interface WireIdentify extends WireBase {
  type: 'identify'
  traits?: Properties
}
export interface WireGroup extends WireBase {
  type: 'group'
  groupId: string
  groupType?: string
  traits?: Properties
}
export interface WireAlias extends WireBase {
  type: 'alias'
  previousId: string
  userId: string
}

/** At least one of anonymousId / userId is required (checked by the schema). */
export type WireEvent = WireTrack | WirePage | WireScreen | WireIdentify | WireGroup | WireAlias
export type CallType = WireEvent['type']

/** Body of POST /v1/batch and /v1/import. */
export interface BatchRequest {
  batch: WireEvent[]
  sentAt: IsoTimestamp
  /** Only when the client can't set Authorization (sendBeacon). */
  writeKey?: string
  /** Defaults shallow-merged under each event's context (event wins). */
  context?: Context
  attempt?: number
}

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

export interface BatchAccepted {
  ok: true
  batchKey: string
  duplicate?: boolean
  accepted: number
  rejected: {
    index: number
    messageId?: string
    code: RejectCode
    message?: string
    path?: string
  }[]
  warnings?: { index: number; code: string; message?: string }[]
}

export type ErrorCode =
  | 'malformed_body'
  | 'batch_too_large'
  | 'unauthorized'
  | 'origin_not_allowed'
  | 'rate_limited'
  | 'unavailable'
  | 'storage_full'
  | (string & {})

export interface BatchFailed {
  ok: false
  error: {
    code: ErrorCode
    message: string
    retryable: boolean
    retryAfterSec?: number
    split?: boolean
  }
}

export type BatchResponse = BatchAccepted | BatchFailed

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
export interface Ingest {
  endpoint: 'batch' | 'import'
  batchKey: string
  writeKeyId: string
  collectorVersion: string
  /** timestamp - originalTimestamp, ms. */
  skewMs: number
  /** null unless the project opts in; then truncated (/24, /48). */
  ip: string | null
  geo: {
    country: string // ISO alpha-2, XX = unknown
    region?: string
    regionCode?: string
    city?: string
    continent?: string
    timezone?: string
    asn?: number
    isEU?: boolean
  }
  flags: StoredFlag[]
}

/** Recomputable from the row + ingest. A replay may regenerate it with a newer version. */
export interface Enriched {
  version: number
  ua?: {
    browser?: string
    browserVersion?: string
    os?: string
    osVersion?: string
    deviceType?: 'desktop' | 'mobile' | 'tablet' | 'tv' | 'console' | 'bot' | 'server' | 'unknown'
    isBot?: boolean
  }
  page?: { host?: string; path?: string; referrerDomain?: string }
  campaign?: { source?: string; medium?: string; name?: string; term?: string; content?: string }
  sessionId?: string | null
  groups?: Record<string, string>
  sampleRate?: number
  plan?: {
    planVersion?: number | null
    status: 'valid' | 'violations' | 'unplanned' | 'no_plan'
    violations?: { code: string; path?: string; message?: string }[]
  }
}

export interface StoredEventV1 {
  schemaVersion: 1
  projectId: string
  environment: 'production' | 'staging' | 'development'
  messageId: string
  /** Open on read: skip types you don't know. */
  type: CallType | (string & {})
  /** Always set. Non-track types use $page, $screen, $identify, $group, $alias. */
  event: string
  name?: string
  category?: string
  anonymousId: string | null
  userId: string | null
  groupId?: string
  groupType?: string
  previousId?: string
  properties?: Properties
  traits?: Properties
  context: Context
  integrations?: Record<string, JsonValue>
  timestamp: IsoTimestamp
  originalTimestamp: IsoTimestamp
  sentAt: IsoTimestamp
  receivedAt: IsoTimestamp
  ingest: Ingest
  enriched: Enriched
}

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

export interface QuarantinedEvent {
  schemaVersion: 1
  projectId: string
  receivedAt: IsoTimestamp
  batchKey: string
  index: number
  code: RejectCode
  message?: string
  path?: string
  raw: unknown
}

export interface ArchiveManifest {
  schemaVersion: 1
  projectId: string
  dt: string // YYYY-MM-DD, receive day
  files: { path: string; bytes: number; events: number; sha256?: string }[]
  minTimestamp: IsoTimestamp
  maxTimestamp: IsoTimestamp
  /** Event-time day -> rows in this receive-day partition. */
  eventTimeDays: Record<string, number>
  rowSchemaVersions: number[]
  enrichmentVersions?: number[]
  writtenAt?: IsoTimestamp
}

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

export interface AeDataPoint {
  indexes: [string]
  blobs: (string | null)[]
  doubles: number[]
}

// Live WebSocket protocol v1 (/api/live)

export type LiveChannel = `all:${'1s' | '10s'}` | `event:${string}:${'1s' | '10s'}` | 'stream'

export type LiveClientMessage =
  | { v: 1; type: 'subscribe'; channels: LiveChannel[] }
  | { v: 1; type: 'unsubscribe'; channels: LiveChannel[] }
  | { v: 1; type: 'ping' }

/** Trimmed event for the live stream. No traits, no properties, no raw ids. */
export interface LiveEvent {
  messageId: string
  event: string
  timestamp: IsoTimestamp
  receivedAt: IsoTimestamp
  /** "user:<id>" or "anon:<first 8 chars>". */
  who: string
  country: string
  os?: string
  path?: string
}

export type LiveServerMessage =
  | {
      v: 1
      type: 'hello'
      projectId: string
      serverTime: IsoTimestamp
      backfill?: { channel: LiveChannel; buckets: [number, number][] }
    }
  | { v: 1; type: 'tick'; channel: LiveChannel; t: number; counts: Record<string, number> }
  | { v: 1; type: 'events'; channel: 'stream'; events: LiveEvent[]; dropped: number }
  | { v: 1; type: 'rollup_delta'; day: string; counts: Record<string, number> }
  | { v: 1; type: 'error'; code: string; message: string; close?: boolean }

export interface DeletionRequest {
  id: string
  projectId: string
  subject: { userIds?: string[]; anonymousIds?: string[] }
  suppressNewEvents: boolean
  requestedBy?: string
  requestedAt: IsoTimestamp
  status: 'pending' | 'archive_rewritten' | 'incoming_purged' | 'done' | 'failed'
  completedAt: IsoTimestamp | null
  filesRewritten?: string[]
}

// Query and UI types. Event shapes come from @analytics/spec (docs/07); this
// file only adds views over them. The mock client and a future real client
// both implement `AnalyticsApi`, so screens never know which one they use.

import type { CallType, Properties, StoredEvent } from '@analytics/spec'

export type { CallType, StoredEvent } from '@analytics/spec'

/**
 * Flattened, read-only view of a StoredEvent for tables and the live stream:
 * times as ms epoch, enrichment lifted to the top. Built only by toEventRow(),
 * so the stored row stays the single definition of an event.
 */
export interface EventRow {
  messageId: string
  type: CallType | (string & {})
  /** Stored name: track events keep theirs, other calls are $page, $identify, ... */
  event: string
  timestamp: number // ms epoch, skew-corrected (StoredEvent.timestamp)
  receivedAt: number // ms epoch
  /** Display-only person key: userId if known, else anonymousId. Real identity resolution happens at query time (docs/07 §6 #9). */
  distinctId: string
  anonymousId: string | null
  userId: string | null
  sessionId: string | null
  country: string
  os: string
  browser: string
  path: string
  referrerDomain: string
  properties: Properties
  /** The full stored row, for the detail panel. */
  raw: StoredEvent
}

export function toEventRow(e: StoredEvent): EventRow {
  const en = e.enriched
  return {
    messageId: e.messageId,
    type: e.type,
    event: e.event,
    timestamp: Date.parse(e.timestamp),
    receivedAt: Date.parse(e.receivedAt),
    distinctId: e.userId ?? e.anonymousId ?? '(unknown)',
    anonymousId: e.anonymousId,
    userId: e.userId,
    sessionId: en.sessionId ?? e.context.session?.id ?? null,
    country: e.ingest.geo.country,
    os: en.ua?.os ?? 'Unknown',
    browser: en.ua?.browser ?? 'Unknown',
    path: en.page?.path ?? e.context.page?.path ?? '',
    referrerDomain: en.page?.referrerDomain ?? '(direct)',
    properties: e.properties ?? e.traits ?? {},
    raw: e,
  }
}

export type Breakdown = 'none' | 'country' | 'os' | 'browser' | 'referrer_domain'
export type Interval = 'minute' | 'hour' | 'day' | 'week'
export type Aggregation = 'total' | 'unique_users'

export interface DateRange {
  /** Days back from now. 0 means "today so far". */
  lastDays: number
}

/** Typed query specs the Query API turns into ClickHouse SQL (doc 02 §3.9). */
export interface InsightsQuery {
  kind: 'insights'
  events: string[]
  aggregation: Aggregation
  breakdown: Breakdown
  interval: Interval
  range: DateRange
}

export interface FunnelQuery {
  kind: 'funnel'
  steps: string[]
  conversionWindowDays: number
  breakdown: Breakdown
  range: DateRange
}

export interface RetentionQuery {
  kind: 'retention'
  startEvent: string
  returnEvent: string
  period: 'day' | 'week'
  cohorts: number
}

export interface Series {
  label: string
  data: number[]
}

export interface QueryMeta {
  /** Which tier served it, matching doc 02 §2 "Query path". */
  source: 'rollup' | 'clickhouse' | 'archive'
  durationMs: number
  rowsRead: number
  cached: boolean
  sql: string
}

export interface InsightsResult {
  timestamps: number[] // seconds, for uPlot
  series: Series[]
  meta: QueryMeta
}

export interface FunnelStep {
  event: string
  count: number
  medianSecondsFromPrev: number | null
}

export interface FunnelResult {
  steps: FunnelStep[]
  byBreakdown?: { label: string; counts: number[] }[]
  meta: QueryMeta
}

export interface RetentionResult {
  cohorts: { start: number; size: number; values: number[] }[]
  meta: QueryMeta
}

/** Live gateway channel, e.g. `project:123:event:signed_up:1s` (doc 02 §3.5). */
export interface LiveTick {
  t: number // seconds
  counts: Record<string, number> // event name -> count in this 1s window
}

export interface PipelineStatus {
  collectorRps: number
  collectorP99Ms: number
  kafkaLag: { topic: string; lag: number; partitions: number }[]
  dlqLastHour: { reason: string; count: number }[]
  clickhouseIngestLagSec: number
  liveLatencyP95Ms: number
  archiveLastFlush: number
  archiveFilesToday: number
  storage: { tier: string; detail: string; bytes: number }[]
}

export interface EventDefinition {
  name: string
  description: string
  inPlan: boolean
  volume7d: number
  lastSeen: number
  properties: { name: string; type: 'string' | 'number' | 'boolean'; required: boolean }[]
}

export interface Project {
  /** Opaque prefixed id, e.g. prj_01JEXW… (docs/07 §6 #4). Never a number. */
  id: string
  name: string
  region: 'us' | 'eu'
  writeKey: string
}

export interface AnalyticsApi {
  project(): Promise<Project>
  eventNames(): Promise<string[]>
  insights(q: InsightsQuery): Promise<InsightsResult>
  funnel(q: FunnelQuery): Promise<FunnelResult>
  retention(q: RetentionQuery): Promise<RetentionResult>
  pipeline(): Promise<PipelineStatus>
  eventDefinitions(): Promise<EventDefinition[]>
  /** Live gateway: per-second counts. Returns an unsubscribe function. */
  subscribeTicks(cb: (tick: LiveTick) => void): () => void
  /** Live gateway: raw event stream (the "live events" view). */
  subscribeEvents(cb: (events: EventRow[]) => void): () => void
  /** Last 15 minutes of 1 s ticks, as Redis would hold (doc 02 §3.5). */
  recentTicks(): LiveTick[]
}

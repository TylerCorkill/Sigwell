import { SYSTEM_EVENT_NAME } from '@analytics/spec'
import type { QuarantinedEvent, RejectCode, StoredEvent } from '@analytics/spec'
import type { WriteKeyInfo } from '../auth/write-key-cache'
import { resolveGeo } from './geo'
import type { TimeResult } from './time'
import { parseUa } from './ua'

export type Obj = Record<string, unknown>

export const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const strOf = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

// ---------------------------------------------------------------- quarantine

export function buildQuarantine(args: {
  key: WriteKeyInfo
  receivedAt: string
  index: number
  code: RejectCode
  message: string
  path: string
  item: unknown
}): QuarantinedEvent {
  let raw = args.item
  // We never store IPs, not even in quarantine.
  if (isObj(raw) && isObj(raw.context) && 'ip' in raw.context) {
    const context = { ...raw.context }
    delete context.ip
    raw = { ...raw, context }
  }
  return {
    schemaVersion: 1,
    projectId: args.key.projectId,
    receivedAt: args.receivedAt,
    batchKey: '',
    index: args.index,
    code: args.code,
    message: args.message,
    path: args.path,
    raw,
  } as QuarantinedEvent
}

// ------------------------------------------------------------------ enriched

function hostnameOf(url: string | undefined): URL | undefined {
  if (url === undefined) return undefined
  try {
    return new URL(url)
  } catch {
    return undefined
  }
}

function buildPage(merged: Obj, properties: Obj | undefined, type: string): Obj | undefined {
  const ctxPage = isObj(merged.page) ? merged.page : undefined
  if (ctxPage === undefined && type !== 'page') return undefined
  const url = strOf(ctxPage?.url) ?? strOf(properties?.url)
  const parsed = hostnameOf(url)
  const page: Obj = {}
  if (parsed) page.host = parsed.hostname
  const path = strOf(ctxPage?.path) ?? strOf(properties?.path) ?? parsed?.pathname
  if (path !== undefined) page.path = path
  const ref = hostnameOf(strOf(ctxPage?.referrer) ?? strOf(properties?.referrer))
  page.referrerDomain = ref ? ref.hostname.replace(/^www\./, '') || '(direct)' : '(direct)'
  return page
}

const CAMPAIGN_KEYS = ['source', 'medium', 'name', 'term', 'content'] as const
const UTM: [string, string][] = [
  ['utm_source', 'source'],
  ['utm_medium', 'medium'],
  ['utm_campaign', 'name'],
  ['utm_term', 'term'],
  ['utm_content', 'content'],
]

function buildCampaign(
  merged: Obj,
  properties: Obj | undefined,
  hasPage: boolean,
): Obj | undefined {
  if (isObj(merged.campaign)) {
    const out: Obj = {}
    for (const k of CAMPAIGN_KEYS) {
      const v = strOf(merged.campaign[k])
      if (v !== undefined) out[k] = v
    }
    return out
  }
  if (!hasPage) return undefined
  const ctxPage = isObj(merged.page) ? merged.page : undefined
  const parsed = hostnameOf(strOf(ctxPage?.url) ?? strOf(properties?.url))
  const out: Obj = {}
  if (parsed) {
    for (const [param, field] of UTM) {
      const v = parsed.searchParams.get(param)
      if (v !== null) out[field] = v
    }
  }
  return out
}

function buildGroups(merged: Obj, type: string, groupId?: string, groupType?: string): Obj {
  const entries: [string, string][] = []
  if (isObj(merged.groups)) {
    for (const [k, v] of Object.entries(merged.groups))
      if (typeof v === 'string') entries.push([k, v])
  }
  const has = (k: string) => entries.some(([e]) => e === k)
  if (typeof merged.groupId === 'string' && !has('company'))
    entries.push(['company', merged.groupId])
  if (type === 'group' && groupId !== undefined) {
    const k = groupType ?? 'company'
    const i = entries.findIndex(([e]) => e === k)
    if (i >= 0) entries.splice(i, 1)
    entries.push([k, groupId])
  }
  // fromEntries defines own properties, so a "__proto__" key is data, not a prototype swap.
  return Object.fromEntries(entries)
}

// ----------------------------------------------------------------------- row

export interface RowArgs {
  item: Obj
  merged: Obj
  messageId: string
  messageIdDerived: boolean
  batchContextMerged: boolean
  time: TimeResult
  key: WriteKeyInfo
  cf: IncomingRequestCfProperties | undefined
  collectorVersion: string
}

export function buildRow(a: RowArgs): StoredEvent {
  const { item, merged, time, key } = a
  const type = item.type as keyof typeof SYSTEM_EVENT_NAME | 'track'
  const hasContextIp = 'ip' in merged
  const context = { ...merged }
  delete context.ip

  const properties = isObj(item.properties) ? item.properties : undefined
  const groupId = type === 'group' ? strOf(item.groupId) : undefined
  const groupType = type === 'group' ? (strOf(item.groupType) ?? 'company') : undefined

  const geo = resolveGeo(a.cf, key.kind, hasContextIp)
  const ua = parseUa(merged, key.kind)

  const flags: string[] = []
  if (time.clockSkewCorrected) flags.push('clock_skew_corrected')
  if (time.futureClamped) flags.push('future_timestamp_clamped')
  if (a.batchContextMerged) flags.push('batch_context_merged')
  if (a.messageIdDerived) flags.push('message_id_derived')
  if (geo.ipDropped) flags.push('ip_dropped')
  if (geo.geoUnavailable) flags.push('geo_unavailable')
  if (ua.botSuspected) flags.push('bot_suspected')
  if (time.lateArrival) flags.push('late_arrival')

  const page = buildPage(merged, properties, type)
  const campaign = buildCampaign(merged, properties, page !== undefined)
  const rate = isObj(merged.sampling) ? merged.sampling.rate : undefined
  const enriched: Obj = { version: 1, ua: ua.ua }
  if (page) enriched.page = page
  if (campaign) enriched.campaign = campaign
  enriched.sessionId = isObj(merged.session) ? (strOf(merged.session.id) ?? null) : null
  enriched.groups = buildGroups(merged, type, groupId, groupType)
  enriched.sampleRate = typeof rate === 'number' ? rate : 1
  enriched.plan = { planVersion: null, status: 'no_plan', violations: [] }

  const row: Obj = {
    schemaVersion: 1,
    projectId: key.projectId,
    environment: key.environment,
    messageId: a.messageId,
    type,
    event: type === 'track' ? item.event : SYSTEM_EVENT_NAME[type],
  }
  if (type === 'page' || type === 'screen') {
    if (item.name !== undefined) row.name = item.name
    if (item.category !== undefined) row.category = item.category
  }
  row.anonymousId = strOf(item.anonymousId) ?? null
  row.userId = strOf(item.userId) ?? null
  if (type === 'group') {
    row.groupId = groupId
    row.groupType = groupType
  }
  if (type === 'alias') row.previousId = item.previousId
  if ((type === 'track' || type === 'page' || type === 'screen') && item.properties !== undefined) {
    row.properties = item.properties
  }
  if ((type === 'identify' || type === 'group') && item.traits !== undefined) {
    row.traits = item.traits
  }
  row.context = context
  if (item.integrations !== undefined) row.integrations = item.integrations
  row.timestamp = time.timestamp
  row.originalTimestamp = time.originalTimestamp
  row.sentAt = time.sentAt
  row.receivedAt = time.receivedAt
  row.ingest = {
    endpoint: 'batch',
    batchKey: '',
    writeKeyId: key.id,
    collectorVersion: a.collectorVersion,
    skewMs: time.skewMs,
    ip: null,
    geo: geo.geo,
    flags,
  }
  row.enriched = enriched
  return row as unknown as StoredEvent
}

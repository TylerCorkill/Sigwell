import type { LiveStatus } from '../../live/LiveClient'
import { validateGlobalSearch, type GlobalSearch } from '../../search'

const pad = (n: number) => String(n).padStart(2, '0')

/** `HH:MM:SS` (24 h, UTC) for epoch seconds. */
export function utcTimeSec(sec: number): string {
  const d = new Date(sec * 1000)
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
}

/** `HH:MM:SS` (UTC) for an ISO timestamp; "—" if it does not parse. */
export function utcTimeIso(iso: string): string {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? utcTimeSec(Math.floor(t / 1000)) : '—'
}

/** `YYYY-MM-DD HH:MM:SS UTC` for an ISO timestamp (inspector). */
export function utcDateTimeIso(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return iso
  const d = new Date(t)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${utcTimeSec(Math.floor(t / 1000))} UTC`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Dec 5" for `YYYY-MM-DD`, with the year ("Dec 5, 2025") unless it is `currentYear` (UTC). */
export function shortDay(day: string, currentYear: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) return day
  const mon = MONTHS[Number(m[2]) - 1]
  if (!mon) return day
  const base = `${mon} ${Number(m[3])}`
  return Number(m[1]) === currentYear ? base : `${base}, ${m[1]}`
}

/** Lag between the event time and the server's receive time (§6). */
export function formatLag(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 s'
  if (ms < 60_000) return `${(Math.floor(ms / 100) / 10).toFixed(1)} s`
  const min = Math.floor(ms / 60_000)
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} h ${min % 60} min`
  return `${Math.floor(h / 24)} d ${h % 24} h`
}

export const LATE_MS = 24 * 3_600_000

/** Matches the collector's `late_arrival` flag (doc 07 §3): received more than 24 h after the event time. */
export function isLate(receivedAt: string, timestamp: string): boolean {
  const lag = Date.parse(receivedAt) - Date.parse(timestamp)
  return Number.isFinite(lag) && lag > LATE_MS
}

// ---- `hide` search param ----------------------------------------------------------------

export const MAX_HIDDEN = 50

/**
 * Hidden event names from the `hide` search param.
 *
 * - String form (hand-written or shared links, the T29 spec format): names are
 *   `encodeURIComponent`-encoded and joined with ","; split on ",", decode each part (parts that
 *   fail to decode are dropped).
 * - Array form: what TanStack Router writes back when it serialises the validated search
 *   (a JSON array), so names pass through untouched and a comma inside a name survives.
 *
 * Empty names and duplicates are dropped; the first 50 are kept. Also accepts numbers/booleans,
 * because the router JSON-parses values (`hide=123` arrives as a number).
 */
export function decodeHide(raw: unknown): string[] {
  const names: string[] = []
  const fromString = (v: string) => {
    for (const part of v.split(',')) {
      try {
        names.push(decodeURIComponent(part))
      } catch {
        // undecodable part: dropped
      }
    }
  }
  if (Array.isArray(raw)) {
    for (const v of raw) {
      if (typeof v === 'string') names.push(v)
      else if (typeof v === 'number' || typeof v === 'boolean') names.push(String(v))
    }
  } else if (typeof raw === 'string') {
    fromString(raw)
  } else if (typeof raw === 'number' || typeof raw === 'boolean') {
    names.push(String(raw))
  }
  const out: string[] = []
  const seen = new Set<string>()
  for (const name of names) {
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    out.push(name)
    if (out.length >= MAX_HIDDEN) break
  }
  return out
}

export interface LiveSearch extends GlobalSearch {
  hide: string[]
}

/** Route `validateSearch` of the live page: the global `range` plus the hidden event names. */
export function validateLiveSearch(s: Record<string, unknown>): LiveSearch {
  return { ...validateGlobalSearch(s), hide: decodeHide(s?.hide) }
}

// ---- connection pill (§1) ---------------------------------------------------------------

export type PillTone = 'bad' | 'warn' | 'good'
export interface PillInput {
  status: LiveStatus
  nextRetryAt: number | null
  paused: boolean
  buffered: number
  hasHello: boolean
  /** Raw client clock (`nextRetryAt` is also client time). */
  nowMs: number
}
export interface PillView {
  row: 1 | 2 | 3 | 4 | 5
  text: string
  tone: PillTone
}

/** First matching row of the §1 table. */
export function pillView(i: PillInput): PillView {
  const suffix = i.paused ? ' · paused' : ''
  if (i.status === 'forbidden') {
    return { row: 1, text: `No access to this project's live data${suffix}`, tone: 'bad' }
  }
  if (i.status === 'offline') {
    return { row: 2, text: `Offline · waiting for network${suffix}`, tone: 'warn' }
  }
  const connecting = i.status !== 'open' || !i.hasHello
  if (connecting) {
    const text =
      i.nextRetryAt !== null
        ? `Reconnecting… next try in ${Math.max(0, Math.ceil((i.nextRetryAt - i.nowMs) / 1000))} s`
        : 'Connecting…'
    return { row: 3, text: `${text}${suffix}`, tone: 'warn' }
  }
  if (i.paused) {
    return {
      row: 4,
      text: `Paused · buffering ${i.buffered} ${i.buffered === 1 ? 'event' : 'events'}`,
      tone: 'warn',
    }
  }
  return { row: 5, text: 'Connected · protocol v1', tone: 'good' }
}

// ---- delta (§3, same format as T28 §3) --------------------------------------------------

export interface DeltaView {
  /** "↑ 12.3%", "↓ 2.3%", "new" or "—". */
  lead: string
  tone: 'good' | 'bad' | 'muted'
  /** Whether " vs the 60 s before" follows the lead ("—" has none). */
  comparison: boolean
}

export function deltaView(current: number, previous: number): DeltaView {
  if (previous === 0 && current === 0) return { lead: '—', tone: 'muted', comparison: false }
  if (previous === 0) return { lead: 'new', tone: 'good', comparison: true }
  const pct = ((current - previous) / previous) * 100
  return {
    lead: `${pct >= 0 ? '↑' : '↓'} ${Math.abs(pct).toFixed(1)}%`,
    tone: pct >= 0 ? 'good' : 'bad',
    comparison: true,
  }
}

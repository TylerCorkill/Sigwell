import { useParams } from '@tanstack/react-router'

// Validated categorical order (dataviz reference palette, light mode).
// Colour follows the entity: series are coloured by a stable key, not by rank.
export const SERIES = [
  '#257de0',
  '#f47230',
  '#00b894',
  '#f2a600',
  '#ee7fac',
  '#008a17',
  '#6a4ce2',
  '#ec4647',
]
export const SEQ_BLUE = [
  '#cce3fd',
  '#b6d5f8',
  '#9dc8f7',
  '#84b9f3',
  '#6aabf1',
  '#519ced',
  '#338ced',
  '#257de0',
  '#2370cd',
  '#1b64be',
  '#1757ac',
  '#0f4a96',
  '#0e3d7e',
]
export const INK = { primary: '#191919', secondary: '#666666', grid: '#e7e7e7', axis: '#c2c2c2' }
export const STATUS = {
  good: '#0aac23',
  warning: '#fbb315',
  serious: '#f18a59',
  critical: '#dc3c3d',
}

export const OTHER_COLOR = '#9c9c9c'

// In-memory copy of the persisted key -> palette index map, per (project, scope).
const maps = new Map<string, Map<string, number>>()

const storageKey = (projectId: string, scope: string) => `pulse.colors.${projectId}.${scope}`

function loadMap(projectId: string, scope: string): Map<string, number> {
  const k = storageKey(projectId, scope)
  const cached = maps.get(k)
  if (cached) return cached
  const m = new Map<string, number>()
  try {
    const raw = localStorage.getItem(k)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, idx] of Object.entries(parsed)) {
          if (Number.isInteger(idx) && (idx as number) >= 0) m.set(key, idx as number)
        }
      }
    }
  } catch {
    // private mode or invalid JSON: start empty; the bad value is overwritten on the next write
  }
  maps.set(k, m)
  return m
}

function saveMap(projectId: string, scope: string, m: Map<string, number>): void {
  try {
    localStorage.setItem(storageKey(projectId, scope), JSON.stringify(Object.fromEntries(m)))
  } catch {
    // quota / private mode: keep working from memory
  }
}

/**
 * Stable colour per entity key within (project, scope). `scope` is 'event' for event names or the
 * breakdown dimension ('country', 'os', ...). The first 8 keys get palette colours; later ones fold
 * to grey ("Other"). The mapping persists in localStorage so colours survive reloads.
 */
export function colorFor(projectId: string, key: string, scope: string = 'event'): string {
  if (key === 'All') return SERIES[0]!
  if (key === 'Other') return OTHER_COLOR
  const m = loadMap(projectId, scope)
  let i = m.get(key)
  if (i === undefined) {
    i = m.size === 0 ? 0 : Math.max(...m.values()) + 1
    m.set(key, i)
    saveMap(projectId, scope, m)
  }
  return i < SERIES.length ? SERIES[i]! : OTHER_COLOR
}

export function __resetColorsForTests(): void {
  maps.clear()
}

/** `(key, scope?) => colour` for the project in the current route. */
export function useColor(): (key: string, scope?: string) => string {
  const { projectId } = useParams({ strict: false }) as { projectId?: string }
  return (key, scope) => colorFor(projectId ?? '_', key, scope)
}

export const fmt = {
  n: (v: number) => Math.round(v).toLocaleString('en-US'),
  compact: (v: number) =>
    Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(v),
  pct: (v: number, d = 1) => `${(v * 100).toFixed(d)}%`,
  bytes: (b: number) => {
    const u = ['B', 'KB', 'MB', 'GB', 'TB']
    let i = 0
    while (b >= 1000 && i < u.length - 1) {
      b /= 1000
      i++
    }
    return `${b.toFixed(b < 10 ? 1 : 0)} ${u[i]}`
  },
  dur: (s: number) =>
    s < 60
      ? `${Math.round(s)}s`
      : s < 3600
        ? `${Math.round(s / 60)}m`
        : s < 86400
          ? `${(s / 3600).toFixed(1)}h`
          : `${(s / 86400).toFixed(1)}d`,
  time: (ms: number) => new Date(ms).toLocaleTimeString('en-US', { hour12: false }),
  ago: (ms: number) => {
    const s = Math.max(0, (Date.now() - ms) / 1000)
    return s < 60 ? `${Math.round(s)}s ago` : `${Math.round(s / 60)}m ago`
  },
}

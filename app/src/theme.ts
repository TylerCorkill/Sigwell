// Validated categorical order (dataviz reference palette, light mode).
// Colour follows the entity: series are coloured by a stable key, not by rank.
export const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647']
export const SEQ_BLUE = ['#cce3fd', '#b6d5f8', '#9dc8f7', '#84b9f3', '#6aabf1', '#519ced', '#338ced', '#257de0', '#2370cd', '#1b64be', '#1757ac', '#0f4a96', '#0e3d7e']
export const INK = { primary: '#191919', secondary: '#666666', grid: '#e7e7e7', axis: '#c2c2c2' }
export const STATUS = { good: '#0aac23', warning: '#fbb315', serious: '#f18a59', critical: '#dc3c3d' }

import { CATALOG, DIMENSIONS } from './mock/catalog'

// One map per scope (events, countries, OSes...) so each entity keeps its colour
// across every chart, whatever order screens are visited in.
const scopes = new Map<string, Map<string, number>>()
function seed(scope: string, keys: readonly string[]) {
  scopes.set(scope, new Map(keys.filter(k => k !== 'Other').map((k, i) => [k, i])))
}
seed('event', CATALOG.map(e => e.name))
for (const [dim, pairs] of Object.entries(DIMENSIONS)) seed(dim, pairs.map(p => p[0]))

/** Stable colour per entity key; past 8 keys a scope folds to grey ("Other"). */
export function colorFor(key: string, scope = 'event') {
  if (key === 'Other' || key === 'All') return key === 'All' ? SERIES[0] : '#9c9c9c'
  let m = scopes.get(scope)
  if (!m) { m = new Map(); scopes.set(scope, m) }
  if (!m.has(key)) m.set(key, m.size)
  const i = m.get(key)!
  return i < SERIES.length ? SERIES[i] : '#9c9c9c'
}

export const fmt = {
  n: (v: number) => Math.round(v).toLocaleString('en-US'),
  compact: (v: number) => Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(v),
  pct: (v: number, d = 1) => `${(v * 100).toFixed(d)}%`,
  bytes: (b: number) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (b >= 1000 && i < u.length - 1) { b /= 1000; i++ } return `${b.toFixed(b < 10 ? 1 : 0)} ${u[i]}` },
  dur: (s: number) => s < 60 ? `${Math.round(s)}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${(s / 3600).toFixed(1)}h` : `${(s / 86400).toFixed(1)}d`,
  time: (ms: number) => new Date(ms).toLocaleTimeString('en-US', { hour12: false }),
  ago: (ms: number) => { const s = Math.max(0, (Date.now() - ms) / 1000); return s < 60 ? `${Math.round(s)}s ago` : `${Math.round(s / 60)}m ago` },
}

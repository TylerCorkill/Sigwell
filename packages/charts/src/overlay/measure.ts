// Text measurement for the overlay (T26): a cached canvas 2D `measureText`, so label widths drive the margins.

import { FONT } from '../tokens'

let ctx: CanvasRenderingContext2D | null | undefined
const cache = new Map<string, number>()
let listening = false

function context(): CanvasRenderingContext2D | null {
  if (ctx !== undefined) return ctx
  try {
    ctx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  } catch {
    ctx = null
  }
  if (!listening && typeof document !== 'undefined' && document.fonts) {
    listening = true
    // Inter arriving after the first measure changes every width.
    document.fonts.addEventListener?.('loadingdone', () => cache.clear())
  }
  return ctx
}

/** Width in CSS px of `text` in the dashboard font (default 11 px, weight 400). */
export function textWidth(text: string, size = 11, weight = 400): number {
  const key = `${weight}|${size}|${text}`
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  const c = context()
  let w: number
  if (c) {
    c.font = `${weight} ${size}px ${FONT}`
    w = c.measureText(text).width
  } else {
    w = text.length * size * 0.56
  }
  if (cache.size > 5000) cache.clear()
  cache.set(key, w)
  return w
}

/** Truncates with `…` so the rendered width is at most `maxPx`. */
export function truncateToWidth(text: string, maxPx: number, size = 11, weight = 400): string {
  if (textWidth(text, size, weight) <= maxPx) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (textWidth(`${text.slice(0, mid)}…`, size, weight) <= maxPx) lo = mid
    else hi = mid - 1
  }
  return lo === 0 ? '…' : `${text.slice(0, lo)}…`
}

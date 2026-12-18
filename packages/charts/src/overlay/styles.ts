// Shared CSS of the overlay and the card (T26): pseudo-classes cannot be inline styles. Injected once into <head>.

import { FONT, tokens } from '../tokens'

const SR =
  'position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0'

export const CSS = `
.pc-focus:focus-visible{outline:2px solid ${tokens.focus};outline-offset:2px}
.pc-plot:focus{outline:none}
.pc-plot:focus-visible{outline:2px solid ${tokens.focus};outline-offset:-2px}
.pc-btn{box-sizing:border-box;min-height:${tokens.button.minHeight}px;padding:0 12px;border-radius:${tokens.button.radius}px;border:1px solid ${tokens.button.border};background:${tokens.button.bg};color:${tokens.ink};font:13px ${FONT};cursor:pointer}
.pc-btn:hover{background:${tokens.plotBg}}
.pc-sr{${SR}}
.pc-sr-focus{${SR}}
.pc-sr-focus:focus{position:absolute;top:4px;left:4px;z-index:6;width:auto;height:auto;margin:0;overflow:visible;clip:auto;padding:0 12px;white-space:nowrap;background:${tokens.button.bg};border:1px solid ${tokens.button.border};border-radius:${tokens.button.radius}px;min-height:${tokens.button.minHeight}px;font:13px ${FONT};color:${tokens.ink}}
.pc-legend-item{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;min-height:${tokens.button.minHeight}px;padding:0 8px;border:0;border-radius:${tokens.button.radius}px;background:transparent;color:${tokens.ink};font:13px ${FONT};cursor:pointer}
.pc-legend-item:hover{background:${tokens.plotBg}}
.pc-legend-item[aria-pressed="false"]{color:${tokens.muted}}
.pc-legend-item[aria-pressed="false"] .pc-label{text-decoration:line-through}
.pc-table{border-collapse:collapse;width:100%;font:13px ${FONT};color:${tokens.ink}}
.pc-table caption{text-align:left;padding:6px 8px;color:${tokens.muted};font-size:12px}
.pc-table th,.pc-table td{padding:6px 10px;text-align:right;white-space:nowrap}
.pc-table th:first-child,.pc-table td:first-child{text-align:left}
.pc-table thead th{position:sticky;top:0;background:#fff;border-bottom:1px solid ${tokens.baseline.color};z-index:1}
.pc-table tbody th{font-weight:400}
.pc-table tbody tr:nth-child(even){background:#fafaf8}
`

let injected = false

/** Adds the stylesheet once (no-op on the server). */
export function ensureStyles(): void {
  if (injected || typeof document === 'undefined') return
  injected = true
  const el = document.createElement('style')
  el.setAttribute('data-sigwell-charts', '')
  el.textContent = CSS
  document.head.appendChild(el)
}

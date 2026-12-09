// Legend (T26): one button per series, in series order, above the plot. Hover highlights the series, click toggles it.

import type { ChartSpec } from '../types'
import { css } from './model'

export interface LegendItem {
  key: string
  color: number
}

/** `none`: nothing; `direct`: labels at the line ends; `legend`: this component. */
export function legendMode(
  spec: ChartSpec,
  width: number,
  seriesCount: number,
): 'none' | 'direct' | 'legend' {
  const mode = spec.legend ?? 'auto'
  if (mode === 'none') return 'none'
  if (spec.y.type === 'category' || spec.x.type === 'category')
    return mode === 'always' && seriesCount > 0 ? 'legend' : 'none'
  if (mode === 'always') return seriesCount > 0 ? 'legend' : 'none'
  if (seriesCount < 2) return 'none' // the title says what a single series is
  const lines = spec.kind === 'line' || spec.kind === 'area'
  if (lines && seriesCount <= 6 && width >= 320) return 'direct'
  return 'legend'
}

export function Legend({
  spec,
  items,
  hidden,
  onToggle,
  onHover,
}: {
  spec: ChartSpec
  items: LegendItem[]
  /** one byte per series, 1 = hidden */
  hidden: Uint8Array | null
  onToggle: (i: number) => void
  onHover: (i: number | null) => void
}) {
  const line = spec.kind === 'line' || spec.kind === 'area'
  const visible = items.reduce((n, _, i) => n + (hidden?.[i] ? 0 : 1), 0)
  return (
    <div
      role="group"
      aria-label="Legend"
      data-legend=""
      style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 12px', margin: '0 0 6px' }}
    >
      {items.map((it, i) => {
        const on = !hidden?.[i]
        const last = on && visible <= 1
        return (
          <button
            key={`${i}:${it.key}`}
            type="button"
            className="pc-legend-item pc-focus"
            aria-pressed={on}
            aria-disabled={last || undefined}
            title={last ? 'At least one series stays visible' : undefined}
            data-legend-item={it.key}
            onClick={() => {
              if (!last) onToggle(i)
            }}
            onPointerEnter={() => onHover(i)}
            onPointerLeave={() => onHover(null)}
            onFocus={() => onHover(i)}
            onBlur={() => onHover(null)}
          >
            <span
              aria-hidden="true"
              style={{
                display: 'inline-block',
                width: line ? 12 : 10,
                height: line ? 3 : 10,
                borderRadius: line ? 1.5 : 2,
                background: on ? css(it.color) : 'transparent',
                boxShadow: on ? undefined : `inset 0 0 0 1.5px ${css(it.color)}`,
              }}
            />
            <span className="pc-label">{it.key}</span>
          </button>
        )
      })}
    </div>
  )
}

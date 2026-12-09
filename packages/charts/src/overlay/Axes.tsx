// Axes, gridlines and direct labels (T26): one absolutely positioned <svg> over the canvas, aria-hidden (the hidden
// data table is the accessible version). Reads `renderer.layout()`; all text is drawn here, never by the GPU.

import type { ChartSpec, Layout, Tick } from '../types'
import { FONT, tokens } from '../tokens'
import { compact, formatTimeTick, formatValue } from './format'
import { textWidth, truncateToWidth } from './measure'

export interface AxisLabel {
  /** CSS px along the axis (y for the y axis, x for the x axis) */
  px: number
  text: string
}

export const MIN_LEFT = 32
export const MAX_CATEGORY_LEFT = 160

const isPowerOf10 = (v: number) =>
  v > 0 && Math.abs(Math.log10(v) - Math.round(Math.log10(v))) < 1e-9

function categoryTicks(ticks: Tick[]): Tick[] {
  return ticks.filter((t) => t.label !== undefined)
}

/** Untruncated y labels (value axes by `yFormat`, log axes only at powers of 10, category axes the full label). */
export function yAxisLabels(spec: ChartSpec, layout: Layout): AxisLabel[] {
  if (spec.y.type === 'category') {
    return categoryTicks(layout.y.ticks).map((t) => ({ px: t.px, text: t.label! }))
  }
  const ticks =
    spec.y.type === 'log' ? layout.y.ticks.filter((t) => isPowerOf10(t.value)) : layout.y.ticks
  return ticks.map((t) => ({ px: t.px, text: formatValue(t.value, spec.yFormat) }))
}

/** x labels: time by the layout interval (UTC; the last one gets ` UTC`), categories, or numbers. */
export function xAxisLabels(spec: ChartSpec, layout: Layout): AxisLabel[] {
  const ticks = layout.x.ticks
  if (spec.x.type === 'category') {
    return categoryTicks(ticks).map((t) => ({ px: t.px, text: t.label! }))
  }
  if (spec.x.type === 'time') {
    const out = ticks.map((t) => ({ px: t.px, text: formatTimeTick(t.value, layout.x.interval) }))
    const last = out[out.length - 1]
    if (last) last.text += ' UTC'
    return out
  }
  // linear: the value axis of horizontal bars follows yFormat, anything else is a plain number
  const f = spec.y.type === 'category' ? spec.yFormat : 'count'
  return ticks.map((t) => ({ px: t.px, text: formatValue(t.value, f) || compact(t.value) }))
}

/** `max(32, ceil(widest + 12))`; category labels grow the margin up to 160 px, then truncate. */
export function leftMarginFor(spec: ChartSpec, layout: Layout): number {
  let widest = 0
  for (const l of yAxisLabels(spec, layout)) widest = Math.max(widest, textWidth(l.text, 11))
  const m = Math.max(MIN_LEFT, Math.ceil(widest + 12))
  return spec.y.type === 'category' ? Math.min(MAX_CATEGORY_LEFT, m) : m
}

export interface DirectLabel {
  text: string
  /** CSS px */
  y: number
  color: string
}

/** Direct labels nudged apart top-to-bottom by at least `gap` px (the order of `y` is kept). */
export function spreadLabels<T extends { y: number }>(labels: T[], gap = 14): T[] {
  const sorted = labels.map((l) => ({ ...l })).sort((a, b) => a.y - b.y)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.y - sorted[i - 1]!.y < gap) sorted[i]!.y = sorted[i - 1]!.y + gap
  }
  return sorted
}

/** Keeps the labels that do not overlap, scanning from the last one so the final label always survives. */
function thin(labels: AxisLabel[], width: number, gap = 8): { left: number; text: string }[] {
  const boxes = labels.map((l) => {
    const w = textWidth(l.text, 11)
    const left = Math.max(0, Math.min(Math.max(0, width - w), l.px - w / 2))
    return { left, right: left + w, text: l.text }
  })
  const kept: typeof boxes = []
  let limit = Infinity
  for (let i = boxes.length - 1; i >= 0; i--) {
    const b = boxes[i]!
    if (b.right + gap <= limit) {
      kept.unshift(b)
      limit = b.left
    }
  }
  return kept
}

export interface AxesProps {
  spec: ChartSpec
  layout: Layout
  width: number
  height: number
  direct: DirectLabel[] | null
  /** right margin, to truncate direct labels */
  rightMargin: number
}

export function Axes({ spec, layout, width, height, direct, rightMargin }: AxesProps) {
  const { plot } = layout
  const bottom = plot.y + plot.h
  const yCat = spec.y.type === 'category'
  const crisp = (v: number) => Math.round(v) + 0.5

  const yLabels = yAxisLabels(spec, layout)
  const maxYLabel = Math.max(0, plot.x - 12)
  let xLabels = xAxisLabels(spec, layout)
  if (spec.x.type === 'category') {
    const band = layout.x.ticks.length > 0 ? plot.w / layout.x.ticks.length : plot.w
    xLabels = xLabels.map((l) => ({
      ...l,
      text: truncateToWidth(l.text, Math.max(12, band - 6), 11),
    }))
  }
  const xBoxes = thin(xLabels, width)
  const labelStyle = {
    fontFamily: FONT,
    fontSize: tokens.tickLabel.size,
    fill: tokens.tickLabel.color,
  }

  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none', overflow: 'visible' }}
      data-axes=""
    >
      {!yCat &&
        layout.y.ticks
          .filter((t) => Math.abs(t.px - bottom) > 0.5 && t.px >= plot.y - 0.5)
          .map((t) => (
            <line
              key={t.value}
              x1={plot.x}
              x2={plot.x + plot.w}
              y1={crisp(t.px)}
              y2={crisp(t.px)}
              stroke={tokens.gridline.color}
              strokeWidth={tokens.gridline.width}
            />
          ))}
      <line
        x1={plot.x}
        x2={plot.x + plot.w}
        y1={crisp(bottom)}
        y2={crisp(bottom)}
        stroke={tokens.baseline.color}
        strokeWidth={tokens.baseline.width}
      />
      {yCat && (
        <line
          x1={crisp(plot.x)}
          x2={crisp(plot.x)}
          y1={plot.y}
          y2={bottom}
          stroke={tokens.baseline.color}
          strokeWidth={tokens.baseline.width}
        />
      )}
      {yLabels.map((l, i) => (
        <text
          key={i}
          x={plot.x - 6}
          y={l.px}
          dy="0.35em"
          textAnchor="end"
          style={labelStyle}
          data-y-label=""
        >
          {yCat ? truncateToWidth(l.text, maxYLabel, 11) : l.text}
        </text>
      ))}
      {xBoxes.map((b, i) => (
        <text key={i} x={b.left} y={bottom + 6} dy="0.95em" style={labelStyle} data-x-label="">
          {b.text}
        </text>
      ))}
      {direct?.map((l, i) => (
        <text
          key={i}
          x={plot.x + plot.w + 6}
          y={l.y}
          dy="0.35em"
          data-direct-label=""
          style={{ fontFamily: FONT, fontSize: 12, fill: l.color }}
        >
          {truncateToWidth(l.text, Math.max(8, rightMargin - 6), 12)}
        </text>
      ))}
    </svg>
  )
}

// Crosshair, tooltip and keyboard navigation (T26). The plot area is a focus stop (role application). Data comes from
// `ChartDataContext` (never from Rust); hover highlights a series through `ChartHandle.highlight`.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useChartColumns, useChartRects } from '../context'
import { tokens, FONT } from '../tokens'
import type { ChartHandle, ChartSpec, Layout } from '../types'
import { buildTip, locate, positionCount, type Active } from './model'

const FOCUS_LABEL = 'Chart, use arrow keys to move between points'

export interface TooltipProps {
  spec: ChartSpec
  layout: Layout
  width: number
  height: number
  hidden: Uint8Array | null
  handle: RefObject<ChartHandle | null>
  /** Start with the tooltip pinned at this point / bucket / category (snapshots, demos). */
  pinnedIndex?: number
}

export function Tooltip({
  spec,
  layout,
  width,
  height,
  hidden,
  handle,
  pinnedIndex,
}: TooltipProps) {
  const cols = useChartColumns()
  const rects = useChartRects()
  const [active, setActive] = useState<Active | null>(
    pinnedIndex === undefined ? null : { index: pinnedIndex, series: null, py: null },
  )
  const [pinned, setPinned] = useState(pinnedIndex !== undefined)
  const [rowHover, setRowHover] = useState<number | null>(null)
  const plotRef = useRef<HTMLDivElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const pointerFocus = useRef(false)
  const touch = useRef(false)
  const pending = useRef<{ x: number; y: number } | null>(null)
  const raf = useRef(0)
  const { plot } = layout

  const n = positionCount(spec, cols, rects)
  const tip = useMemo(
    () => (active && n > 0 ? buildTip(spec, layout, cols, rects, hidden, active.index) : null),
    [active, n, spec, layout, cols, rects, hidden],
  )
  const horizontal = spec.y.type === 'category'

  // Hover highlights the series under the pointer (or the tooltip row under it when pinned); leaving clears.
  const series = rowHover ?? active?.series ?? null
  useEffect(() => {
    handle.current?.highlight(series)
  }, [series, handle])
  useEffect(
    () => () => {
      handle.current?.highlight(null)
      cancelAnimationFrame(raf.current)
    },
    [handle],
  )

  // The data changed under an active point: keep it inside the new range.
  useEffect(() => {
    setActive((a) => (a && a.index >= n ? (n > 0 ? { ...a, index: n - 1 } : null) : a))
  }, [n])

  // Tap outside hides (touch).
  useEffect(() => {
    if (!active || !touch.current) return
    const onDown = (e: PointerEvent) => {
      if (plotRef.current && !plotRef.current.contains(e.target as Node)) {
        setActive(null)
        setPinned(false)
      }
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [active])

  // Placement: 12 px right of the anchor, flipped left near the right edge, clamped vertically.
  useLayoutEffect(() => {
    const el = tipRef.current
    if (!el || !tip) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    let left = tip.x + 12
    if (left + w > width) left = tip.x - 12 - w
    left = Math.max(0, Math.min(Math.max(0, width - w), left))
    const anchorY = active?.py ?? (tip.band && spec.y.type === 'category' ? tip.y : plot.y + 8)
    const top = Math.max(
      0,
      Math.min(Math.max(0, height - h), anchorY - (active?.py != null ? 12 : 0)),
    )
    el.style.left = `${left}px`
    el.style.top = `${top}px`
    el.style.visibility = 'visible'
  })

  const at = (clientX: number, clientY: number) => {
    const r = plotRef.current?.getBoundingClientRect()
    if (!r) return null
    return { x: clientX - r.left + plot.x, y: clientY - r.top + plot.y }
  }

  const resolve = (p: { x: number; y: number }) => {
    const a = locate(spec, layout, cols, rects, hidden, p.x, p.y)
    setActive(a)
  }

  const move = (delta: number | 'home' | 'end') => {
    if (n === 0) return
    setActive((a) => {
      const cur = a?.index ?? 0
      const next =
        delta === 'home' ? 0 : delta === 'end' ? n - 1 : Math.max(0, Math.min(n - 1, cur + delta))
      return { index: next, series: null, py: null }
    })
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const prev = horizontal ? 'ArrowUp' : 'ArrowLeft'
    const next = horizontal ? 'ArrowDown' : 'ArrowRight'
    switch (e.key) {
      case prev:
        move(-1)
        break
      case next:
        move(1)
        break
      case 'Home':
        move('home')
        break
      case 'End':
        move('end')
        break
      case 'Enter':
        if (!active) move(0)
        setPinned((p) => !p)
        break
      case 'Escape':
        setPinned(false)
        setActive(null)
        break
      default:
        return
    }
    e.preventDefault()
  }

  const crisp = (v: number) => Math.round(v) + 0.5

  return (
    <>
      <div
        ref={plotRef}
        role="application"
        aria-label={FOCUS_LABEL}
        tabIndex={0}
        className="pc-plot"
        data-plot=""
        style={{
          position: 'absolute',
          left: plot.x,
          top: plot.y,
          width: plot.w,
          height: plot.h,
          touchAction: 'pan-y',
        }}
        onPointerDown={(e) => {
          pointerFocus.current = true
          touch.current = e.pointerType === 'touch'
          if (touch.current) {
            const p = at(e.clientX, e.clientY)
            if (p) resolve(p)
          }
        }}
        onPointerUp={() => {
          pointerFocus.current = false
        }}
        onPointerMove={(e) => {
          if (pinned || e.pointerType === 'touch') return
          const p = at(e.clientX, e.clientY)
          if (!p) return
          pending.current = p
          if (raf.current) return
          raf.current = requestAnimationFrame(() => {
            raf.current = 0
            if (pending.current) resolve(pending.current)
            pending.current = null
          })
        }}
        onPointerLeave={(e) => {
          if (pinned || e.pointerType === 'touch') return
          pending.current = null
          setActive(null)
        }}
        onFocus={() => {
          if (!pointerFocus.current && !active) move(0)
        }}
        onBlur={() => {
          if (!pinned) setActive(null)
        }}
        onKeyDown={onKeyDown}
      />
      <svg
        aria-hidden="true"
        width={width}
        height={height}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          pointerEvents: 'none',
          overflow: 'visible',
        }}
      >
        {tip?.band && (
          <rect
            x={tip.band.x}
            y={tip.band.y}
            width={tip.band.w}
            height={tip.band.h}
            fill="#17181a"
            opacity={0.06}
            data-band=""
          />
        )}
        {tip?.crosshair != null && (
          <line
            data-crosshair=""
            x1={crisp(tip.crosshair)}
            x2={crisp(tip.crosshair)}
            y1={plot.y}
            y2={plot.y + plot.h}
            stroke={tokens.crosshair.color}
            strokeWidth={tokens.crosshair.width}
          />
        )}
        {tip?.dots.map((d, i) => (
          <circle
            key={i}
            cx={d.x}
            cy={d.y}
            r={4}
            fill={d.color}
            stroke="#fff"
            strokeWidth={1.5}
            data-dot=""
          />
        ))}
      </svg>
      {tip && (
        <div
          ref={tipRef}
          aria-hidden="true"
          data-tooltip=""
          data-tooltip-text={tip.text}
          onPointerLeave={() => setRowHover(null)}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            visibility: 'hidden',
            pointerEvents: pinned ? 'auto' : 'none',
            minWidth: 120,
            maxWidth: 260,
            background: tokens.tooltip.bg,
            color: tokens.tooltip.color,
            borderRadius: tokens.tooltip.radius,
            padding: tokens.tooltip.padding,
            fontFamily: FONT,
            fontSize: tokens.tooltip.rowSize,
            lineHeight: 1.4,
            boxShadow: '0 4px 12px rgba(23,24,26,0.18)',
            zIndex: 4,
          }}
        >
          {tip.header && (
            <div style={{ fontSize: tokens.tooltip.headerSize, fontWeight: 700, marginBottom: 4 }}>
              {tip.header}
            </div>
          )}
          {tip.rows.map((r) => (
            <div
              key={r.series}
              data-tooltip-row=""
              onPointerEnter={() => setRowHover(r.series)}
              style={{ display: 'flex', alignItems: 'center', gap: 8 }}
            >
              <span
                style={{
                  width: tokens.tooltip.dot,
                  height: tokens.tooltip.dot,
                  borderRadius: '50%',
                  background: r.color,
                  flex: 'none',
                }}
              />
              <span
                style={{
                  flex: 1,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {r.key}
              </span>
              <span style={{ fontWeight: 600, textAlign: 'right', paddingLeft: 12 }}>
                {r.value}
              </span>
            </div>
          ))}
          {tip.more > 0 && <div style={{ opacity: 0.7, marginTop: 2 }}>+{tip.more} more</div>}
          {tip.total !== null && (
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                marginTop: 4,
                paddingTop: 4,
                borderTop: '1px solid rgba(255,255,255,0.25)',
                fontWeight: 700,
              }}
            >
              <span>Total</span>
              <span>{tip.total}</span>
            </div>
          )}
        </div>
      )}
      <div className="pc-sr" aria-live="polite" role="status" data-tooltip-live="">
        {tip && active?.py == null ? tip.text : ''}
      </div>
    </>
  )
}

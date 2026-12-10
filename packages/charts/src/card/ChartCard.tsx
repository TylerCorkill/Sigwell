// `<ChartCard>` (T26): title, subtitle, badges, legend, the chart with its overlay, the eight Chart kit states and the
// engine footer. Pages pass data and state; everything visual lives here.

import { useId, useState, type ReactNode, type Ref } from 'react'
import { bytes } from '../overlay/format'
import { OverlayChart, type PlotRect } from '../overlay/OverlayChart'
import { ensureStyles } from '../overlay/styles'
import { ENGINE_NAMES, FONT, tokens, type Engine } from '../tokens'
import type {
  BackendKind,
  ChartData,
  ChartHandle,
  ChartSpec,
  ChartStatusEvent,
  RendererHandle,
} from '../types'

export type CardState =
  | { kind: 'ready' }
  | {
      kind: 'loading'
      progress?: { filesDone: number; filesTotal: number; bytes: number }
    }
  | {
      kind: 'empty'
      event: string
      rangeLabel: string
      /** Replaces the default "No <event> events in <rangeLabel>" text. */
      text?: string
      action?: { label: string; onPress: () => void }
    }
  | { kind: 'error'; message: string; onRetry: () => void }
  | { kind: 'live-disconnected'; retryInS: number; buffered: number; onReconnect: () => void }

export interface CardFooter {
  engine: Engine
  latencyMs?: number
  cache?: { hit: boolean; ageS: number } | null
  sampled?: { days: number; of: number } | false
  /** Opens spec + SQL (T30 implements the panel). */
  onClick?: () => void
  /** Replaces the engine name (T28: "Durable Object rollups"). */
  engineLabel?: string
  /** Replaces the cache text (T28: "Cache hit" / "Cache miss"). */
  cacheLabel?: string
  /** Replaces the sampled text when `sampled` is set (T28: "Sampled"). */
  sampledLabel?: string
  /** Extra footer text after the engine name (T28: the AE sum expression). */
  detail?: string
}

export interface ChartCardProps {
  /** States the finding (the page decides the text) */
  title: string
  /** `Daily totals, last 30 days · trend line (#1)` */
  subtitle?: string
  spec: ChartSpec
  data: ChartData | null
  /** Chart height in CSS px, default 260 */
  height?: number
  state: CardState
  footer?: CardFooter
  /** v1 (DuckDB). When absent the sampled state shows no action. */
  onRecountExact?: () => void
  /** Pages that cannot use `footer` (T30: boolean `sampled`) render their own footer here, under the chart. */
  footerSlot?: ReactNode
  chartRef?: Ref<ChartHandle>
  /** `data-card` value (tests, snapshots) */
  id?: string
  /** Right side of the header, before the badges (T28 legend). */
  actions?: ReactNode
  /** tests only */
  forceBackend?: BackendKind
  onStatus?: (s: ChartStatusEvent) => void
  onRenderer?: (r: RendererHandle | null) => void
  /** Start with the tooltip pinned at this point / bucket / category (snapshots, demos). */
  pinnedIndex?: number
}

interface BadgeSpec {
  text: string
  bg: string
  ink: string
}

const badge = (text: string, c: { bg: string; ink: string }): BadgeSpec => ({ text, ...c })

function Badge({ b }: { b: BadgeSpec }) {
  return (
    <span
      data-badge={b.text}
      style={{
        background: b.bg,
        color: b.ink,
        fontSize: tokens.badge.size,
        fontWeight: tokens.badge.weight,
        borderRadius: tokens.badge.radius,
        padding: tokens.badge.padding,
        whiteSpace: 'nowrap',
        lineHeight: 1.4,
      }}
    >
      {b.text}
    </span>
  )
}

/** Header badges, left to right: error, DO, loading engine, sampled, partial, no events. */
export function badgesFor(props: Pick<ChartCardProps, 'state' | 'footer' | 'spec'>): BadgeSpec[] {
  const { state, footer, spec } = props
  const out: BadgeSpec[] = []
  if (state.kind === 'error') out.push(badge('error', tokens.badge.error))
  if (state.kind === 'live-disconnected') out.push(badge('DO', tokens.badge.do))
  if (state.kind === 'loading' && footer) {
    out.push(badge(ENGINE_NAMES[footer.engine], tokens.badge[footer.engine]))
  }
  if (footer?.sampled) out.push(badge('sampled', tokens.badge.warning))
  if (spec.dashFromX !== undefined) out.push(badge('partial', tokens.badge.partial))
  if (state.kind === 'empty') out.push(badge('no events', tokens.badge.neutral))
  return out
}

/** The two state texts that are not just a prop (exported for tests). */
export function loadingText(
  state: Extract<CardState, { kind: 'loading' }>,
  footer?: CardFooter,
): string {
  const p = state.progress
  if (p) return `Reading ${p.filesDone} of ${p.filesTotal} files · ${bytes(p.bytes)}`
  return footer ? `Querying ${ENGINE_NAMES[footer.engine]}…` : 'Querying…'
}

const PLACEHOLDER = [0.4, 0.6, 0.52, 0.76, 0.64, 0.8]

function StateBlock({
  plot,
  role,
  text,
  action,
}: {
  plot: PlotRect
  role: 'status' | 'alert'
  text: string
  action?: { label: string; onPress: () => void }
}) {
  return (
    <div
      data-state-block=""
      style={{
        position: 'absolute',
        left: plot.x,
        top: plot.y,
        width: plot.w,
        height: plot.h,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        textAlign: 'center',
        padding: '0 12px',
        boxSizing: 'border-box',
        zIndex: 5,
      }}
    >
      <div
        role={role}
        style={{ fontSize: 13, fontWeight: 600, color: tokens.ink, fontFamily: FONT }}
        data-state-text=""
      >
        {text}
      </div>
      {action && (
        <button type="button" className="pc-btn pc-focus" onClick={action.onPress}>
          {action.label}
        </button>
      )}
    </div>
  )
}

function Scrim({ opacity }: { opacity: number }) {
  return (
    <div
      data-scrim=""
      style={{
        position: 'absolute',
        inset: 0,
        background: `rgba(255,255,255,${opacity})`,
        zIndex: 4,
      }}
    />
  )
}

function Footer({
  footer,
  webgl2,
  table,
  recount,
}: {
  footer: CardFooter
  webgl2: boolean
  table: boolean
  recount?: () => void
}) {
  const cache =
    footer.cacheLabel ??
    (footer.cache?.hit ? `Cache API hit, ${footer.cache.ageS} s old` : 'Not cached')
  const sampled = footer.sampled
    ? (footer.sampledLabel ?? `Sampled on ${footer.sampled.days} of ${footer.sampled.of} days`)
    : 'Not sampled'
  const content: ReactNode = (
    <>
      <span style={{ fontWeight: 600, color: tokens.footer.engine[footer.engine] }}>
        {footer.engineLabel ?? ENGINE_NAMES[footer.engine]}
      </span>
      {footer.detail ? ` · ${footer.detail}` : ''}
      {footer.latencyMs !== undefined ? ` · ${footer.latencyMs} ms` : ''}
      {` · ${cache} · ${sampled}`}
      {webgl2 ? ' · Drawn with WebGL2' : ''}
      {table ? ' · Shown as a table (no GPU)' : ''}
    </>
  )
  return (
    <div
      data-footer=""
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '4px 12px',
        marginTop: 10,
        paddingTop: 4,
        borderTop: `1px solid ${tokens.footer.border}`,
        fontSize: tokens.footer.size,
        color: tokens.footer.color,
        fontFamily: FONT,
      }}
    >
      {footer.onClick ? (
        <button
          type="button"
          className="pc-focus"
          aria-label="Show query and SQL"
          onClick={footer.onClick}
          style={{
            minHeight: tokens.button.minHeight,
            padding: 0,
            border: 0,
            background: 'transparent',
            font: 'inherit',
            color: 'inherit',
            textAlign: 'left',
            cursor: 'pointer',
          }}
        >
          {content}
        </button>
      ) : (
        <span style={{ display: 'block', padding: '6px 0' }}>{content}</span>
      )}
      {footer.sampled && recount && (
        <button type="button" className="pc-btn pc-focus" onClick={recount}>
          Recount exactly in DuckDB
        </button>
      )}
    </div>
  )
}

export function ChartCard({
  title,
  subtitle,
  spec,
  data,
  height = 260,
  state,
  footer,
  onRecountExact,
  footerSlot,
  chartRef,
  id,
  actions,
  forceBackend,
  onStatus,
  onRenderer,
  pinnedIndex,
}: ChartCardProps) {
  ensureStyles()
  const titleId = useId()
  const [status, setStatus] = useState<ChartStatusEvent>({ status: 'loading', backend: null })
  const table = status.status === 'no-gpu' || status.error === 'renderer crashed'
  const webgl2 = status.status === 'ready' && status.backend === 'webgl2'
  const badges = badgesFor({ state, footer, spec })
  const blocked = state.kind !== 'ready' && state.kind !== 'empty'

  const stateLayer = (plot: PlotRect): ReactNode => {
    switch (state.kind) {
      case 'loading':
        return (
          <>
            {data ? (
              <Scrim opacity={0.6} />
            ) : (
              <svg
                aria-hidden="true"
                data-placeholder=""
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
              >
                {PLACEHOLDER.map((f, i) => {
                  const slot = plot.w / 6
                  const w = plot.w / 12
                  const h = f * plot.h
                  return (
                    <rect
                      key={i}
                      x={plot.x + i * slot + (slot - w) / 2}
                      y={plot.y + plot.h - h}
                      width={w}
                      height={h}
                      rx={2}
                      fill={tokens.placeholder}
                    />
                  )
                })}
              </svg>
            )}
            <StateBlock plot={plot} role="status" text={loadingText(state, footer)} />
          </>
        )
      case 'empty':
        return (
          <>
            <svg
              aria-hidden="true"
              style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
            >
              <line
                data-dashed-baseline=""
                x1={plot.x}
                x2={plot.x + plot.w}
                y1={Math.round(plot.y + plot.h) + 0.5}
                y2={Math.round(plot.y + plot.h) + 0.5}
                stroke={tokens.baseline.color}
                strokeWidth={1}
                strokeDasharray="4 4"
              />
            </svg>
            <StateBlock
              plot={plot}
              role="status"
              text={state.text ?? `No ${state.event} events in ${state.rangeLabel}`}
              action={state.action}
            />
          </>
        )
      case 'live-disconnected':
        return (
          <>
            <Scrim opacity={0.4} />
            <StateBlock
              plot={plot}
              role="status"
              text={`Reconnecting in ${state.retryInS} s · ${state.buffered} events buffered`}
              action={{ label: 'Reconnect now', onPress: state.onReconnect }}
            />
          </>
        )
      case 'error':
        return (
          <>
            {data ? (
              <Scrim opacity={0.6} />
            ) : (
              // First load failed: a blank plot with only the message and Retry (T26 §6).
              <div
                data-blank-plot=""
                style={{
                  position: 'absolute',
                  left: plot.x,
                  top: plot.y,
                  width: plot.w,
                  height: plot.h,
                  background: tokens.plotBg,
                  zIndex: 4,
                }}
              />
            )}
            <StateBlock
              plot={plot}
              role="alert"
              text={state.message}
              action={{ label: 'Retry', onPress: state.onRetry }}
            />
          </>
        )
      default:
        return null
    }
  }

  return (
    <section
      data-card={id ?? ''}
      aria-labelledby={titleId}
      style={{
        boxSizing: 'border-box',
        width: '100%',
        background: tokens.card.bg,
        border: `1px solid ${tokens.card.border}`,
        borderRadius: tokens.card.radius,
        padding: tokens.card.padding,
        fontFamily: FONT,
        color: tokens.ink,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <h3
            id={titleId}
            style={{
              margin: 0,
              fontSize: tokens.title.size,
              fontWeight: tokens.title.weight,
              color: tokens.title.color,
              lineHeight: 1.3,
            }}
          >
            {title}
          </h3>
          {subtitle && (
            <p
              style={{
                margin: '2px 0 0',
                fontSize: tokens.subtitle.size,
                color: tokens.subtitle.color,
                lineHeight: 1.4,
              }}
            >
              {subtitle}
            </p>
          )}
        </div>
        {(badges.length > 0 || actions) && (
          <div
            style={{
              display: 'flex',
              gap: 6,
              flexWrap: 'wrap',
              justifyContent: 'flex-end',
              alignItems: 'center',
            }}
            data-badges=""
          >
            {actions}
            {badges.map((b) => (
              <Badge key={b.text} b={b} />
            ))}
          </div>
        )}
      </div>
      <div style={{ marginTop: 10 }}>
        <OverlayChart
          ref={chartRef}
          spec={spec}
          data={data}
          height={height}
          forceBackend={forceBackend}
          mode={state.kind === 'empty' ? 'empty' : 'chart'}
          blocked={blocked}
          pinnedIndex={pinnedIndex}
          stateLayer={stateLayer}
          onStatus={(s) => {
            setStatus(s)
            onStatus?.(s)
          }}
          onRenderer={onRenderer}
        />
      </div>
      {footer && <Footer footer={footer} webgl2={webgl2} table={table} recount={onRecountExact} />}
      {footerSlot}
    </section>
  )
}

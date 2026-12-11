import type { QueryEngine, QueryMeta } from '@analytics/query-spec'
import { Button } from 'react-aria-components'
import { utcTimeSec } from '../pages/live/format'

export const ENGINE_LABEL: Record<QueryEngine, string> = {
  ae: 'Analytics Engine',
  do_rollup: 'Durable Object rollups',
  duckdb: 'DuckDB-WASM',
}

/**
 * Artboard footer under a chart (12 px muted, top border): engine, value expression, latency,
 * cache, sampled and the last refresh. With `onClick` the whole line is one button that opens the
 * query and SQL panel (T30). T28 reuses it for its cards.
 */
export function QueryFooter({
  meta,
  valueExpr,
  updatedAt,
  onClick,
}: {
  meta: QueryMeta
  /** "SUM(_sample_interval × double4)" etc.; omitted when null. */
  valueExpr?: string | null
  /** Epoch ms of the query's `dataUpdatedAt`. */
  updatedAt: number
  onClick?: () => void
}) {
  const content = (
    <>
      <span className="font-semibold text-accent-ink">{ENGINE_LABEL[meta.engine]}</span>
      {valueExpr ? <span>{valueExpr}</span> : null}
      <span>{meta.latencyMs} ms</span>
      <span>{meta.cached ? 'Cache hit' : 'Cache miss'}</span>
      {meta.sampled ? (
        <span className="rounded bg-warn-wash px-1.5 py-px text-[11px] font-bold text-warn-ink">
          Sampled
        </span>
      ) : (
        <span>Not sampled</span>
      )}
      <span>Last refreshed {utcTimeSec(Math.floor(updatedAt / 1000))} UTC</span>
    </>
  )
  const cls = 'flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted'
  return (
    <div className="mt-2.5 border-t border-[#ecece8] pt-2" data-testid="query-footer">
      {onClick ? (
        // The name must contain the visible text (WCAG 2.5.3): "Show query and SQL: <footer text>".
        <Button
          onPress={onClick}
          className={`${cls} min-h-9 w-full cursor-pointer border-0 bg-transparent p-0 text-left`}
        >
          <span className="sr-only">Show query and SQL: </span>
          {content}
        </Button>
      ) : (
        <div className={cls}>{content}</div>
      )}
    </div>
  )
}

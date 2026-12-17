import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import type { Aggregation, Interval } from '@analytics/query-spec'
import { useEventNames, useInsights } from '../api/hooks'
import type { RangeKey } from '../search'
import { EmptyState } from '../ui/EmptyState'
import { ErrorBox } from '../ui/ErrorBox'
import { PageHeader } from '../ui/PageHeader'
import { SegmentedControl } from '../ui/SegmentedControl'
import { buildQuery } from './insights/buildQuery'
import { QueryBuilder } from './insights/QueryBuilder'
import { QueryDetails } from './insights/QueryDetails'
import { ResultCard, type ResultPhase, type ShownResult } from './insights/ResultCard'
import { encodeEvents } from './insights/search'
import {
  defaultEvent,
  intervalForRange,
  resolveSearch,
  type BreakdownKey,
  type ChartKind,
  type InsightsSearch,
} from './insights/search'

const ROUTE = '/p/$projectId/insights'
const RANGE_OPTIONS: { value: RangeKey; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
  { value: '90d', label: '90d' },
]

export function InsightsPage() {
  const { projectId } = useParams({ from: ROUTE })
  return <InsightsView key={projectId} projectId={projectId} />
}

function InsightsView({ projectId }: { projectId: string }) {
  const search = useSearch({ from: ROUTE })
  const navigate = useNavigate({ from: ROUTE })
  const names = useEventNames(projectId)

  const state = useMemo(
    () => resolveSearch(search),
    // `search` is a new object per navigation only
    [search],
  )
  const fallback = names.data ? defaultEvent(names.data) : null
  const events = state.events ?? (fallback ? [fallback] : null)
  const noEvents = state.events === null && names.data !== undefined && fallback === null

  const update = (patch: Partial<InsightsSearch>) => {
    void navigate({ search: (prev) => ({ ...prev, ...patch }) as typeof prev, replace: true })
  }

  // §2: write the picked default into the URL so the link reproduces the chart.
  useEffect(() => {
    if (state.events === null && fallback) update({ events: encodeEvents([fallback]) })
    // `update` only wraps `navigate`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.events === null, fallback])

  const eventsKey = events?.join('\u0000') ?? null
  const spec = useMemo(
    () => (events ? buildQuery({ ...state, events }) : null),
    // `events` is fully described by `eventsKey`
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, eventsKey],
  )

  const query = useInsights(projectId, spec ?? buildQuery({ ...state, events: ['_'] }), {
    enabled: spec !== null,
    keepPrevious: true,
  })

  // The last finished result and the spec/range it answers: kept while the next query loads or fails.
  const fresh = spec !== null && query.isSuccess && !query.isPlaceholderData
  const freshShown: ShownResult | null =
    fresh && spec && query.data
      ? { spec, range: state.range, result: query.data, updatedAt: query.dataUpdatedAt }
      : null
  const [lastShown, setLastShown] = useState<ShownResult | null>(null)
  if (
    freshShown &&
    (lastShown?.result !== freshShown.result || lastShown.spec !== freshShown.spec)
  ) {
    setLastShown(freshShown)
  }
  const shown = freshShown ?? lastShown

  const phase: ResultPhase =
    spec === null || (query.isFetching && !fresh)
      ? 'loading'
      : query.isError
        ? 'error'
        : fresh
          ? 'success'
          : 'loading'

  // Details panel.
  const [open, setOpen] = useState(false)
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const openDetails = () => {
    setOpen(true)
    requestAnimationFrame(() => detailsRef.current?.scrollIntoView?.({ block: 'nearest' }))
  }

  const setRange = (range: RangeKey) =>
    update({ range, interval: intervalForRange(range, state.interval) })

  const head = (
    <PageHeader
      title="Insights"
      sub="Trends and breakdowns for any event. Each change runs a typed query on Analytics Engine."
      actions={
        <SegmentedControl
          label="Range"
          value={state.range}
          options={RANGE_OPTIONS}
          onChange={setRange}
        />
      }
    />
  )

  if (noEvents) {
    return (
      <div className="flex flex-col gap-5">
        {head}
        <section className="rounded-xl border border-line bg-surface px-5 py-[18px]">
          <EmptyState
            title="No events yet"
            body="Send your first event with the SDK; the Live events page shows it within about 10 seconds."
            action={
              <Link
                to="/p/$projectId/settings"
                params={{ projectId }}
                search={{ range: state.range }}
                className="inline-flex min-h-10 items-center justify-center rounded-[9px] border border-accent bg-accent px-3.5 text-sm font-semibold text-white"
              >
                Get your write key
              </Link>
            }
          />
        </section>
      </div>
    )
  }

  if (state.events === null && names.isError) {
    return (
      <div className="flex flex-col gap-5">
        {head}
        <ErrorBox
          title="Couldn't load events"
          error={names.error}
          onRetry={() => void names.refetch()}
        />
      </div>
    )
  }

  const setEvents = (next: string[]) => update({ events: encodeEvents(next) })

  return (
    <div className="flex flex-col gap-5">
      {head}
      <QueryBuilder
        state={{ ...state, events }}
        names={{
          data: names.data,
          isPending: names.isPending,
          isError: names.isError,
          error: names.error,
          refetch: () => void names.refetch(),
        }}
        onEvents={setEvents}
        onMeasure={(measure: Aggregation) => update({ measure })}
        onBreakdown={(breakdown: BreakdownKey) => update({ breakdown })}
        onInterval={(interval: Interval) => update({ interval })}
        onChart={(chart: ChartKind) => update({ chart })}
        engine={shown && shown.result.meta.engine !== 'ae' ? shown.result.meta.engine : undefined}
      />
      <ResultCard
        chart={state.chart}
        spec={spec}
        range={state.range}
        shown={shown}
        phase={phase}
        error={query.error}
        onRetry={() => void query.refetch()}
        onOpenDetails={openDetails}
      />
      {spec ? (
        <QueryDetails
          spec={spec}
          sql={shown?.result.meta.sql ?? null}
          fresh={fresh}
          open={open}
          onOpenChange={setOpen}
          detailsRef={detailsRef}
        />
      ) : null}
      <p className="m-0 text-xs text-muted">
        Breakdowns by Analytics Engine fields are fast. Custom-property breakdowns, filters and
        percentiles come with DuckDB (v1).
      </p>
    </div>
  )
}

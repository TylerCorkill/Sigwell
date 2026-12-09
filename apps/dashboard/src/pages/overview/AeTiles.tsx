import type { ReactNode } from 'react'
import type { InsightsQuery, InsightsResult } from '@analytics/query-spec'
import { useInsights } from '../../api/hooks'
import type { RangeKey } from '../../search'
import { fmt, useColor } from '../../theme'
import { Badge, DeltaRow, KpiTile, SampledBadge, Skeleton, TileError } from './KpiTile'
import {
  RANGE_LABEL,
  cutSec,
  deltaView,
  doubledLastDays,
  intervalFor,
  splitPeriods,
  sum,
  valueAt,
  weekdayShort,
  yesterdaySec,
} from './periods'

const bigNumber = (v: number) => (v >= 1_000_000 ? fmt.compact(v) : fmt.n(v))

/** Query A: totals over twice the range (current + previous period). */
export function totalsQuery(range: RangeKey, events: string[]): InsightsQuery {
  return {
    kind: 'insights',
    events,
    aggregation: 'total',
    breakdown: 'none',
    interval: intervalFor(range),
    range: { lastDays: doubledLastDays(range) },
  }
}

/** Query B: `$page` unique users per day over 30 days, independent of the range. */
export const VISITORS_QUERY: InsightsQuery = {
  kind: 'insights',
  events: ['$page'],
  aggregation: 'unique_users',
  breakdown: 'none',
  interval: 'day',
  range: { lastDays: 30 },
}

const APPROX_TITLE =
  'Approximate: from Analytics Engine; a visitor who signs up may be counted twice that day.'

interface QueryLike {
  error: Error | null
  refetch: () => unknown
}

function LoadingTile({ label }: { label: ReactNode }) {
  return (
    <KpiTile
      label={label}
      badges={<Badge kind="ae" />}
      value={<Skeleton />}
      foot={<Skeleton width="50%" height={13} />}
      spark={null}
    />
  )
}

function ErrorTile({ label, q }: { label: ReactNode; q: QueryLike }) {
  return (
    <KpiTile
      label={label}
      badges={<Badge kind="ae" />}
      value="—"
      foot={
        <TileError
          message={q.error?.message ?? 'Request failed'}
          onRetry={() => void q.refetch()}
        />
      }
      spark={null}
    />
  )
}

function TotalTile({
  query,
  event,
  mono,
  title,
  range,
  cut,
}: {
  query: QueryLike & { isPending: boolean; data: InsightsResult | undefined }
  event: string
  /** Label text; shown in the mono font when it is an event name. */
  title: string
  mono: boolean
  range: RangeKey
  cut: number
}) {
  const color = useColor()
  const days = RANGE_LABEL[range]
  const label = (
    <>
      <span className={mono ? 'font-mono' : ''}>{title}</span>, {days}
    </>
  )
  if (query.isPending) return <LoadingTile label={label} />
  if (!query.data) return <ErrorTile label={label} q={query} />
  const s = query.data.series.find((x) => x.label === event)
  const split = splitPeriods(query.data.timestamps, s?.data ?? [], cut)
  const cur = sum(split.current)
  const view = range === 'today' ? deltaView(0, null) : deltaView(cur, sum(split.previous))
  return (
    <KpiTile
      label={label}
      badges={
        <>
          {query.data.meta.sampled ? <SampledBadge /> : null}
          <Badge kind="ae" />
        </>
      }
      value={bigNumber(cur)}
      foot={
        <DeltaRow view={view} comparison={range === 'today' ? undefined : `vs previous ${days}`} />
      }
      spark={{
        values: split.current,
        color: color(event, 'event'),
        ariaLabel: `${event}, ${days}: ${fmt.n(cur)}`,
      }}
    />
  )
}

function VisitorsTile({
  query,
  nowMs,
}: {
  query: QueryLike & { isPending: boolean; data: InsightsResult | undefined }
  nowMs: number
}) {
  const color = useColor()
  const label = 'Daily visitors'
  if (query.isPending) return <LoadingTile label={label} />
  if (!query.data) return <ErrorTile label={label} q={query} />
  const series = query.data.series[0]?.data ?? []
  const y = yesterdaySec(nowMs)
  const cur = valueAt(query.data.timestamps, series, y)
  const prev = valueAt(query.data.timestamps, series, y - 7 * 86_400)
  return (
    <KpiTile
      label={label}
      title={APPROX_TITLE}
      badges={
        <>
          {query.data.meta.sampled ? <SampledBadge /> : null}
          <Badge kind="ae" />
        </>
      }
      value={cur === null ? '—' : bigNumber(cur)}
      foot={
        <DeltaRow
          view={cur !== null && prev !== null ? deltaView(cur, prev) : { kind: 'none' }}
          comparison={`vs last ${weekdayShort(y)}`}
        />
      }
      spark={{
        values: series,
        color: color('$page', 'event'),
        ariaLabel: `Daily unique visitors, last 30 days: ${
          cur === null ? 'no data for yesterday' : `${fmt.n(cur)} yesterday`
        }`,
      }}
    />
  )
}

/**
 * KPI tiles 2-5 (T28 §3): `$page` views, daily visitors, and the two top custom events. Renders a
 * fragment so the tiles sit in the page's KPI grid next to the live tile.
 */
export function AeTiles({
  projectId,
  range,
  hasPage,
  topEvents,
  nowMs,
}: {
  projectId: string
  range: RangeKey
  hasPage: boolean
  topEvents: string[]
  /** Server-corrected "now" (the page's clock). */
  nowMs: number
}) {
  const tileEvents = topEvents.slice(0, 2)
  const aEvents = [...(hasPage ? ['$page'] : []), ...tileEvents]
  const a = useInsights(projectId, totalsQuery(range, aEvents), { enabled: aEvents.length > 0 })
  const b = useInsights(projectId, VISITORS_QUERY, { enabled: hasPage })

  const interval = intervalFor(range)
  const cut = cutSec(nowMs, range, interval)

  return (
    <>
      {hasPage ? (
        <TotalTile
          query={a}
          event="$page"
          title="Page views"
          mono={false}
          range={range}
          cut={cut}
        />
      ) : null}
      {hasPage ? <VisitorsTile query={b} nowMs={nowMs} /> : null}
      {tileEvents.map((e) => (
        <TotalTile key={e} query={a} event={e} title={e} mono range={range} cut={cut} />
      ))}
    </>
  )
}

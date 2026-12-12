import { memo, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { useEventNames, useProject } from '../api/hooks'
import { useNow } from '../live/liveBuckets'
import type { RangeKey } from '../search'
import { EmptyState } from '../ui/EmptyState'
import { ErrorBox } from '../ui/ErrorBox'
import { ChartPanel } from '../ui/ChartPanel'
import { PageHeader } from '../ui/PageHeader'
import { SegmentedControl } from '../ui/SegmentedControl'
import { AeTiles } from './overview/AeTiles'
import { ArrivingNow } from './overview/ArrivingNow'
import { CountryCard } from './overview/CountryCard'
import { SkeletonTile } from './overview/KpiTile'
import { LiveTile } from './overview/LiveTile'
import { TopEventsCard } from './overview/TopEventsCard'
import { useLiveRate } from './overview/useLiveRate'

const RANGE_OPTIONS: { value: RangeKey; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
  { value: '90d', label: '90d' },
]

const LOADING_SPEC = {
  kind: 'line',
  x: { type: 'time' },
  y: { type: 'linear', min: 0 },
  ariaLabel: 'Loading chart',
} as const

/** Names the page works with: the 5 busiest non-`$` events, and whether `$page` exists (T28 §2). */
export function pickEvents(names: string[]): { topEvents: string[]; hasPage: boolean } {
  return {
    topEvents: names.filter((n) => !n.startsWith('$')).slice(0, 5),
    hasPage: names.includes('$page'),
  }
}

export function OverviewPage() {
  const { projectId } = useParams({ from: '/p/$projectId/overview' })
  return <OverviewView key={projectId} projectId={projectId} />
}

function KpiGrid({ children }: { children: ReactNode }) {
  return (
    <section
      aria-label="Key numbers"
      className="grid gap-3"
      style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}
    >
      {children}
    </section>
  )
}

function ChartRow({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-4 min-[980px]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      {children}
    </div>
  )
}

const noop = () => {}

const LoadingCharts = memo(function LoadingCharts() {
  return (
    <ChartRow>
      <ChartPanel
        rootProps={{ 'data-testid': 'trend-tile' }}
        title="Loading…"
        spec={LOADING_SPEC}
        data={null}
        colors={{}}
        state={{ kind: 'loading' }}
        sampled={false}
        partialLast={false}
        height={270}
        onRetry={noop}
      />
      <ChartPanel
        title="Loading…"
        spec={LOADING_SPEC}
        data={null}
        colors={{}}
        state={{ kind: 'loading' }}
        sampled={false}
        partialLast={false}
        height={250}
        onRetry={noop}
      />
    </ChartRow>
  )
})

function OverviewView({ projectId }: { projectId: string }) {
  const { range } = useSearch({ from: '/p/$projectId/overview' })
  const navigate = useNavigate({ from: '/p/$projectId/overview' })
  const project = useProject(projectId)
  const { model, live } = useLiveRate()
  useNow(1000) // re-render every second: the live numbers decay to 0 without frames
  const names = useEventNames(projectId)

  const nowSec = model.clock.nowSec()
  const nowMs = model.clock.nowMs()
  const todaySec = Math.floor(nowMs / 86_400_000) * 86_400
  const liveTile = <LiveTile model={model} live={live} nowSec={nowSec} />
  const arriving = (
    <ArrivingNow projectId={projectId} range={range} status={live.status} serverNowMs={nowMs} />
  )

  let body: ReactNode
  if (names.isPending) {
    body = (
      <>
        <KpiGrid>
          {liveTile}
          {[0, 1, 2, 3].map((i) => (
            <SkeletonTile key={i} />
          ))}
        </KpiGrid>
        <LoadingCharts />
        {arriving}
      </>
    )
  } else if (names.isError) {
    body = (
      <>
        <KpiGrid>{liveTile}</KpiGrid>
        <div data-testid="trend-tile">
          <ErrorBox
            title="Couldn't load this project's events"
            error={names.error}
            onRetry={() => void names.refetch()}
          />
        </div>
        {arriving}
      </>
    )
  } else {
    const { topEvents, hasPage } = pickEvents(names.data)
    if (!hasPage && topEvents.length === 0) {
      const none = names.data.length === 0
      body = (
        <>
          <KpiGrid>{liveTile}</KpiGrid>
          <div className="rounded-xl border border-line bg-surface">
            <EmptyState
              title={none ? 'No events yet' : 'No page views or custom events yet'}
              body={
                none
                  ? 'Send your first event with the SDK; the Live events page shows it within about 10 seconds.'
                  : `So far this project only received: ${names.data.join(', ')}. Send page() or track() calls to fill this page.`
              }
              action={
                <Link
                  to="/p/$projectId/settings"
                  params={{ projectId }}
                  search={{ range }}
                  className="inline-flex min-h-10 items-center justify-center rounded-[9px] border border-accent bg-accent px-3.5 text-sm font-semibold text-white no-underline"
                >
                  Get your write key
                </Link>
              }
            />
          </div>
        </>
      )
    } else {
      const trendEvents = topEvents.length > 0 ? topEvents : ['$page']
      const countryEvent = hasPage ? '$page' : topEvents[0]!
      body = (
        <>
          <KpiGrid>
            {liveTile}
            <AeTiles
              projectId={projectId}
              range={range}
              hasPage={hasPage}
              topEvents={topEvents}
              nowMs={nowMs}
            />
          </KpiGrid>
          <ChartRow>
            <TopEventsCard
              projectId={projectId}
              range={range}
              events={trendEvents}
              todaySec={todaySec}
              title={topEvents.length > 0 ? 'Top events' : 'Page views'}
            />
            <CountryCard projectId={projectId} range={range} event={countryEvent} />
          </ChartRow>
          {arriving}
        </>
      )
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Overview"
        sub={`${project.data?.name ?? ''}${project.data ? ' · ' : ''}all times UTC`}
        actions={
          <SegmentedControl
            label="Date range"
            value={range}
            options={RANGE_OPTIONS}
            onChange={(r) =>
              void navigate({ search: (prev) => ({ ...prev, range: r }), replace: true })
            }
          />
        }
      />
      {body}
    </div>
  )
}

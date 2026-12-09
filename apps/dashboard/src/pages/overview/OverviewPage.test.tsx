import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import type { InsightsQuery, InsightsResult } from '@analytics/query-spec'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '../../App'
import { ApiProvider } from '../../api/client'
import { ApiError } from '../../api/http'
import type { ProjectSummary, PulseApi } from '../../api/types'
import { router, type RouterAuth } from '../../router'
import { __resetColorsForTests } from '../../theme'
import { floorBucket } from './periods'

vi.mock('@clerk/clerk-react', () => ({
  SignIn: () => <div>clerk-sign-in</div>,
  UserButton: () => <button aria-label="Account">U</button>,
  useUser: () => ({ user: { fullName: 'Ada', externalAccounts: [] } }),
}))

// The WASM renderer does not run in jsdom: replace the card with a stub that exposes its inputs.
// (The package index imports the WASM glue, which only exists after `build:wasm`: do not load it.)
vi.mock('@analytics/charts', async () => ({
  ...(await import('../../../../../packages/charts/src/presets')),
  ...(await import('../../../../../packages/charts/src/card/periods')),
  loadCharts: vi.fn(async () => ({})),
  setPanicReporter: vi.fn(),
  ChartCard: (p: {
    title: string
    subtitle?: string
    actions?: React.ReactNode
    state: { kind: string; message?: string; event?: string; onRetry?: () => void }
    data: { keys: string[] } | null
    spec: { kind: string; ariaLabel: string; dashFromX?: number }
    footer?: {
      engineLabel?: string
      cacheLabel?: string
      detail?: string
      sampled?: unknown
      engine: string
      latencyMs?: number
    }
  }) => (
    <section data-testid="chart-stub" data-kind={p.spec.kind} data-state={p.state.kind}>
      <h3>{p.title}</h3>
      <p>{p.subtitle}</p>
      <div data-testid="chart-actions">{p.actions}</div>
      <div data-testid="chart-keys">{p.data?.keys.join(',')}</div>
      <div data-testid="chart-aria">{p.spec.ariaLabel}</div>
      <div data-testid="chart-partial">{String(p.spec.dashFromX !== undefined)}</div>
      {p.state.kind === 'empty' ? <div>{`No ${p.state.event} events`}</div> : null}
      {p.state.kind === 'error' ? (
        <>
          <div role="alert">{p.state.message}</div>
          <button onClick={p.state.onRetry}>Retry</button>
        </>
      ) : null}
      {p.footer ? (
        <div data-testid="chart-footer">
          {[
            p.footer.engineLabel ?? p.footer.engine,
            p.footer.detail,
            `${p.footer.latencyMs} ms`,
            p.footer.cacheLabel,
            p.footer.sampled ? 'Sampled' : 'Not sampled',
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      ) : null}
    </section>
  ),
}))

class FakeWS {
  static instances: FakeWS[] = []
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onerror: (() => void) | null = null
  constructor(public url: string) {
    FakeWS.instances.push(this)
  }
  send() {}
  close() {
    this.readyState = 3
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  frame(f: unknown) {
    this.onmessage?.({ data: JSON.stringify({ v: 1, ...(f as object) }) })
  }
  drop() {
    this.readyState = 3
    this.onclose?.({ code: 1006 })
  }
}

// Tue 2026-12-08 15:04:03 UTC
const NOW = Date.UTC(2026, 11, 8, 15, 4, 3)
const BUCKET = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 }

const project: ProjectSummary = {
  id: 'prj_a',
  name: 'Acme',
  role: 'owner',
  createdAt: '2026-12-01T00:00:00Z',
}
const auth: RouterAuth = { isLoaded: true, isSignedIn: true, getToken: async () => 't' }

const PER_BUCKET: Record<string, number> = { $page: 10, signed_up: 20, plan_upgraded: 30 }

function resultFor(
  spec: InsightsQuery,
  over: Partial<InsightsResult['meta']> = {},
): InsightsResult {
  const bucketMs = BUCKET[spec.interval]
  const start =
    spec.range.lastDays === 0 ? floorBucket(NOW, 'day') : NOW - spec.range.lastDays * 86_400_000
  const timestamps: number[] = []
  for (let t = floorBucket(start, spec.interval); t <= NOW; t += bucketMs) timestamps.push(t / 1000)
  const value = (e: string) => (spec.aggregation === 'unique_users' ? 7 : (PER_BUCKET[e] ?? 5))
  const series =
    spec.breakdown === 'country'
      ? ['US', 'DE', 'FR', 'GB', 'JP', 'BR', 'IN', 'Other'].map((label, i) => ({
          label,
          data: timestamps.map(() => 10 - i),
        }))
      : spec.events.map((e) => ({ label: e, data: timestamps.map(() => value(e)) }))
  return {
    timestamps,
    series,
    meta: {
      engine: 'ae',
      sampled: false,
      latencyMs: 42,
      cached: false,
      rowsRead: 1,
      sql: 'select 1',
      ...over,
    },
  }
}

interface Fx {
  names: string[] | Error
  meta?: (spec: InsightsQuery) => Partial<InsightsResult['meta']>
  queryFails?: (spec: InsightsQuery) => boolean
}

function makeApi(fx: Fx) {
  const queries: InsightsQuery[] = []
  const eventNames = vi.fn(async () => {
    if (fx.names instanceof Error) throw fx.names
    return fx.names
  })
  const api: PulseApi = {
    listProjects: async () => [project],
    createProject: async () => project,
    getProject: async () => project,
    query: async (_id, spec) => {
      queries.push(spec)
      if (fx.queryFails?.(spec))
        throw new ApiError({ status: 500, code: 'internal', message: 'boom' })
      return resultFor(spec, fx.meta?.(spec))
    },
    eventNames,
    listMembers: async () => [],
    addMember: async () => {
      throw new Error('unused')
    },
    removeMember: async () => {},
    listKeys: async () => [],
    createKey: async () => {
      throw new Error('unused')
    },
    revokeKey: async () => {
      throw new Error('unused')
    },
  }
  return { api, queries, eventNames }
}

async function mount(fx: Fx, href = '/p/prj_a/overview') {
  const { api, queries, eventNames } = makeApi(fx)
  const queryClient = createQueryClient()
  queryClient.setDefaultOptions({ queries: { retry: false } })
  render(
    <QueryClientProvider client={queryClient}>
      <ApiProvider api={api}>
        <RouterProvider router={router} context={{ auth, queryClient, api }} />
      </ApiProvider>
    </QueryClientProvider>,
  )
  await act(async () => {
    await router.navigate({ href, replace: true })
  })
  await screen.findByRole('heading', { name: 'Overview' })
  await waitFor(() => expect(FakeWS.instances.length).toBe(1))
  const ws = FakeWS.instances[0]!
  act(() => ws.open())
  return { ws, queries, eventNames, queryClient }
}

const hello = (ws: FakeWS, buckets: [number, number][] = [], at = NOW) =>
  act(() =>
    ws.frame({
      type: 'hello',
      projectId: 'prj_a',
      serverTime: new Date(at).toISOString(),
      backfill: { channel: 'all:10s', buckets },
    }),
  )

const evt = (id: string, event: string, receivedAtMs: number) => ({
  messageId: id,
  event,
  timestamp: new Date(receivedAtMs).toISOString(),
  receivedAt: new Date(receivedAtMs).toISOString(),
  who: 'anon:abcd1234',
  country: 'US',
  os: 'macOS',
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  FakeWS.instances = []
  vi.stubGlobal('WebSocket', FakeWS)
  localStorage.clear()
  __resetColorsForTests()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Matches a tile label whose text is split over several nodes ("<span>signed_up</span>, 30 days"). */
const label = (text: string) => (_: string, el: Element | null) =>
  el?.tagName === 'DIV' && el.classList.contains('truncate') && el.textContent === text

const tiles = () => screen.getByRole('region', { name: 'Key numbers' })

describe('OverviewPage', () => {
  it('shows tiles, charts and footers for a project with $page and custom events', async () => {
    const { queries, eventNames } = await mount({
      names: ['signed_up', '$page', 'plan_upgraded', '$identify', 'dashboard_viewed'],
    })
    await within(tiles()).findByText(label('Page views, 30 days'))
    // 4 AE queries + 1 event-names call
    await waitFor(() => expect(queries.length).toBe(4))
    expect(eventNames).toHaveBeenCalledTimes(1)
    const byKind = (f: (q: InsightsQuery) => boolean) => queries.filter(f)
    expect(byKind((q) => q.aggregation === 'unique_users')).toHaveLength(1)
    expect(byKind((q) => q.breakdown === 'country')[0]).toMatchObject({
      events: ['$page'],
      interval: 'week',
      range: { lastDays: 30 },
    })
    const a = byKind(
      (q) => q.aggregation === 'total' && q.breakdown === 'none' && q.range.lastDays === 60,
    )
    expect(a[0]).toMatchObject({ events: ['$page', 'signed_up', 'plan_upgraded'], interval: 'day' })
    const c = byKind(
      (q) => q.range.lastDays === 30 && q.breakdown === 'none' && q.aggregation === 'total',
    )
    expect(c[0]!.events).toEqual(['signed_up', 'plan_upgraded', 'dashboard_viewed'])

    // tile values: 31 current buckets x per-bucket value, previous = the 30 that exist (delta +3.3%)
    const t = tiles()
    expect(within(t).getByText('310')).toBeTruthy() // $page 10 x 31
    expect(within(t).getByText('620')).toBeTruthy() // signed_up 20 x 31
    expect(within(t).getByText('930')).toBeTruthy() // plan_upgraded 30 x 31
    expect(within(t).getAllByText('↑ 3.3%').length).toBe(3)
    expect(within(t).getAllByText(/vs previous 30 days/).length).toBe(3)
    // daily visitors: yesterday vs last Mon, flat
    expect(within(t).getByText('Daily visitors')).toBeTruthy()
    expect(within(t).getByText(/vs last Mon/)).toBeTruthy()
    expect(t.querySelector('[title^="Approximate"]')).toBeTruthy()

    // trend card: legend names, today total, footer
    const trend = screen.getByTestId('trend-tile')
    expect(trend.getAttribute('data-today-total')).toBe(String(20 + 30 + 5)) // signed_up + plan_upgraded + dashboard_viewed
    expect(await within(trend).findByText('Top events')).toBeTruthy()
    await waitFor(() => expect(within(trend).getByTestId('chart-keys').textContent).not.toBe(''))
    expect(within(trend).getByText('Daily totals · 30 days')).toBeTruthy()
    expect(within(trend).getByTestId('chart-keys').textContent).toBe(
      'signed_up,plan_upgraded,dashboard_viewed',
    )
    const legend = within(trend).getByRole('list', { name: 'Legend' })
    expect(
      within(legend)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['signed_up', 'plan_upgraded', 'dashboard_viewed'])
    expect(within(trend).getByTestId('chart-footer').textContent).toBe(
      'ae · SUM(_sample_interval × double4) · 42 ms · Cache miss · Not sampled',
    )
    expect(within(trend).getByTestId('chart-partial').textContent).toBe('true')

    // country card: top 5 + Other
    const country = screen.getByTestId('country-tile')
    expect(await within(country).findByText('$page by country')).toBeTruthy()
    await waitFor(() => expect(within(country).getByTestId('chart-keys').textContent).not.toBe(''))
    expect(within(country).getByText('Weekly · stacked bar')).toBeTruthy()
    expect(within(country).getByTestId('chart-keys').textContent).toBe('US,DE,FR,GB,JP,Other')
    expect(within(country).getByTestId('chart-actions').textContent).toBe('USDEFRGBJPOther')

    // charts panics are wired once a chart has mounted
    const charts = await import('@analytics/charts')
    expect(vi.mocked(charts.loadCharts)).toHaveBeenCalled()

    // no v1 cards
    expect(screen.queryByText(/funnel|retention|tracking plan|pipeline|headroom/i)).toBeNull()
  })

  it('changes ?range= with replace, refetching A, C and D but not B', async () => {
    const user = userEvent.setup()
    const { queries } = await mount({ names: ['signed_up', '$page', 'plan_upgraded'] })
    await waitFor(() => expect(queries.length).toBe(4))
    const historyLen = window.history.length
    await user.click(screen.getByRole('radio', { name: '7d' }))
    await waitFor(() => expect(router.state.location.search).toMatchObject({ range: '7d' }))
    await waitFor(() => expect(queries.length).toBe(7))
    expect(queries.slice(4).every((q) => q.aggregation !== 'unique_users')).toBe(true)
    expect(
      queries
        .slice(4)
        .map((q) => q.range.lastDays)
        .sort((x, y) => x - y),
    ).toEqual([7, 7, 14])
    expect(window.history.length).toBe(historyLen)
    expect(await within(tiles()).findByText(label('Page views, 7 days'))).toBeTruthy()
    expect(within(tiles()).getAllByText(/vs previous 7 days/).length).toBeGreaterThan(0)
  })

  it('today: hourly buckets, no deltas', async () => {
    const { queries } = await mount(
      { names: ['$page', 'signed_up'] },
      '/p/prj_a/overview?range=today',
    )
    await within(tiles()).findByText(label('Page views, today'))
    expect(queries.find((q) => q.aggregation === 'total' && q.events.length === 2)).toMatchObject({
      interval: 'hour',
      range: { lastDays: 0 },
    })
    expect(within(tiles()).queryByText(/vs previous/)).toBeNull()
    expect(within(tiles()).getAllByLabelText('No comparison').length).toBeGreaterThanOrEqual(2)
  })

  it('without $page shows tiles 1, 4 and 5 and the country card uses the top custom event', async () => {
    const { queries } = await mount({ names: ['signed_up', 'plan_upgraded', '$identify'] })
    await within(tiles()).findByText(label('signed_up, 30 days'))
    expect(within(tiles()).queryByText(/Page views/)).toBeNull()
    expect(within(tiles()).queryByText('Daily visitors')).toBeNull()
    expect(within(tiles()).getByText(label('plan_upgraded, 30 days'))).toBeTruthy()
    expect(within(tiles()).getByTestId('live-tile')).toBeTruthy()
    expect(tiles().children).toHaveLength(3)
    await waitFor(() => expect(queries.length).toBe(3)) // A, C, D (no B)
    expect(await screen.findByText('signed_up by country')).toBeTruthy()
  })

  it('only $page: the trend card charts $page as "Page views"', async () => {
    const { queries } = await mount({ names: ['$page', '$identify'] })
    expect(await screen.findByText('Page views', { selector: 'h3' })).toBeTruthy()
    await waitFor(() => expect(queries.length).toBe(4))
    expect(
      queries.some(
        (q) =>
          q.range.lastDays === 30 &&
          q.events.join() === '$page' &&
          q.breakdown === 'none' &&
          q.aggregation === 'total',
      ),
    ).toBe(true)
    expect(tiles().children).toHaveLength(3) // live, page views, visitors
  })

  it('empty project: "No events yet" with a link to settings, tile 1 still shown, no queries', async () => {
    const { queries } = await mount({ names: [] })
    expect(await screen.findByText('No events yet')).toBeTruthy()
    expect(
      screen.getByText(
        'Send your first event with the SDK; the Live events page shows it within 2 seconds.',
      ),
    ).toBeTruthy()
    const link = screen.getByRole('link', { name: 'Get your write key' })
    expect(link.getAttribute('href')).toContain('/p/prj_a/settings')
    expect(screen.getByTestId('live-tile')).toBeTruthy()
    expect(queries).toHaveLength(0)
  })

  it('only $-events other than $page: named in the empty state', async () => {
    await mount({ names: ['$identify', '$group'] })
    expect(await screen.findByText('No page views or custom events yet')).toBeTruthy()
    expect(screen.getByText(/only received: \$identify, \$group/)).toBeTruthy()
  })

  it('event list failure: one error box (trend-tile) with Retry; tile 1 and Arriving now stay', async () => {
    const user = userEvent.setup()
    const { eventNames } = await mount({
      names: new ApiError({ status: 500, code: 'internal', message: 'names down' }),
    })
    const box = await screen.findByTestId('trend-tile')
    expect(within(box).getByText("Couldn't load this project's events")).toBeTruthy()
    expect(screen.getByTestId('live-tile')).toBeTruthy()
    expect(screen.getByText('Arriving now')).toBeTruthy()
    expect(screen.queryAllByTestId('chart-stub')).toHaveLength(0)
    await user.click(within(box).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(eventNames).toHaveBeenCalledTimes(2))
  })

  it('a failing query shows the tile error with Retry and the chart error state', async () => {
    const user = userEvent.setup()
    let fail = true
    const { queries } = await mount({
      names: ['signed_up'],
      queryFails: (s) => fail && s.breakdown === 'none' && s.range.lastDays === 30,
    })
    const trend = await screen.findByTestId('trend-tile')
    await waitFor(() => expect(trend.querySelector('[data-state="error"]')).toBeTruthy())
    expect(trend.hasAttribute('data-today-total')).toBe(false)
    expect(within(trend).getByRole('alert').textContent).toBe('boom')
    const before = queries.length
    fail = false
    await user.click(within(trend).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(queries.length).toBeGreaterThan(before))
    await waitFor(() => expect(trend.getAttribute('data-today-total')).toBe('20'))
  })

  it('shows Sampled on the tiles and chart footer, and "Durable Object rollups" for do_rollup', async () => {
    await mount({
      names: ['signed_up', '$page'],
      meta: (s) =>
        s.range.lastDays === 60
          ? { sampled: true }
          : s.breakdown === 'country'
            ? { engine: 'do_rollup' }
            : {},
    })
    await within(tiles()).findByText(label('Page views, 30 days'))
    expect(within(tiles()).getAllByText('Sampled').length).toBe(2) // $page + signed_up tiles
    const country = screen.getByTestId('country-tile')
    await waitFor(() =>
      expect(within(country).getByTestId('chart-footer').textContent).toContain(
        'Durable Object rollups',
      ),
    )
  })

  describe('live', () => {
    it('tile 1 and the test ids follow connecting -> connected -> disconnected', async () => {
      const { ws } = await mount({ names: ['signed_up'] })
      const tile = screen.getByTestId('live-tile')
      expect(tile.getAttribute('data-state')).toBe('connecting')
      expect(screen.getByTestId('live-counter-value').textContent).toBe('—')
      // newest complete bucket for now = 15:04:00 -> 15:03:50: 40 events = 4.00/s
      const nowSec = Math.floor(NOW / 1000)
      const b = Math.floor(nowSec / 10) * 10 - 10
      hello(ws, [
        [b, 40],
        [b - 900, 20],
      ])
      await waitFor(() => expect(tile.getAttribute('data-state')).toBe('connected'))
      expect(within(tile).getByText('4.00')).toBeTruthy()
      expect(within(tile).getByText('↑ 100.0%')).toBeTruthy()
      expect(within(tile).getByText(/vs 15 min ago/)).toBeTruthy()
      expect(within(tile).getByText('LIVE')).toBeTruthy()
      expect(screen.getByTestId('live-counter-value').textContent).toBe('40') // bucket before H prorated over its 10 s...

      // tick: the counter text changes in the same render as the frame
      const before = screen.getByTestId('live-counter-value').textContent
      act(() => ws.frame({ type: 'tick', channel: 'all:1s', t: nowSec, counts: { signed_up: 3 } }))
      expect(screen.getByTestId('live-counter-value').textContent).not.toBe(before)

      // unknown frames change nothing
      const html = tile.innerHTML
      act(() => ws.frame({ type: 'future_thing' }))
      expect(tile.innerHTML).toBe(html)

      act(() => ws.drop())
      await waitFor(() => expect(tile.getAttribute('data-state')).toBe('disconnected'))
      expect(within(tile).getByText('Reconnecting…')).toBeTruthy()
      expect(within(tile).queryByText('LIVE')).toBeNull()
      expect(within(tile).getByText('4.00')).toBeTruthy() // last value kept
    })

    it('Arriving now: newest 6 rows, lag, empty text, link to /live keeping range', async () => {
      const { ws } = await mount({ names: ['signed_up'] }, '/p/prj_a/overview?range=7d')
      expect(await screen.findByText('Waiting for events…')).toBeTruthy()
      hello(ws)
      const events = Array.from({ length: 8 }, (_, i) =>
        evt(`m${i}`, i % 2 ? 'signed_up' : '$page', NOW - 500 - i * 1000),
      )
      act(() => ws.frame({ type: 'events', channel: 'stream', events, dropped: 0 }))
      const rows = await screen.findAllByTestId('arriving-row')
      expect(rows).toHaveLength(6)
      expect(rows[0]!.textContent).toContain('$page')
      expect(rows[0]!.textContent).toContain('anon:abcd1234 · US · macOS')
      expect(rows[0]!.textContent).toContain('0 s ago')
      expect(rows[5]!.textContent).toContain('5 s ago')
      expect(screen.getByText('● Live · 0.5 s behind')).toBeTruthy()
      const link = screen.getByText('Arriving now').closest('a')!
      expect(link.getAttribute('href')).toContain('/p/prj_a/live')
      expect(link.getAttribute('href')).toContain('range=7d')
      expect(screen.getByText('Durable Object · WebSocket push, 1/s max')).toBeTruthy()
    })

    it('Arriving now dims rows while reconnecting', async () => {
      const { ws } = await mount({ names: ['signed_up'] })
      hello(ws)
      act(() =>
        ws.frame({
          type: 'events',
          channel: 'stream',
          events: [evt('m1', 'signed_up', NOW - 200)],
        }),
      )
      await screen.findAllByTestId('arriving-row')
      act(() => ws.drop())
      await waitFor(() => expect(screen.getAllByText('Reconnecting…').length).toBe(2)) // tile 1 + card
      expect(screen.getByTestId('arriving-rows').className).toContain('opacity-50')
    })
  })
})

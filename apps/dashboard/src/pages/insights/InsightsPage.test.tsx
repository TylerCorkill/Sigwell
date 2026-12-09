import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import type { InsightsQuery, InsightsResult } from '@analytics/query-spec'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '../../App'
import { ApiProvider } from '../../api/client'
import { ApiError } from '../../api/http'
import type { ProjectSummary, PulseApi } from '../../api/types'
import { router, type RouterAuth } from '../../router'

vi.mock('@clerk/clerk-react', () => ({
  SignIn: () => <div>clerk-sign-in</div>,
  UserButton: () => <button aria-label="Account">U</button>,
  useUser: () => ({ user: { fullName: 'Ada', externalAccounts: [] } }),
}))

// The real card needs WebGPU/WebGL2 and the WASM bundle; this stub keeps what the page decides.
vi.mock('@analytics/charts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@analytics/charts')>()
  return {
    ...actual,
    loadCharts: async () => ({}),
    ChartCard: (p: {
      title: string
      subtitle?: string
      spec: { kind: string; dashFromX?: number }
      data: { shape: string; keys: string[]; x0?: Float64Array } | null
      state: { kind: string; message?: string; onRetry?: () => void; event?: string }
      footerSlot?: React.ReactNode
    }) => (
      <section data-testid="chart-card">
        <h3>{p.title}</h3>
        <p data-testid="subtitle">{p.subtitle}</p>
        <div data-testid="card-state">{p.state.kind}</div>
        <div data-testid="card-message">{p.state.message ?? ''}</div>
        <div data-testid="card-empty">{p.state.event ?? ''}</div>
        <div data-testid="chart-kind">{p.spec.kind}</div>
        <div data-testid="chart-dash">{p.spec.dashFromX === undefined ? 'no' : 'yes'}</div>
        <div data-testid="chart-data">
          {p.data ? `${p.data.shape}:${p.data.keys.join('|')}` : 'none'}
        </div>
        {p.state.onRetry ? <button onClick={p.state.onRetry}>Retry</button> : null}
        {p.footerSlot}
      </section>
    ),
  }
})

const project: ProjectSummary = {
  id: 'prj_a',
  name: 'Acme',
  role: 'owner',
  createdAt: '2026-12-01T00:00:00Z',
}
const auth: RouterAuth = { isLoaded: true, isSignedIn: true, getToken: async () => 't' }

const T0 = 1_764_806_400 // 2025-12-04T00:00:00Z
const stamps = [T0, T0 + 86_400, T0 + 2 * 86_400, T0 + 3 * 86_400]

function result(
  series: { label: string; data: number[] }[],
  meta: Partial<InsightsResult['meta']> = {},
): InsightsResult {
  return {
    timestamps: stamps,
    series,
    meta: {
      engine: 'ae',
      sampled: false,
      latencyMs: 123,
      cached: false,
      rowsRead: 10,
      sql: "SELECT 1 -- exact 'sql'",
      ...meta,
    },
  }
}

interface Harness {
  query: ReturnType<typeof vi.fn<(id: string, q: InsightsQuery) => Promise<InsightsResult>>>
  eventNames: ReturnType<typeof vi.fn<(id: string) => Promise<string[]>>>
}

async function mount(href: string, h: Partial<Harness> = {}) {
  const query =
    h.query ??
    vi.fn(async (_id: string, q: InsightsQuery) =>
      result(q.events.map((e, i) => ({ label: e, data: [10 * (i + 1), 20, 30, 40] }))),
    )
  const eventNames = h.eventNames ?? vi.fn(async () => ['$page', 'signup', 'login'])
  const api: PulseApi = {
    listProjects: async () => [project],
    createProject: async () => project,
    getProject: async () => project,
    query,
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
  const queryClient = createQueryClient()
  queryClient.setDefaultOptions({ queries: { retry: false, staleTime: 30_000 } })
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
  return { query, eventNames }
}

const sp = () => new URLSearchParams(router.state.location.searchStr)

afterEach(async () => {
  vi.restoreAllMocks()
  // The router is a module singleton: park it on a page that sends no query (runs before cleanup).
  await act(async () => {
    await router.navigate({ href: '/projects/new', replace: true })
  })
})

describe('InsightsPage', () => {
  it('with no params picks the default event and sends exactly one query', async () => {
    const { query } = await mount('/p/prj_a/insights')
    await screen.findByText('Total of signup')
    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0]![1]).toEqual({
      kind: 'insights',
      events: ['signup'],
      aggregation: 'total',
      breakdown: 'none',
      interval: 'day',
      range: { lastDays: 30 },
    })
    await waitFor(() => expect(sp().get('events')).toBe('signup'))
    expect(query).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { name: 'Insights', level: 1 })).toBeTruthy()
    expect(screen.getByTestId('subtitle').textContent).toBe('Daily · 30 days · trend line')
    expect(screen.getByTestId('chart-kind').textContent).toBe('line')
    expect(screen.getByTestId('chart-dash').textContent).toBe('yes')
    expect(screen.getByTestId('engine-banner').textContent).toContain(
      'SUM(_sample_interval × double4)',
    )
    // not built in v0
    expect(screen.queryByText(/p90/i)).toBeNull()
    expect(screen.queryByText(/Copy VizSpec/i)).toBeNull()
    expect(screen.queryByText(/Save to dashboard/i)).toBeNull()
    expect(screen.queryByText(/vs prior/i)).toBeNull()
  })

  it('shows "No events yet" and sends nothing for an empty project', async () => {
    const { query } = await mount('/p/prj_a/insights', { eventNames: vi.fn(async () => []) })
    await screen.findByText('No events yet')
    expect(screen.getByRole('link', { name: 'Get your write key' })).toBeTruthy()
    expect(query).not.toHaveBeenCalled()
  })

  it('cleans invalid params and falls back to $page when only $ events exist', async () => {
    const { query } = await mount(
      '/p/prj_a/insights?measure=p90&breakdown=property%3Aplan&interval=hour&chart=pie',
      { eventNames: vi.fn(async () => ['$identify']) },
    )
    await screen.findByText('Total of $page')
    expect(query.mock.calls[0]![1].breakdown).toBe('none')
    expect(query.mock.calls[0]![1].interval).toBe('day')
    const p = sp()
    expect(p.get('measure')).toBeNull()
    expect(p.get('breakdown')).toBeNull()
    expect(p.get('interval')).toBeNull()
    expect(p.get('chart')).toBeNull()
  })

  it('every control updates the URL (replace) and the request body', async () => {
    const user = userEvent.setup()
    const { query } = await mount('/p/prj_a/insights?events=signup')
    await screen.findByText('Total of signup')
    const historyLen = window.history.length

    await user.click(screen.getByRole('radio', { name: 'Unique users' }))
    await waitFor(() => expect(sp().get('measure')).toBe('unique_users'))
    expect(query.mock.lastCall![1].aggregation).toBe('unique_users')
    expect(screen.getByTestId('unique-note').textContent).toBe(
      "Unique users are counted per day and aren't added up across days. Under sampling they're approximate.",
    )
    expect(screen.getByTestId('engine-banner').textContent).toContain(
      'COUNT(DISTINCT user hash) per day',
    )

    await user.click(screen.getByRole('radio', { name: 'Week' }))
    await waitFor(() => expect(sp().get('interval')).toBe('week'))
    expect(query.mock.lastCall![1].interval).toBe('week')

    await user.click(screen.getByRole('radio', { name: 'Bar' }))
    await waitFor(() => expect(sp().get('chart')).toBe('bar'))
    expect(screen.getByTestId('chart-kind').textContent).toBe('bar')

    await user.click(screen.getByRole('radio', { name: '7d' }))
    await waitFor(() => expect(sp().get('range')).toBe('7d'))
    // week is not allowed for 7d: the default (day) is used in the same navigation
    expect(sp().get('interval')).toBeNull()
    expect(query.mock.lastCall![1].interval).toBe('day')
    expect(query.mock.lastCall![1].range).toEqual({ lastDays: 7 })
    expect(screen.getAllByRole('radio').map((r) => r.textContent)).toContain('Hour')
    expect(screen.queryByRole('radio', { name: 'Week' })).toBeNull()

    expect(window.history.length).toBe(historyLen)
  })

  it('breakdown queries events[0] only, hints, and stacks bars for totals', async () => {
    const user = userEvent.setup()
    const query = vi.fn(async (_id: string, q: InsightsQuery) =>
      result(
        q.breakdown === 'none'
          ? q.events.map((e) => ({ label: e, data: [1, 2, 3, 4] }))
          : [
              { label: 'US', data: [5, 5, 5, 5] },
              { label: 'DE', data: [2, 2, 2, 2] },
              { label: 'Other', data: [1, 1, 1, 1] },
            ],
      ),
    )
    await mount('/p/prj_a/insights?events=signup%2Clogin&chart=bar', { query })
    await screen.findByText('Total of signup, login')
    expect(screen.getByTestId('subtitle').textContent).toBe('Daily · 30 days · grouped bars')
    expect(screen.getByTestId('chart-kind').textContent).toBe('bar')

    await user.click(screen.getByRole('button', { name: /Breakdown/ }))
    await user.click(await screen.findByRole('option', { name: 'Country' }))
    await screen.findByText('Total of signup by Country')
    expect(query.mock.lastCall![1].events).toEqual(['signup'])
    expect(sp().get('breakdown')).toBe('country')
    expect(screen.getByTestId('breakdown-hint').textContent).toBe(
      'Breaking down signup only. Remove the other events or set Breakdown to None to compare events.',
    )
    expect(screen.getByTestId('subtitle').textContent).toBe('Daily · 30 days · stacked bar')
    expect(screen.getByTestId('chart-kind').textContent).toBe('stacked_bar')
    expect(screen.getByTestId('chart-data').textContent).toBe('rects:US|DE|Other')
    // the other chip stays, dimmed
    const chips = screen.getAllByTestId('event-chip')
    expect(chips).toHaveLength(2)
    expect(chips[1]!.className).toContain('opacity-60')
    expect(sp().get('events')).toBe('signup,login')

    // unique users must not stack
    await user.click(screen.getByRole('radio', { name: 'Unique users' }))
    await waitFor(() => expect(screen.getByTestId('chart-kind').textContent).toBe('bar'))
  })

  it('adds and removes events through the picker (min 1, max 10)', async () => {
    const user = userEvent.setup()
    const names = ['$page', 'signup', 'login', ...Array.from({ length: 10 }, (_, i) => `e${i}`)]
    const { query } = await mount('/p/prj_a/insights?events=signup', {
      eventNames: vi.fn(async () => names),
    })
    await screen.findByText('Total of signup')
    // a single chip has no remove button
    expect(screen.queryByRole('button', { name: 'Remove signup' })).toBeNull()

    await user.click(screen.getByRole('button', { name: /\+ Event/ }))
    const combo = await screen.findByRole('combobox', { name: 'Add event' })
    await user.type(combo, 'LOG')
    const options = await screen.findAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['login'])
    await user.click(options[0]!)
    await screen.findByText('Total of signup, login')
    expect(sp().get('events')).toBe('signup,login')
    expect(query.mock.lastCall![1].events).toEqual(['signup', 'login'])

    await user.click(screen.getByRole('button', { name: 'Remove signup' }))
    await screen.findByText('Total of login')
    expect(sp().get('events')).toBe('login')
  })

  it('disables "+ Event" at 10 events', async () => {
    const ten = Array.from({ length: 10 }, (_, i) => `e${i}`)
    await mount(`/p/prj_a/insights?events=${ten.join('%2C')}`, {
      eventNames: vi.fn(async () => [...ten, 'extra']),
    })
    await screen.findByText(/Total of e0, e1/)
    const btn = screen.getByRole('button', { name: /\+ Event/ })
    expect(btn.hasAttribute('disabled')).toBe(true)
    expect(btn.parentElement!.getAttribute('title')).toBe('Up to 10 events')
  })

  it('keeps a URL event that is not in the list', async () => {
    const { query } = await mount('/p/prj_a/insights?events=ancient_event')
    await screen.findByText('Total of ancient_event')
    expect(query.mock.calls[0]![1].events).toEqual(['ancient_event'])
    expect(screen.getByTestId('event-chip').textContent).toContain('ancient_event')
  })

  it('table: totals, share only for Total + breakdown, average excludes the open bucket, Other last', async () => {
    const user = userEvent.setup()
    const query = vi.fn(async () =>
      result(
        [
          { label: 'Other', data: [50, 50, 50, 50] },
          { label: 'US', data: [10, 20, 30, 100] },
          { label: 'DE', data: [1, 1, 1, 1] },
        ],
        { sampled: true, cached: true, latencyMs: 77 },
      ),
    )
    await mount('/p/prj_a/insights?events=signup&breakdown=country&chart=table', { query })
    const table = await screen.findByRole('grid', { name: 'Total of signup by Country as a table' })
    const rows = () =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((r) => within(r).getAllByRole('rowheader').concat(within(r).getAllByRole('gridcell')))
        .map((cells) => cells.map((c) => c.textContent))
    // default sort: total desc, Other last
    expect(rows().map((r) => r[0])).toEqual(['US', 'DE', 'Other'])
    expect(rows()[0]!.slice(0, 4)).toEqual(['US', '160', '44.0%', '20'])
    expect(rows()[2]!.slice(0, 4)).toEqual(['Other', '200', '54.9%', '50'])
    expect(screen.getByRole('columnheader', { name: /30 days total/ })).toBeTruthy()
    // footer
    const footer = screen.getByTestId('query-footer')
    expect(footer.textContent).toContain('Analytics Engine')
    expect(footer.textContent).toContain('77 ms')
    expect(footer.textContent).toContain('Cache hit')
    expect(footer.textContent).toContain('Sampled')
    expect(footer.textContent).toMatch(/Last refreshed \d\d:\d\d:\d\d UTC/)

    // sorting ascending keeps Other last
    await user.click(screen.getByRole('columnheader', { name: /30 days total/ }))
    expect(rows().map((r) => r[0])).toEqual(['DE', 'US', 'Other'])

    // no share for unique users
    await user.click(screen.getByRole('radio', { name: 'Unique users' }))
    await waitFor(() =>
      expect(screen.getByRole('columnheader', { name: /Sum of day uniques/ })).toBeTruthy(),
    )
    expect(rows().every((r) => r[2] === '—')).toBe(true)
  })

  it('shows the empty state when every value is 0 and hides the table', async () => {
    const query = vi.fn(async () => result([{ label: 'signup', data: [0, 0, 0, 0] }]))
    await mount('/p/prj_a/insights?events=signup', { query })
    await waitFor(() => expect(screen.getByTestId('card-state').textContent).toBe('empty'))
    expect(screen.getByTestId('card-empty').textContent).toBe('signup')
    expect(screen.queryByTestId('results-table')).toBeNull()
  })

  it('details panel shows the spec and the exact SQL; footer opens it; copy buttons work', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await mount('/p/prj_a/insights?events=signup')
    await screen.findByText('Total of signup')
    const details = screen.getByTestId('query-details') as HTMLDetailsElement
    expect(details.open).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Show query and SQL' }))
    await waitFor(() => expect(details.open).toBe(true))
    const pre = details.querySelector('pre')!
    expect(pre.textContent).toContain('"events": [\n    "signup"\n  ]')
    expect(pre.textContent).toContain("-- Analytics Engine SQL\nSELECT 1 -- exact 'sql'")
    await user.click(screen.getByRole('button', { name: 'Copy SQL' }))
    expect(writeText).toHaveBeenLastCalledWith("SELECT 1 -- exact 'sql'")
    await user.click(screen.getByRole('button', { name: 'Copy query spec' }))
    expect(writeText.mock.lastCall![0]).toContain('"kind": "insights"')
    expect((await screen.findAllByText('Copied')).length).toBeGreaterThan(0)
  })

  it('maps a 503 unavailable to the busy message, keeps the previous data and retries', async () => {
    const user = userEvent.setup()
    let fail = true
    const query = vi.fn(async (_id: string, q: InsightsQuery) => {
      if (q.aggregation === 'unique_users' && fail) {
        throw new ApiError({ status: 503, code: 'unavailable', message: 'busy' })
      }
      return result([{ label: 'signup', data: [1, 2, 3, 4] }])
    })
    await mount('/p/prj_a/insights?events=signup', { query })
    await screen.findByText('Total of signup')
    await user.click(screen.getByRole('radio', { name: 'Unique users' }))
    await waitFor(() => expect(screen.getByTestId('card-state').textContent).toBe('error'))
    expect(screen.getByTestId('card-message').textContent).toBe(
      'Analytics Engine is busy. Try again in a few seconds.',
    )
    // previous data stays under the scrim
    expect(screen.getByTestId('chart-data').textContent).toBe('columns:signup')
    expect(screen.getByTestId('query-footer')).toBeTruthy()
    fail = false
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByTestId('card-state').textContent).toBe('ready'))
    expect(query.mock.calls.filter((c) => c[1].aggregation === 'unique_users')).toHaveLength(2)
  })

  it('keeps the previous result while the next query loads', async () => {
    const user = userEvent.setup()
    let release: (() => void) | undefined
    const query = vi.fn(async (_id: string, q: InsightsQuery) => {
      if (q.interval === 'week') await new Promise<void>((r) => (release = r))
      return result([{ label: 'signup', data: [1, 2, 3, 4] }], {
        latencyMs: q.interval === 'week' ? 5 : 9,
      })
    })
    await mount('/p/prj_a/insights?events=signup', { query })
    await screen.findByText('Total of signup')
    await user.click(screen.getByRole('radio', { name: 'Week' }))
    await waitFor(() => expect(screen.getByTestId('card-state').textContent).toBe('loading'))
    expect(screen.getByTestId('chart-data').textContent).toBe('columns:signup')
    expect(screen.getByTestId('query-footer').textContent).toContain('9 ms')
    const details = screen.getByTestId('query-details')
    expect(details.querySelector('pre')!.textContent).toContain('"interval": "week"')
    expect(details.querySelector('pre')!.textContent).toContain(
      '-- SQL appears after the query runs',
    )
    await act(async () => release!())
    await waitFor(() => expect(screen.getByTestId('card-state').textContent).toBe('ready'))
    expect(screen.getByTestId('query-footer').textContent).toContain('5 ms')
  })
})

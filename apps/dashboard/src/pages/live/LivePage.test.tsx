import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, defaultParseSearch } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '../../App'
import { ApiProvider } from '../../api/client'
import type { ProjectSummary, PulseApi } from '../../api/types'
import { router, type RouterAuth } from '../../router'
import { validateLiveSearch } from './format'

vi.mock('@clerk/clerk-react', () => ({
  SignIn: () => <div>clerk-sign-in</div>,
  UserButton: () => <button aria-label="Account">U</button>,
  useUser: () => ({ user: { fullName: 'Ada', externalAccounts: [] } }),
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
}

const project: ProjectSummary = {
  id: 'prj_a',
  name: 'Acme',
  role: 'owner',
  createdAt: '2026-12-01T00:00:00Z',
}
const api: PulseApi = {
  listProjects: async () => [project],
  createProject: async () => project,
  getProject: async () => project,
  query: async () => {
    throw new Error('unused')
  },
  eventNames: async () => ['signup'],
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
const auth: RouterAuth = { isLoaded: true, isSignedIn: true, getToken: async () => 't' }

const evt = (id: string, event: string, receivedAt = new Date().toISOString()) => ({
  messageId: id,
  event,
  timestamp: receivedAt,
  receivedAt,
  who: 'anon:abcd1234',
  country: 'US',
  os: 'macOS',
  path: '/x',
})

async function mount(href: string) {
  const queryClient = createQueryClient()
  queryClient.setDefaultOptions({ queries: { retry: false } })
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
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
  await screen.findByRole('heading', { name: 'Live events' })
  await waitFor(() => expect(FakeWS.instances.length).toBe(1))
  const ws = FakeWS.instances[0]!
  act(() => ws.open())
  return { ws, invalidate }
}

function hello(ws: FakeWS) {
  act(() =>
    ws.frame({
      type: 'hello',
      projectId: 'prj_a',
      serverTime: new Date().toISOString(),
      backfill: { channel: 'all:10s', buckets: [] },
    }),
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  FakeWS.instances = []
  vi.stubGlobal('WebSocket', FakeWS)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('LivePage', () => {
  it('shows the waiting states before the first hello', async () => {
    await mount('/p/prj_a/live')
    expect(screen.getByTestId('connection-pill').textContent).toContain('Connecting…')
    expect(screen.getByText('Waiting for data…')).toBeTruthy()
    expect(screen.getByText('Waiting for events…')).toBeTruthy()
    expect(screen.getByTestId('live-bars-loading')).toBeTruthy()
    expect(screen.queryByTestId('live-counter-60s')).toBeNull()
  })

  it('renders the stream, filters by ?hide=, round-trips names with a comma, inspects and pauses', async () => {
    const user = userEvent.setup()
    const { ws, invalidate } = await mount('/p/prj_a/live?hide=%24page')
    hello(ws)
    expect(screen.getByTestId('connection-pill').textContent).toBe('Connected · protocol v1')
    expect(screen.getByTestId('live-counter-60s').textContent).toBe('0')
    const helloSec = Math.floor(Date.now() / 1000)
    vi.setSystemTime(Date.now() + 3000) // ticks are only counted once their second is complete

    act(() => {
      ws.frame({
        type: 'tick',
        channel: 'all:1s',
        t: helloSec + 1,
        counts: { $page: 2, signup: 1, 'a,b': 1 },
      })
      ws.frame({
        type: 'events',
        channel: 'stream',
        events: [evt('1', '$page'), evt('2', 'signup'), evt('3', 'a,b')],
        dropped: 5,
      })
    })

    const table = screen.getByRole('grid', { name: 'Live event stream' })
    // `$page` is hidden through the URL: no row, chip off, tile hidden
    expect(within(table).queryByText('$page')).toBeNull()
    expect(within(table).getByText('signup')).toBeTruthy()
    expect(screen.getByRole('button', { name: '$page' }).getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByRole('button', { name: 'signup' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('stream-notes').textContent).toBe(
      'Server skipped 5 events (more than 100 per second)',
    )
    // tiles: `$page` hidden; equal counts sort by name
    expect(
      screen.getAllByTestId('event-tile').map((t) => t.querySelector('.truncate')?.textContent),
    ).toEqual(['a,b', 'signup'])

    // hide a name containing a comma: URL keeps it as one name
    await user.click(screen.getByRole('button', { name: 'a,b' }))
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ hide: ['$page', 'a,b'] }),
    )
    const href = router.state.location.href
    expect(href).toContain('hide=')
    // a reload parses the written URL back to the same names (a comma inside a name survives)
    const reloaded = validateLiveSearch(defaultParseSearch(new URL(href, 'http://x').search))
    expect(reloaded.hide).toEqual(['$page', 'a,b'])

    // "Show all" clears the param
    await user.click(await screen.findByRole('button', { name: 'Show all' }))
    await waitFor(() => expect(router.state.location.search).not.toHaveProperty('hide'))
    expect(router.state.location.href).not.toContain('hide=')
    expect(await within(table).findByText('$page')).toBeTruthy()

    // inspector
    await user.click(within(table).getByText('signup'))
    const panel = await screen.findByRole('region', { name: 'Event inspector' })
    expect(within(panel).getByText('live frame (trimmed)', { exact: false })).toBeTruthy()
    expect(panel.textContent).toContain('"messageId": "2"')
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Event inspector' })).toBeNull(),
    )

    // pause: the table freezes, the pill counts every buffered event, resume prepends them
    await user.click(screen.getByRole('button', { name: 'Pause stream' }))
    expect(screen.getByTestId('connection-pill').textContent).toBe('Paused · buffering 0 events')
    act(() =>
      ws.frame({ type: 'events', channel: 'stream', events: [evt('9', 'signup')], dropped: 0 }),
    )
    expect(screen.getByTestId('connection-pill').textContent).toBe('Paused · buffering 1 event')
    expect(within(table).getAllByRole('row').length).toBe(1 + 3)
    await user.click(screen.getByRole('button', { name: 'Resume' }))
    expect(within(table).getAllByRole('row').length).toBe(1 + 4)

    // late events: banner adds up, dismiss works, queries are invalidated
    act(() => ws.frame({ type: 'rollup_delta', day: '2026-12-05', counts: { signup: 2 } }))
    act(() => ws.frame({ type: 'rollup_delta', day: '2026-12-05', counts: { $page: 1 } }))
    expect(screen.getByTestId('late-notice').textContent).toContain('3 late events added to Dec 5')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['query', 'prj_a'] })
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByTestId('late-notice')).toBeNull()

    // an unknown frame changes nothing
    act(() => ws.frame({ type: 'future_thing' }))
    expect(within(table).getAllByRole('row').length).toBe(1 + 4)
  })
})

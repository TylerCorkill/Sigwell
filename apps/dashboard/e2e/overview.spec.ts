import AxeBuilder from '@axe-core/playwright'
import { clerk, setupClerkTestingToken } from '@clerk/testing/playwright'
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import { freezeClockForVisual, now, stubApi } from './fixtures'

// Needs a Clerk DEVELOPMENT instance: see apps/dashboard/README.md ("E2E tests"). The Query Worker
// is not needed: /api/** (event names, POST /api/query) and the /api/live WebSocket are stubbed.

async function signIn(page: Page) {
  await setupClerkTestingToken({ page })
  await page.goto('/sign-in')
  await clerk.loaded({ page })
  await clerk.signIn({
    page,
    signInParams: { strategy: 'email_code', identifier: 'e2e+clerk_test@example.com' },
  })
}

const send = (ws: WebSocketRoute, f: Record<string, unknown>) =>
  ws.send(JSON.stringify({ v: 1, ...f }))

const DAY = 86_400
const BUCKET: Record<string, number> = { hour: 3600, day: DAY, week: 7 * DAY }
const PER_BUCKET: Record<string, number> = { $page: 10, signed_up: 20, plan_upgraded: 30 }
const floor = (t: number, size: number, offset = 0) => t - ((((t - offset) % size) + size) % size)

interface QuerySpec {
  events: string[]
  aggregation: string
  breakdown: string
  interval: 'hour' | 'day' | 'week'
  range: { lastDays: number }
}

/** An InsightsResult (T18 shape) for the stub: zero-filled buckets from the range start to now. */
function resultFor(spec: QuerySpec) {
  const nowSec = Math.floor(now() / 1000)
  const size = BUCKET[spec.interval]!
  const offset = spec.interval === 'week' ? 4 * DAY : 0
  const startSec =
    spec.range.lastDays === 0 ? floor(nowSec, DAY) : nowSec - spec.range.lastDays * DAY
  const timestamps: number[] = []
  for (let t = floor(startSec, size, offset); t <= nowSec; t += size) timestamps.push(t)
  const series =
    spec.breakdown === 'country'
      ? ['US', 'DE', 'FR', 'GB', 'JP', 'BR', 'IN', 'Other'].map((label, i) => ({
          label,
          data: timestamps.map(() => 10 - i),
        }))
      : spec.events.map((e) => ({
          label: e,
          data: timestamps.map(() =>
            spec.aggregation === 'unique_users' ? 7 : (PER_BUCKET[e] ?? 5),
          ),
        }))
  return {
    ok: true,
    timestamps,
    series,
    meta: {
      engine: 'ae',
      sampled: false,
      latencyMs: 42,
      cached: false,
      rowsRead: 1,
      sql: 'select 1',
    },
  }
}

async function stubOverview(page: Page, names: string[]) {
  const queries: QuerySpec[] = []
  await page.route('**/api/projects/prj_a/event-names', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, events: names }),
    }),
  )
  await page.route('**/api/query*', async (route) => {
    const spec = route.request().postDataJSON() as QuerySpec
    queries.push(spec)
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(resultFor(spec)),
    })
  })
  return queries
}

function evt(id: string, event: string, ageMs: number) {
  const received = new Date(now() - ageMs).toISOString()
  return {
    messageId: id,
    event,
    timestamp: received,
    receivedAt: received,
    who: 'anon:a3f1c9e2',
    country: 'US',
    os: 'macOS',
  }
}

test('overview: tiles, legend, arriving now, test ids, unknown frame, axe, snapshot', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1400 })
  await stubApi(page)
  const queries = await stubOverview(page, ['signed_up', '$page', 'plan_upgraded', '$identify'])

  let socket: WebSocketRoute | undefined
  await page.routeWebSocket('**/api/live**', (ws) => {
    socket = ws
    const serverSec = Math.floor(now() / 1000)
    const buckets: [number, number][] = []
    for (let b = Math.floor((serverSec - 900) / 10) * 10; b < serverSec - 10; b += 10) {
      buckets.push([b, 40])
    }
    send(ws, {
      type: 'hello',
      projectId: 'prj_a',
      serverTime: new Date(now()).toISOString(),
      backfill: { channel: 'all:10s', buckets },
    })
  })

  await signIn(page)
  await freezeClockForVisual(page)
  await page.goto('/p/prj_a/overview')
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()
  await expect(page.getByText('Acme · all times UTC')).toBeVisible()

  // live tile: connecting -> connected after the hello, 4.00 events/s from the backfill
  const live = page.getByTestId('live-tile')
  await expect(live).toHaveAttribute('data-state', 'connected')
  await expect(live.getByText('4.00')).toBeVisible()
  await expect(live.getByText('LIVE')).toBeVisible()
  await expect.poll(() => socket !== undefined).toBe(true)

  // AE tiles (30d default): 31 buckets x 10 = 310 page views
  const tiles = page.getByRole('region', { name: 'Key numbers' })
  await expect(tiles.getByText('310', { exact: true })).toBeVisible()
  await expect(tiles.getByText('620', { exact: true })).toBeVisible()
  await expect(tiles.getByText('930', { exact: true })).toBeVisible()
  await expect(tiles.getByText('Daily visitors')).toBeVisible()
  expect(queries).toHaveLength(4)

  // trend card: legend names and the machine-readable today total (20 + 30 for the two custom events)
  const trend = page.getByTestId('trend-tile')
  await expect(trend).toHaveAttribute('data-today-total', String(20 + 30), { timeout: 10_000 })
  const legend = trend.getByRole('list', { name: 'Legend' })
  await expect(legend.getByRole('listitem')).toHaveText(['signed_up', 'plan_upgraded'])

  // ticks: the last-60 s counter changes within 500 ms of the frame
  const counter = page.getByTestId('live-counter-value')
  const before = await counter.textContent()
  send(socket!, {
    type: 'tick',
    channel: 'all:1s',
    t: Math.floor(now() / 1000),
    counts: { signed_up: 7 },
  })
  await expect(counter).not.toHaveText(before ?? '', { timeout: 500 })
  send(socket!, {
    type: 'tick',
    channel: 'all:1s',
    t: Math.floor(now() / 1000) + 1,
    counts: { signed_up: 2 },
  })

  // arriving now: rows within 2 s of the frame
  send(socket!, {
    type: 'events',
    channel: 'stream',
    events: [evt('a', 'signed_up', 300), evt('b', 'plan_upgraded', 900)],
    dropped: 0,
  })
  const rows = page.getByTestId('arriving-row')
  await expect(rows).toHaveCount(2, { timeout: 2000 })
  await expect(rows.first()).toContainText('signed_up')
  await expect(rows.first()).toContainText('anon:a3f1c9e2 · US · macOS')

  // an unknown frame type changes nothing
  const counterNow = await counter.textContent()
  send(socket!, { type: 'future_thing' })
  await page.waitForTimeout(100)
  await expect(rows).toHaveCount(2)
  await expect(live).toHaveAttribute('data-state', 'connected')
  await expect(counter).toHaveText(counterNow ?? '')

  // closing the stubbed socket: the tile goes to disconnected
  await socket!.close()
  await expect(live).toHaveAttribute('data-state', 'disconnected')

  // range: ?range= is replaced, B (visitors) is not requested again
  const before4 = queries.length
  await page.getByRole('radio', { name: '7d' }).click()
  await expect(page).toHaveURL(/range=7d/)
  await expect(tiles.getByText('Page views, 7 days')).toBeVisible()
  expect(queries.length - before4).toBe(3)
  expect(queries.slice(before4).some((q) => q.aggregation === 'unique_users')).toBe(false)
  await page.getByRole('radio', { name: '30d' }).click()
  // Let the 30-day refetch settle: loading placeholders are greyed out and would fail contrast.
  await expect(tiles.getByText('Page views, 30 days')).toBeVisible()
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)

  const results = await new AxeBuilder({ page }).analyze()
  expect(
    results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
  ).toEqual([])

  // Baseline: generated and compared only in the pinned Playwright Docker image (`pnpm test:visual`),
  // so fonts and GPU emulation match across machines.
  if (process.env.DASHBOARD_VISUAL === '1') {
    await expect(page).toHaveScreenshot('overview.png', { maxDiffPixelRatio: 0.02, fullPage: true })
  }
})

test('overview: empty project and a failing event list', async ({ page }) => {
  await stubApi(page)
  await stubOverview(page, [])
  await page.routeWebSocket('**/api/live**', () => {})
  await signIn(page)
  await page.goto('/p/prj_a/overview')
  await expect(page.getByText('No events yet')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Get your write key' })).toHaveAttribute(
    'href',
    /\/p\/prj_a\/settings/,
  )
  await expect(page.getByTestId('live-tile')).toBeVisible()

  await page.route('**/api/projects/prj_a/event-names', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: false,
        error: { code: 'internal', message: 'names down', retryable: true },
      }),
    }),
  )
  await page.reload()
  await expect(page.getByText("Couldn't load this project's events")).toBeVisible()
  await expect(page.getByTestId('trend-tile')).toBeVisible()
})

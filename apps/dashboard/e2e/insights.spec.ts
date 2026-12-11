import AxeBuilder from '@axe-core/playwright'
import { clerk, setupClerkTestingToken } from '@clerk/testing/playwright'
import { expect, test, type Page, type Route } from '@playwright/test'
import { freezeClockForVisual, now, stubApi } from './fixtures'

// Needs a Clerk DEVELOPMENT instance: see apps/dashboard/README.md ("E2E tests"). The Query Worker
// is not needed: /api/** is stubbed (projects, event names and POST /api/query).

async function signIn(page: Page) {
  await setupClerkTestingToken({ page })
  await page.goto('/sign-in')
  await clerk.loaded({ page })
  await clerk.signIn({
    page,
    signInParams: { strategy: 'email_code', identifier: 'e2e+clerk_test@example.com' },
  })
}

interface Body {
  kind: 'insights'
  events: string[]
  aggregation: 'total' | 'unique_users'
  breakdown: string
  interval: string
  range: { lastDays: number }
}

const DAY = 86_400
const CODES = ['US', 'DE', 'FR', 'GB', 'IN', 'BR', 'JP', 'CA', 'AU', 'NL']

function timestamps(body: Body): number[] {
  const step = { minute: 60, hour: 3600, day: DAY, week: 7 * DAY }[body.interval]!
  const n = body.interval === 'week' ? 5 : 8
  const end = Math.floor(now() / 1000 / step) * step
  return Array.from({ length: n }, (_, i) => end - (n - 1 - i) * step)
}

/** InsightsResult for a request body. `sampled` shows the Sampled badge. */
function resultFor(body: Body, opts: { sampled?: boolean } = {}) {
  const ts = timestamps(body)
  const row = (seed: number) => ts.map((_, i) => (seed + 1) * 10 + i * 3)
  const series =
    body.breakdown === 'none'
      ? body.events.map((e, i) => ({ label: e, data: row(i) }))
      : [
          // top 10 + Other (11 series), the T18 fold
          ...CODES.map((c, i) => ({ label: c, data: row(10 - i) })),
          { label: 'Other', data: row(0) },
        ]
  return {
    timestamps: ts,
    series,
    meta: {
      engine: 'ae',
      sampled: opts.sampled ?? false,
      latencyMs: 87,
      cached: false,
      rowsRead: 42,
      sql: `SELECT /* e2e */ ${body.aggregation} FROM pulse_events`,
    },
  }
}

async function stubQuery(
  page: Page,
  handler: (body: Body, route: Route) => unknown | Promise<unknown>,
) {
  const bodies: Body[] = []
  await page.route('**/api/query?project=prj_a', async (route) => {
    const body = route.request().postDataJSON() as Body
    bodies.push(body)
    const out = await handler(body, route)
    if (out === undefined) return
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, ...(out as object) }),
    })
  })
  return bodies
}

async function stubEvents(page: Page) {
  await page.route('**/api/projects/prj_a/event-names', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, events: ['$page', 'signed_up', 'dashboard_viewed'] }),
    }),
  )
}

const params = (page: Page) => new URL(page.url()).searchParams

test('insights: defaults, every control, URL + request bodies, table, details, axe', async ({
  page,
}) => {
  await stubApi(page)
  await stubEvents(page)
  const bodies = await stubQuery(page, (b) => resultFor(b, { sampled: b.aggregation === 'total' }))
  await signIn(page)

  await page.goto('/p/prj_a/insights')
  await expect(page.getByRole('heading', { name: 'Total of signed_up', exact: true })).toBeVisible()
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).toEqual({
    kind: 'insights',
    events: ['signed_up'],
    aggregation: 'total',
    breakdown: 'none',
    interval: 'day',
    range: { lastDays: 30 },
  })
  await expect.poll(() => params(page).get('events')).toBe('signed_up')

  // footer: latency, cache, sampled, last refreshed
  const footer = page.getByTestId('query-footer')
  await expect(footer).toContainText('87 ms')
  await expect(footer).toContainText('Cache miss')
  await expect(footer).toContainText('Sampled')
  await expect(footer).toContainText(/Last refreshed \d\d:\d\d:\d\d UTC/)
  await expect(page.getByText('partial', { exact: true })).toBeVisible()

  // add an event, then the table shows both
  await page.getByRole('button', { name: /\+ Event/ }).click()
  await page.getByRole('combobox', { name: 'Add event' }).fill('dash')
  await page.getByRole('option', { name: 'dashboard_viewed' }).click()
  await expect.poll(() => params(page).get('events')).toBe('signed_up,dashboard_viewed')
  const table = page.getByRole('grid', {
    name: 'Total of signed_up, dashboard_viewed as a table',
  })
  await expect(table.getByRole('row')).toHaveCount(3)

  // measure, interval, range, chart
  await page.getByRole('radio', { name: 'Unique users' }).click()
  await expect.poll(() => params(page).get('measure')).toBe('unique_users')
  await expect(page.getByTestId('unique-note')).toBeVisible()
  await page.getByRole('radio', { name: 'Week' }).click()
  await expect.poll(() => params(page).get('interval')).toBe('week')
  await page.getByRole('radio', { name: '7d' }).click()
  await expect.poll(() => params(page).get('range')).toBe('7d')
  await expect.poll(() => params(page).get('interval')).toBeNull()
  expect(bodies.at(-1)).toMatchObject({
    aggregation: 'unique_users',
    interval: 'day',
    range: { lastDays: 7 },
  })
  await page.getByRole('radio', { name: 'Bar' }).click()
  await expect.poll(() => params(page).get('chart')).toBe('bar')

  // breakdown: first event only, 10 series + Other, share column
  await page.getByRole('radio', { name: 'Total' }).click()
  await page.getByRole('button', { name: /Breakdown/ }).click()
  await page.getByRole('option', { name: 'Country' }).click()
  await expect.poll(() => params(page).get('breakdown')).toBe('country')
  expect(bodies.at(-1)).toMatchObject({ events: ['signed_up'], breakdown: 'country' })
  await expect(page.getByTestId('breakdown-hint')).toContainText('Breaking down signed_up only.')
  const grid = page.getByRole('grid', { name: 'Total of signed_up by Country as a table' })
  await expect(grid.getByRole('row')).toHaveCount(12)
  await expect(grid.getByRole('row').last()).toContainText('Other')

  // table view, sorting keeps Other last
  await page.getByRole('radio', { name: 'Table' }).click()
  await expect.poll(() => params(page).get('chart')).toBe('table')
  await grid.getByRole('columnheader', { name: /Country/ }).click()
  await expect(grid.getByRole('row').last()).toContainText('Other')

  // details panel: spec + exact SQL
  await page.getByRole('button', { name: 'Show query and SQL' }).click()
  const details = page.getByTestId('query-details')
  await expect(details.locator('pre')).toContainText('"breakdown": "country"')
  await expect(details.locator('pre')).toContainText('SELECT /* e2e */ total FROM pulse_events')

  // the URL reproduces the chart in a new tab
  const url = page.url()
  const page2 = await page.context().newPage()
  // Routes are per page: the new tab needs its own stubs.
  await stubApi(page2)
  await stubEvents(page2)
  await stubQuery(page2, (b) => resultFor(b, { sampled: b.aggregation === 'total' }))
  await setupClerkTestingToken({ page: page2 })
  await page2.goto(url)
  await expect(page2.getByText('Total of signed_up by Country', { exact: true })).toBeVisible()

  const results = await new AxeBuilder({ page }).analyze()
  expect(
    results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
  ).toEqual([])
})

test('insights: invalid params are cleaned and fall back to defaults', async ({ page }) => {
  await stubApi(page)
  await stubEvents(page)
  const bodies = await stubQuery(page, (b) => resultFor(b))
  await signIn(page)
  await page.goto(
    '/p/prj_a/insights?events=signed_up&measure=p90&breakdown=property%3Aplan&interval=hour&chart=pie',
  )
  await expect(page.getByRole('heading', { name: 'Total of signed_up', exact: true })).toBeVisible()
  expect(bodies[0]).toMatchObject({ aggregation: 'total', breakdown: 'none', interval: 'day' })
  for (const k of ['measure', 'breakdown', 'interval', 'chart']) {
    await expect.poll(() => params(page).get(k)).toBeNull()
  }
})

test('insights: a 503 shows the busy message, keeps the previous chart, Retry refetches', async ({
  page,
}) => {
  await stubApi(page)
  await stubEvents(page)
  let failing = false
  const bodies = await stubQuery(page, async (b, route) => {
    if (b.aggregation === 'unique_users' && failing) {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: false,
          error: { code: 'unavailable', message: 'busy', retryable: true },
        }),
      })
      return undefined
    }
    return resultFor(b)
  })
  await signIn(page)
  await page.goto('/p/prj_a/insights?events=signed_up')
  await expect(page.getByRole('heading', { name: 'Total of signed_up', exact: true })).toBeVisible()
  failing = true
  await page.getByRole('radio', { name: 'Unique users' }).click()
  await expect(
    page.getByText('Analytics Engine is busy. Try again in a few seconds.'),
  ).toBeVisible()
  await expect(page.getByTestId('query-footer')).toBeVisible() // previous result kept
  failing = false
  const before = bodies.length
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect.poll(() => bodies.length).toBeGreaterThan(before)
  await expect(page.getByText('Analytics Engine is busy.')).toHaveCount(0)
})

// Visual baseline: generated and compared only in the pinned Playwright Docker image of T26 §7
// (fonts and GPU emulation must match), Chromium only. Run with `pnpm test:visual` (sets `DASHBOARD_VISUAL=1`).
test('insights: visual snapshot 1440x1500', async ({ page }) => {
  test.skip(process.env.DASHBOARD_VISUAL !== '1', 'run in the pinned Playwright Docker image only')
  await page.setViewportSize({ width: 1440, height: 1500 })
  await stubApi(page)
  await stubEvents(page)
  await stubQuery(page, (b) => resultFor(b))
  await signIn(page)
  await freezeClockForVisual(page)
  await page.goto('/p/prj_a/insights?events=signed_up&breakdown=country&chart=bar&range=7d')
  await expect(page.getByTestId('query-footer')).toBeVisible()
  await expect(page).toHaveScreenshot('insights.png', {
    fullPage: false,
    mask: [page.getByTestId('query-footer')],
  })
})

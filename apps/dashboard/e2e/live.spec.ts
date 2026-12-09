import AxeBuilder from '@axe-core/playwright'
import { clerk, setupClerkTestingToken } from '@clerk/testing/playwright'
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import { stubApi } from './fixtures'

// Needs a Clerk DEVELOPMENT instance: see apps/dashboard/README.md ("E2E tests"). The Query Worker
// is not needed: /api/** and the /api/live WebSocket are stubbed.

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

function makeEvents(prefix: string, n: number, event: (i: number) => string) {
  const now = Date.now()
  return Array.from({ length: n }, (_, i) => {
    const t = new Date(now - 300).toISOString()
    return {
      messageId: `${prefix}-${i}`,
      event: event(i),
      timestamp: new Date(now - 800).toISOString(),
      receivedAt: t,
      who: i % 2 ? `user:u${i}` : 'anon:a3f1c9e2',
      country: 'US',
      os: 'macOS',
      path: '/signup',
    }
  })
}

test('live page: stream, skipped note, banner, chips + hide, inspector, unknown frame, axe', async ({
  page,
}) => {
  await stubApi(page)
  await page.route('**/api/projects/prj_a/event-names', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, events: ['$page', 'signed_up', 'dashboard_viewed'] }),
    }),
  )

  let socket: WebSocketRoute | undefined
  await page.routeWebSocket('**/api/live**', (ws) => {
    socket = ws
    const serverSec = Math.floor(Date.now() / 1000)
    // 15 min of backfill: 10 events/s
    const buckets: [number, number][] = []
    for (let b = Math.floor((serverSec - 900) / 10) * 10; b < serverSec; b += 10) {
      buckets.push([b, 100])
    }
    send(ws, {
      type: 'hello',
      projectId: 'prj_a',
      serverTime: new Date().toISOString(),
      backfill: { channel: 'all:10s', buckets },
    })
  })

  await signIn(page)
  await page.goto('/p/prj_a/live')
  await expect(page.getByRole('heading', { name: 'Live events' })).toBeVisible()
  await expect(page.getByTestId('connection-pill')).toHaveText('Connected · protocol v1')
  await expect.poll(() => socket !== undefined).toBe(true)

  // backfill bars are drawn immediately, in the backfill colour
  await expect(page.locator('[data-testid="live-bars"] rect[data-live="0"]').first()).toBeVisible()

  // two frames, 150 events in total, 5 dropped by the server
  const first = makeEvents('a', 100, (i) => (i % 3 === 0 ? '$page' : 'signed_up'))
  const second = makeEvents('b', 50, () => 'dashboard_viewed')
  const sec = Math.floor(Date.now() / 1000)
  send(socket!, { type: 'events', channel: 'stream', events: first, dropped: 5 })
  send(socket!, { type: 'events', channel: 'stream', events: second, dropped: 0 })
  send(socket!, {
    type: 'tick',
    channel: 'all:1s',
    t: sec,
    counts: { $page: 34, signed_up: 66, dashboard_viewed: 50 },
  })
  const table = page.getByRole('grid', { name: 'Live event stream' })
  await expect(table.getByRole('row')).toHaveCount(1 + 150)
  await expect(page.getByTestId('stream-notes')).toHaveText(
    'Server skipped 5 events (more than 100 per second)',
  )

  // rollup_delta: banner adds up per day, dismiss works
  send(socket!, { type: 'rollup_delta', day: '2026-12-05', counts: { signed_up: 2 } })
  send(socket!, { type: 'rollup_delta', day: '2026-12-05', counts: { $page: 1 } })
  await expect(page.getByTestId('late-notice')).toContainText('3 late events added to Dec 5')
  await page.getByRole('button', { name: 'Dismiss' }).click()
  await expect(page.getByTestId('late-notice')).toBeHidden()

  // unknown frame types change nothing
  send(socket!, { type: 'future_thing', payload: 1 })
  await expect(table.getByRole('row')).toHaveCount(1 + 150)

  // chips: hide `$page` -> ?hide=, rows disappear, the 60 s counter is unchanged
  const counterBefore = await page.getByTestId('live-counter-60s').textContent()
  const group = page.getByRole('group', { name: 'Filter events' })
  await group.getByRole('button', { name: '$page' }).click()
  await expect(page).toHaveURL(/hide=/)
  await expect(group.getByRole('button', { name: '$page' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  await expect(table.getByRole('row')).toHaveCount(1 + 150 - 34)
  expect(await page.getByTestId('live-counter-60s').textContent()).toBe(counterBefore)
  socket = undefined
  await page.reload()
  await expect.poll(() => socket !== undefined).toBe(true)
  await expect(
    page.getByRole('group', { name: 'Filter events' }).getByRole('button', { name: '$page' }),
  ).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: 'Show all' }).click()
  await expect(page).not.toHaveURL(/hide=/)
  // the reload started a new page session: feed it rows again
  send(socket!, { type: 'events', channel: 'stream', events: first, dropped: 0 })
  await expect(table.getByRole('row')).toHaveCount(1 + 100)

  // inspector: select with the keyboard, Esc closes
  await table.getByRole('row').nth(1).focus()
  await page.keyboard.press('Enter')
  const inspector = page.getByRole('region', { name: 'Event inspector' })
  await expect(inspector).toBeVisible()
  await expect(inspector).toContainText('live frame (trimmed)')
  await page.keyboard.press('Escape')
  await expect(inspector).toBeHidden()

  const results = await new AxeBuilder({ page }).analyze()
  expect(
    results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
  ).toEqual([])
})

// T32: one real event all the way through: SDK page -> collector -> R2 + LiveDO -> /api/live ->
// Overview live tile, then the same events found in local R2 incoming/ with DuckDB.
// Needs a Clerk dev instance (see README). Local Miniflare only: Analytics Engine is a no-op here.
import { randomUUID } from 'node:crypto'
import { clerk } from '@clerk/testing/playwright'
import { expect, test } from '@playwright/test'
import {
  Duck,
  INGEST_URL,
  nearMidnightUtc,
  PROJECT_ID,
  sleep,
  waitForIncoming,
} from '../setup/lib.ts'

const PINGS = 5
const SPACING_MS = 3000
const LIMIT_MS = 2000

interface Frame {
  at: number
  msg: Record<string, unknown>
}

test('v0 pipeline: SDK -> collector -> live tile -> R2 incoming/', async ({
  browser,
}, testInfo) => {
  test.skip(
    nearMidnightUtc(),
    'started between 23:55 and 00:10 UTC: the incoming/dt= folder changes at midnight',
  )
  test.skip(
    process.env.E2E_NO_CLERK === '1',
    'no Clerk dev keys (CLERK_PUBLISHABLE_KEY / CLERK_SECRET_KEY): cannot sign in',
  )
  const writeKey = process.env.E2E_WRITE_KEY
  expect(writeKey, 'E2E_WRITE_KEY must be set').toBeTruthy()
  const email = process.env.E2E_CLERK_USER_EMAIL || 'e2e+clerk_test@example.com'
  const runId = randomUUID()

  const context = await browser.newContext()
  const dash = await context.newPage()

  // Step 1: sign in, open Overview, wait for the live tile to connect. Record every /api/live frame.
  const frames: Frame[] = []
  dash.on('websocket', (ws) => {
    if (!ws.url().includes('/api/live')) return
    ws.on('framereceived', (e) => {
      const at = Date.now()
      try {
        frames.push({ at, msg: JSON.parse(String(e.payload)) as Record<string, unknown> })
      } catch {
        // binary or non-JSON frame: ignore
      }
    })
  })
  await dash.goto('/')
  await clerk.signIn({ page: dash, signInParams: { strategy: 'email_code', identifier: email } })
  await dash.goto(`/p/${PROJECT_ID}/overview`)
  const tile = dash.locator('[data-testid="live-tile"]')
  await expect(tile).toHaveAttribute('data-state', 'connected', { timeout: 30_000 })
  await expect.poll(() => frames.some((f) => f.msg.type === 'hello')).toBe(true)

  // Step 2 + 3: five pings from the SDK page, 3 s apart; latency flush() -> tick -> DOM.
  const sdk = await context.newPage()
  const qs = new URLSearchParams({ key: writeKey!, host: INGEST_URL })
  await sdk.goto(`http://localhost:4173/sdk-page.html?${qs}`)
  await sdk.waitForFunction(
    () => (window as unknown as { pulseReady?: boolean }).pulseReady === true,
  )

  const counter = dash.locator('[data-testid="live-counter-value"]')
  const latencies: number[] = []
  for (let i = 0; i < PINGS; i++) {
    const before = (await counter.textContent()) ?? ''
    await sdk.evaluate(
      ({ runId, total }) => {
        const p = (window as unknown as { pulse: { track(n: string, p: object): void } }).pulse
        p.track('e2e_ping', { e2e_run_id: runId, e2e_run_total: total })
      },
      { runId, total: PINGS },
    )
    const response = sdk.waitForResponse((r) => r.url().includes('/v1/batch'))
    const t0 = Date.now()
    await sdk.evaluate(() =>
      (window as unknown as { pulse: { flush(): Promise<void> } }).pulse.flush(),
    )
    const res = await response
    expect(res.status()).toBe(200)
    expect(((await res.json()) as { accepted: number }).accepted).toBe(1)

    // first all:1s tick after t0 with e2e_ping >= 1 for a bucket second >= floor(t0/1000) - 1
    let t1 = 0
    const floorSec = Math.floor(t0 / 1000) - 1
    const deadline = t0 + 10_000
    while (Date.now() < deadline) {
      const hit = frames.find((f) => {
        const m = f.msg
        if (f.at < t0 || m.type !== 'tick' || m.channel !== 'all:1s') return false
        const counts = m.counts as Record<string, number>
        return (counts.e2e_ping ?? 0) >= 1 && Number(m.t) >= floorSec
      })
      if (hit) {
        t1 = hit.at
        break
      }
      await sleep(10)
    }
    expect(t1, `ping ${i + 1}: no tick with e2e_ping within 10 s`).toBeGreaterThan(0)
    latencies.push(t1 - t0)

    // the DOM followed within 500 ms of the tick
    const remaining = Math.max(1, 500 - (Date.now() - t1))
    await expect(counter).not.toHaveText(before, { timeout: remaining })
    if (i < PINGS - 1) await sleep(SPACING_MS)
  }
  console.log(`live latencies ms (local Miniflare): ${latencies.join(', ')}`)
  testInfo.annotations.push({ type: 'latencies-ms', description: latencies.join(', ') })
  for (const [i, l] of latencies.entries()) {
    expect(l, `ping ${i + 1} latency`).toBeLessThan(LIMIT_MS)
  }

  // Step 4: the same 5 events are in R2 incoming/ (read with DuckDB).
  const duck = await Duck.open()
  try {
    const n = await waitForIncoming(duck, testInfo.outputPath('incoming'), runId, PINGS)
    expect(n).toBe(PINGS)
  } finally {
    duck.close()
  }
  await context.close()
})

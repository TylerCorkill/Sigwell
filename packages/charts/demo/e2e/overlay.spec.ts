// T26: overlay O on the T24 / T25 demo sections (`?overlay=1`): hidden table, keyboard, legend, direct labels, CSV.
import { expect, test, type Page } from '@playwright/test'

async function open(page: Page, section: string, kind: 'line' | 'bars' = 'line') {
  await page.goto(`/?renderer=webgl2&overlay=1`)
  await page.locator(`#${kind}-${section}`).click()
  await expect(page.locator(`#${kind}-label`)).toHaveAttribute('data-status', 'ready', {
    timeout: 30_000,
  })
  await expect(page.locator(`#${kind}-chart [data-axes]`)).toBeVisible()
}

test('trend: hidden table has 30 rows + header, caption = ariaLabel, canvas describedby', async ({
  page,
}) => {
  await open(page, 'trend')
  const table = page.locator('#line-chart table')
  await expect(table.locator('caption')).toHaveText('Trend: two series over 30 days')
  await expect(table.locator('tbody tr')).toHaveCount(30)
  await expect(table.locator('thead th')).toHaveCount(3)
  const id = await table.getAttribute('id')
  await expect(page.locator('#line-chart canvas')).toHaveAttribute('aria-describedby', id!)
})

test('keyboard: Right x3 moves to index 3, Enter pins, Escape hides; live region mirrors the tooltip', async ({
  page,
}) => {
  await open(page, 'trend')
  const plot = page.locator('#line-chart [data-plot]')
  await plot.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  const tip = page.locator('#line-chart [data-tooltip]')
  await expect(tip).toBeVisible()
  const first = await page.locator('#line-chart table tbody tr').nth(3).locator('th').innerText()
  await expect(tip).toContainText(first)
  const live = page.locator('#line-chart [data-tooltip-live]')
  await expect(live).toHaveText((await tip.getAttribute('data-tooltip-text'))!)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(tip).toBeVisible() // pinned survives blur
  await plot.focus()
  await page.keyboard.press('Escape')
  await expect(tip).toHaveCount(0)
})

test('legend hides a series, the last visible one stays; direct labels for 2 series', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await open(page, 'trend')
  await expect(page.locator('#line-chart [data-direct-label]')).toHaveCount(2)
  await page.goto('/?renderer=webgl2&overlay=1')
  await page.locator('#bars-stacked').click()
  await expect(page.locator('#bars-label')).toHaveAttribute('data-status', 'ready', {
    timeout: 30_000,
  })
  const items = page.locator('#bars-chart [data-legend-item]')
  await expect(items).toHaveCount(3)
  const domainBefore = await page.evaluate(
    () => (window.__demo.layout('bars') as { y: { domain: number[] } }).y.domain[1],
  )
  await items.nth(2).click()
  await expect(items.nth(2)).toHaveAttribute('aria-pressed', 'false')
  await expect
    .poll(() =>
      page.evaluate(
        () => (window.__demo.layout('bars') as { y: { domain: number[] } }).y.domain[1],
      ),
    )
    .toBeLessThanOrEqual(domainBefore)
  await items.nth(1).click()
  await items.nth(0).click({ force: true }) // the last visible one: ignored
  await expect(items.nth(0)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#bars-chart table tbody tr').first().locator('td')).toHaveCount(4) // table keeps all 3 series + Total
})

test('bars: hover shows the bucket rows and a Total for stacked bars', async ({ page }) => {
  await open(page, 'stacked', 'bars')
  const plot = page.locator('#bars-chart [data-plot]')
  await plot.scrollIntoViewIfNeeded()
  const box = (await plot.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 4)
  const tip = page.locator('#bars-chart [data-tooltip]')
  await expect(tip).toBeVisible()
  await expect(tip).toContainText('Total')
})

test('left margin follows the label width', async ({ page }) => {
  await page.goto('/?renderer=webgl2&overlay=1')
  await page.locator('#line-trend').click()
  await expect(page.locator('#line-label')).toHaveAttribute('data-status', 'ready', {
    timeout: 30_000,
  })
  await expect
    .poll(() =>
      page.evaluate(() => (window.__demo.layout('line') as { plot: { x: number } }).plot.x),
    )
    .toBeLessThan(48) // "200", "150"... need less than the 48 px default
})

// stress last (software GL): 20 series x 130,000 points
test('stress: 1,000 table rows and a CSV with 130,001 lines', async ({ page, context }) => {
  test.setTimeout(420_000)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/?renderer=webgl2&overlay=1')
  // software GL keeps the main thread busy, so click through the DOM instead of waiting for actionability
  await page.evaluate(() => document.querySelector<HTMLElement>('#line-stress')!.click())
  await expect(page.locator('#line-label')).toHaveAttribute('data-status', 'ready', {
    timeout: 200_000,
  })
  const table = page.locator('#line-chart table')
  await expect(table.locator('tbody tr')).toHaveCount(1000, { timeout: 60_000 })
  await expect(table.locator('caption')).toHaveText(
    'Stress: 20 series x 130,000 points (showing 1,000 of 130,000 rows)',
  )
  // 'ready' is emitted before the first draw: with software GL the draws of 2.6M points then hold the main thread
  // for one to two minutes. Clicking before them queues the copy's status update behind them, past the expect
  // timeout, so wait until two frames have run (the evaluate itself waits for the main thread).
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  )
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('#line-chart [data-copy-csv]')!.click(),
  )
  await expect(page.locator('#line-chart [data-copy-status]')).toContainText('Copied', {
    timeout: 120_000,
  })
  const lines = await page.evaluate(
    async () => (await navigator.clipboard.readText()).split('\r\n').length,
  )
  expect(lines).toBe(130_001)
})

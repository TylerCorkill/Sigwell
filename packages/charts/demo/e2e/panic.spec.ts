// Runs against the `debug-panic` WASM build (playwright.config.ts: project `debug-panic`, port 5175).
import { expect, test } from '@playwright/test'
import { waitReady } from './helpers'

test('__debug_panic() reports once and every chart goes to status error', async ({ page }) => {
  await page.goto('/?renderer=webgl2')
  await waitReady(page)
  await page.waitForFunction(
    () => document.querySelector('#small-label')?.getAttribute('data-status') === 'ready',
  )

  await page.click('#panic')
  await page.waitForFunction(
    () => document.querySelector('#backend-label')?.getAttribute('data-status') === 'error',
  )

  const panics = await page.evaluate(() => window.__demo.panics)
  expect(panics).toHaveLength(1)
  expect(panics[0]!.message).toContain('debug panic')

  const last = await page.evaluate(() => ({
    main: window.__demo.statuses.filter((s) => s.chart === 'main').at(-1),
    small: window.__demo.statuses.filter((s) => s.chart === 'small').at(-1),
  }))
  expect(last.main).toMatchObject({ status: 'error', error: 'renderer crashed' })
  expect(last.small).toMatchObject({ status: 'error', error: 'renderer crashed' })
  await expect(page.locator('#backend-label')).toHaveText('error: renderer crashed')
})

import { expect, test } from '@playwright/test'
import { expectTestPattern, hasWebGpuAdapter, waitReady } from './helpers'

test.describe('?renderer= selects the backend', () => {
  test('webgl2 draws the test pattern', async ({ page }) => {
    await page.goto('/?renderer=webgl2')
    expect(await waitReady(page)).toBe('webgl2')
    await expect(page.locator('#backend-label')).toHaveText('backend: webgl2')
    const statuses = await page.evaluate(() =>
      window.__demo.statuses.filter((s) => s.chart === 'main'),
    )
    // StrictMode's dev double mount emits `loading` once per mount; collapse repeats.
    const seq = statuses.map((s) => `${s.status}/${s.backend}`).filter((v, i, a) => v !== a[i - 1])
    expect(seq).toEqual(['loading/null', 'ready/webgl2'])
    await expectTestPattern(page)
    await expect(page.locator('#chart-wrap canvas')).toHaveAttribute(
      'aria-label',
      'Renderer test pattern',
    )
    await expect(page.locator('#chart-wrap canvas')).toHaveAttribute('role', 'img')
  })

  test('webgpu draws the test pattern', async ({ page }) => {
    test.skip(!(await hasWebGpuAdapter(page)), 'no WebGPU adapter in this runner')
    await page.goto('/?renderer=webgpu')
    expect(await waitReady(page)).toBe('webgpu')
    await expect(page.locator('#backend-label')).toHaveText('backend: webgpu')
    await expectTestPattern(page)
  })

  test('none reports no-gpu and creates no canvas', async ({ page }) => {
    await page.goto('/?renderer=none')
    await page.waitForFunction(
      () => document.querySelector('#backend-label')?.getAttribute('data-status') === 'no-gpu',
    )
    const last = await page.evaluate(() =>
      window.__demo.statuses.filter((s) => s.chart === 'main').at(-1),
    )
    expect(last).toMatchObject({ status: 'no-gpu', backend: 'none' })
    await expect(page.locator('canvas')).toHaveCount(0)
    const counters = await page.evaluate(async () => (window.__demo.renderers.main ? 1 : 0))
    expect(counters).toBe(0)
  })

  test('a forced backend that fails does not fall back', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }))
    await page.goto('/?renderer=webgpu')
    await page.waitForFunction(
      () => document.querySelector('#backend-label')?.getAttribute('data-status') === 'no-gpu',
    )
    const last = await page.evaluate(() =>
      window.__demo.statuses.filter((s) => s.chart === 'main').at(-1),
    )
    expect(last).toMatchObject({ status: 'no-gpu', backend: 'none', error: 'webgpu-unavailable' })
  })
})

test('without navigator.gpu the chart comes up on WebGL2 on a new canvas, with no console errors', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'gpu', { value: undefined })
    const w = window as unknown as { __created: number }
    w.__created = 0
    const orig = document.createElement.bind(document)
    document.createElement = ((tag: string, o?: ElementCreationOptions) => {
      if (String(tag).toLowerCase() === 'canvas') w.__created++
      return orig(tag, o)
    }) as typeof document.createElement
  })
  await page.goto('/')
  expect(await waitReady(page)).toBe('webgl2')
  // 2 charts in the page: each makes a canvas for the webgpu attempt, then a fresh one for webgl2.
  await expect(page.locator('canvas')).toHaveCount(2)
  const created = await page.evaluate(() => (window as unknown as { __created: number }).__created)
  expect(created).toBeGreaterThan(2)
  await expectTestPattern(page)
  expect(errors).toEqual([])
})

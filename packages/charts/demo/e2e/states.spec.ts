// T26: chart card states on demo/states.html. Functional checks always run; the screenshot comparisons only run in
// the Playwright Docker image (`pnpm test:visual`, PW_VISUAL=1) so fonts and GPU emulation match across machines.
import { expect, test, type Page } from '@playwright/test'
import { hasWebGpuAdapter } from './helpers'

const CARDS = [
  'loading',
  'empty',
  'sampled',
  'open-period',
  'live-disconnected',
  'error',
  'webgl2',
  'no-gpu',
  'pinned-line',
  'pinned-stacked',
  'pinned-topn',
] as const

async function load(page: Page, renderer: string) {
  await page.goto(`/states.html?renderer=${renderer}`)
  await page.waitForFunction(() => document.body.dataset.ready === 'true', null, {
    timeout: 90_000,
  })
  await page.evaluate(() => document.fonts.ready)
}

test.describe('functional', () => {
  test('?renderer=none shows the visible table in every card, no canvas', async ({ page }) => {
    await load(page, 'none')
    await expect(page.locator('canvas')).toHaveCount(0)
    await expect(page.locator('[data-table-wrap="visible"]')).toHaveCount(CARDS.length)
    await expect(page.locator('[data-footer]').first()).toContainText('Shown as a table (no GPU)')
  })

  test('state texts, badges and footers', async ({ page }) => {
    await load(page, 'webgl2')
    const card = (id: string) => page.locator(`[data-card="${id}"]`)
    await expect(card('loading')).toContainText('Reading 12 of 30 files · 1.4 MB')
    await expect(card('loading').locator('[data-badge]')).toHaveText(['DuckDB-WASM'])
    await expect(card('empty')).toContainText('No export_clicked events in the last 30 days')
    await expect(card('empty').getByRole('button', { name: 'Widen to 90 days' })).toBeVisible()
    await expect(card('empty').locator('[data-badge]')).toHaveText(['no events'])
    await expect(card('sampled').locator('[data-badge]')).toHaveText(['sampled'])
    await expect(card('sampled')).toContainText('Sampled on 2 of 30 days')
    await expect(card('sampled').getByRole('button', { name: /Recount/ })).toHaveCount(0)
    await expect(card('open-period').locator('[data-badge]')).toHaveText(['partial'])
    await expect(card('live-disconnected')).toContainText(
      'Reconnecting in 4 s · 38 events buffered',
    )
    await expect(card('live-disconnected').locator('[data-badge]')).toHaveText(['DO'])
    await expect(card('error').getByRole('alert')).toHaveText(
      'Analytics Engine timed out after 10 s',
    )
    await expect(card('error').getByRole('button', { name: 'Retry' })).toBeVisible()
    await expect(card('webgl2').locator('[data-footer]')).toContainText('Drawn with WebGL2')
    await expect(card('open-period').locator('[data-direct-label]')).toHaveCount(2)
  })

  test('pinned tooltips', async ({ page }) => {
    await load(page, 'webgl2')
    for (const id of ['pinned-line', 'pinned-stacked', 'pinned-topn']) {
      await expect(page.locator(`[data-card="${id}"] [data-tooltip]`)).toBeVisible()
    }
    await expect(page.locator('[data-card="pinned-stacked"] [data-tooltip]')).toContainText('Total')
  })
})

// ---- visual snapshots (Docker only) ---------------------------------------------------------------

for (const backend of ['webgl2', 'webgpu'] as const) {
  test.describe(`snapshots, ${backend}`, () => {
    test.skip(
      process.env.PW_VISUAL !== '1',
      'visual snapshots only run in the Playwright Docker image (pnpm test:visual)',
    )
    test.beforeEach(async ({ page }) => {
      if (backend === 'webgpu') {
        test.skip(!(await hasWebGpuAdapter(page)), 'no WebGPU adapter in this runner')
      }
    })

    test('every card matches its snapshot', async ({ page }) => {
      await load(page, backend)
      for (const id of CARDS) {
        await expect(page.locator(`[data-card="${id}"]`)).toHaveScreenshot(`${id}-${backend}.png`, {
          maxDiffPixelRatio: 0.01,
          animations: 'disabled',
        })
      }
    })
  })
}

test('webgl2 and webgpu charts differ by at most 2 % of pixels', async ({ browser }) => {
  test.skip(
    process.env.PW_VISUAL !== '1',
    'visual comparison only runs in the Playwright Docker image',
  )
  const probe = await browser.newPage()
  const adapter = await hasWebGpuAdapter(probe)
  await probe.close()
  test.skip(!adapter, 'no WebGPU adapter in this runner')
  const shots: Record<string, Record<string, Buffer>> = {}
  for (const backend of ['webgl2', 'webgpu']) {
    const page = await browser.newPage()
    await load(page, backend)
    for (const id of CARDS) {
      if (id === 'no-gpu') continue
      ;(shots[id] ??= {})[backend] = await page
        .locator(`[data-card="${id}"] [data-overlay-chart]`)
        .screenshot({ animations: 'disabled' })
    }
    await page.close()
  }
  const page = await browser.newPage()
  for (const [id, pair] of Object.entries(shots)) {
    const ratio = await page.evaluate(
      async ({ a, b }) => {
        const decode = async (b64: string) => {
          const img = new Image()
          img.src = `data:image/png;base64,${b64}`
          await img.decode()
          const c = document.createElement('canvas')
          c.width = img.width
          c.height = img.height
          const g = c.getContext('2d')!
          g.drawImage(img, 0, 0)
          return g.getImageData(0, 0, img.width, img.height)
        }
        const [x, y] = await Promise.all([decode(a), decode(b)])
        if (x.width !== y.width || x.height !== y.height) return 1
        let diff = 0
        for (let i = 0; i < x.data.length; i += 4) {
          if (
            Math.abs(x.data[i]! - y.data[i]!) +
              Math.abs(x.data[i + 1]! - y.data[i + 1]!) +
              Math.abs(x.data[i + 2]! - y.data[i + 2]!) >
            48
          )
            diff++
        }
        return diff / (x.width * x.height)
      },
      { a: pair.webgl2!.toString('base64'), b: pair.webgpu!.toString('base64') },
    )
    expect(ratio, `${id}: webgl2 vs webgpu`).toBeLessThanOrEqual(0.02)
  }
})

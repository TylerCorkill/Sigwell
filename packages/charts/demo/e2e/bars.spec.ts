// T25: primitive R on the demo, for ?renderer=webgl2 and (when an adapter exists) ?renderer=webgpu.
// Needs the debug build (debug_draw_now / debug_read_pixel / debug_bench): playwright.config.ts serves pkg-debug.
import { expect, test, type Page } from '@playwright/test'
import { hasWebGpuAdapter } from './helpers'

// stress last: on software GL the benchmark leaves the GPU process busy for minutes
const SECTIONS = ['stacked', 'grouped', 'topn', 'thin', 'stress'] as const

function trackErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(String(e)))
  return errors
}

async function openSection(page: Page, name: string): Promise<void> {
  await page.locator(`#bars-${name}`).click()
  await expect(page.locator('#bars-label')).toHaveAttribute('data-section', name)
  await expect(page.locator('#bars-label')).toHaveAttribute('data-status', 'ready', {
    timeout: 20_000,
  })
}

for (const backend of ['webgl2', 'webgpu'] as const) {
  test.describe(`bars demo, ${backend}`, () => {
    test.beforeEach(async ({ page }) => {
      if (backend === 'webgpu') {
        test.skip(!(await hasWebGpuAdapter(page)), 'no WebGPU adapter in this runner')
      }
    })

    test('every section renders ready with no console errors', async ({ page }) => {
      test.setTimeout(480_000)
      const errors = trackErrors(page)
      await page.goto(`/?renderer=${backend}&bench=1`) // software GL: keep the benchmark short
      for (const name of SECTIONS) {
        await openSection(page, name)
        await expect(page.locator('#bars-label')).toHaveAttribute('data-backend', backend)
        if (name === 'stress') {
          await expect(page.locator('#bars-result')).toContainText('set_rects', {
            timeout: 300_000,
          })
          console.log(`[${backend}] bars stress: ${await page.locator('#bars-result').innerText()}`)
        }
      }
      expect(errors).toEqual([])
    })

    test('highlight toggle and category layout', async ({ page }) => {
      const errors = trackErrors(page)
      await page.goto(`/?renderer=${backend}`)
      await openSection(page, 'stacked')
      const frames = () => page.evaluate(() => window.__demo.framesDrawn('bars') ?? -1)
      const f0 = await frames()
      await page.locator('#bars-highlight').check()
      await expect.poll(frames).toBeGreaterThan(f0)
      await page.locator('#bars-highlight').uncheck()

      await openSection(page, 'topn')
      const layout = (await page.evaluate(() => window.__demo.layout('bars'))) as {
        y: { domain: number[]; ticks: Array<{ value: number; px: number; label?: string }> }
        plot: { y: number; h: number }
      }
      expect(layout.y.domain).toEqual([-0.5, 8.5]) // 8 countries + Other
      expect(layout.y.ticks.map((t) => t.label)).toEqual([
        'US',
        'DE',
        'GB',
        'FR',
        'IN',
        'BR',
        'JP',
        'CA',
        'Other',
      ])
      expect(layout.y.ticks[0]!.px).toBeLessThan(layout.y.ticks[8]!.px) // index 0 on top
      expect(errors).toEqual([])
    })
  })
}

test.describe('bar pixels (webgl2, debug_read_pixel)', () => {
  type Rgb = [number, number, number]
  const BG: Rgb = [250, 250, 248]
  const ORANGE: Rgb = [0xf4, 0x72, 0x30]
  const GREEN: Rgb = [0x00, 0xb8, 0x94]
  const near = (a: number[], b: Rgb, tol: number) =>
    a.slice(0, 3).every((v, i) => Math.abs(v - b[i]!) <= tol)

  interface Rects {
    x0: number[]
    x1: number[]
    y0: number[]
    y1: number[]
    color: number[]
    series: number[]
    keys: string[]
  }

  /** 100 x 100 chart, no margins, dpr 1 (the ticket's setup). `spec` overrides the default 0..10 linear axes. */
  async function pixelsOf(
    page: Page,
    rects: Rects,
    spec: Record<string, unknown>,
    at: Array<[number, number]>,
    highlight?: number,
  ): Promise<number[][]> {
    await page.goto('/?renderer=webgl2')
    await page.waitForFunction(() => typeof window.__demo?.showBars === 'function')
    await page.evaluate(
      ([rects, spec]) => {
        window.__demo.showBars!(
          {
            kind: 'bar',
            x: { type: 'linear', min: 0, max: 10 },
            y: { type: 'linear', min: 0, max: 10 },
            margins: { top: 0, right: 0, bottom: 0, left: 0 },
            ariaLabel: 'pixel test',
            ...spec,
          } as never,
          {
            shape: 'rects',
            x0: Float64Array.from(rects.x0),
            x1: Float64Array.from(rects.x1),
            y0: Float32Array.from(rects.y0),
            y1: Float32Array.from(rects.y1),
            color: Uint32Array.from(rects.color),
            series: Uint16Array.from(rects.series),
            keys: rects.keys,
          },
          100,
          100,
        )
      },
      [rects, spec] as const,
    )
    await expect(page.locator('#bars-label')).toHaveAttribute('data-status', 'ready')
    return page.evaluate(
      ([at, highlight]) => {
        const r = window.__demo.renderers.bars!
        if (highlight !== undefined) r.set_highlight(highlight)
        r.debug_draw_now!()
        return at.map(([px, py]) => Array.from(r.debug_read_pixel!(px, py)))
      },
      [at, highlight] as const,
    )
  }

  const one: Rects = {
    x0: [2],
    x1: [4],
    y0: [0],
    y1: [5],
    color: [0xf47230ff],
    series: [0],
    keys: ['a'],
  }

  test('one rect: colour inside, background outside, snapped edges', async ({ page }) => {
    const p = await pixelsOf(page, one, {}, [
      [30, 75],
      [30, 25],
      [50, 75],
      [20, 75],
      [19, 75],
      [39, 75],
      [40, 75],
    ])
    expect(near(p[0]!, ORANGE, 2), `inside ${p[0]}`).toBe(true)
    expect(near(p[1]!, BG, 2), `above ${p[1]}`).toBe(true)
    expect(near(p[2]!, BG, 2), `right ${p[2]}`).toBe(true)
    expect(near(p[3]!, ORANGE, 2), `x=20 ${p[3]}`).toBe(true)
    expect(near(p[4]!, BG, 2), `x=19 ${p[4]}`).toBe(true)
    expect(near(p[5]!, ORANGE, 2), `x=39 ${p[5]}`).toBe(true)
    expect(near(p[6]!, BG, 2), `x=40 ${p[6]}`).toBe(true)
  })

  test('1 px minimum: 90 bars with gap 0.95 over 100 px', async ({ page }) => {
    const n = 90
    const rects: Rects = {
      x0: Array.from({ length: n }, (_, i) => i + 0.475),
      x1: Array.from({ length: n }, (_, i) => i + 0.525),
      y0: Array(n).fill(0),
      y1: Array(n).fill(5),
      color: Array(n).fill(0xf47230ff),
      series: Array(n).fill(0),
      keys: ['a'],
    }
    const centres = [3, 40, 87].map((i) => Math.floor(((i + 0.5) * 100) / 90))
    const p = await pixelsOf(
      page,
      rects,
      { x: { type: 'linear', min: 0, max: 90 } },
      centres.map((x) => [x, 75]),
    )
    p.forEach((px, i) => expect(near(px, ORANGE, 2), `bar at x=${centres[i]}: ${px}`).toBe(true))
  })

  test('1 px minimum height: a tiny value stays visible, growing from y0', async ({ page }) => {
    const rects: Rects = { ...one, y0: [0], y1: [0.01] }
    const p = await pixelsOf(page, rects, {}, [
      [30, 99],
      [30, 98],
    ])
    expect(near(p[0]!, ORANGE, 2), `bottom row ${p[0]}`).toBe(true)
    expect(near(p[1]!, BG, 2), `row above ${p[1]}`).toBe(true)
  })

  test('highlight: the others dim to 0.25, clearing restores them', async ({ page }) => {
    const two: Rects = {
      x0: [2, 6],
      x1: [4, 8],
      y0: [0, 0],
      y1: [5, 5],
      color: [0xf47230ff, 0x00b894ff],
      series: [0, 1],
      keys: ['a', 'b'],
    }
    const dim = [244, 114, 48].map((c, i) => Math.round(0.25 * c + 0.75 * BG[i]!)) as Rgb
    const p = await pixelsOf(
      page,
      two,
      {},
      [
        [30, 75],
        [70, 75],
      ],
      1,
    )
    expect(near(p[0]!, dim, 3), `dimmed ${p[0]}`).toBe(true)
    expect(near(p[1]!, GREEN, 2), `highlighted ${p[1]}`).toBe(true)
    const cleared = await page.evaluate(() => {
      const r = window.__demo.renderers.bars!
      r.set_highlight(-1)
      r.debug_draw_now!()
      return [Array.from(r.debug_read_pixel!(30, 75)), Array.from(r.debug_read_pixel!(70, 75))]
    })
    expect(near(cleared[0]!, ORANGE, 2)).toBe(true)
    expect(near(cleared[1]!, GREEN, 2)).toBe(true)
  })

  test('horizontal top-N: y category axis, index 0 on top', async ({ page }) => {
    const rects: Rects = {
      x0: [0, 0, 0],
      x1: [10, 5, 2],
      y0: [-0.4, 0.6, 1.6],
      y1: [0.4, 1.4, 2.4],
      color: [0xf47230ff, 0x00b894ff, 0x9c9c9cff],
      series: [0, 1, 2],
      keys: ['US', 'DE', 'Other'],
    }
    const p = await pixelsOf(
      page,
      rects,
      {
        y: { type: 'category' },
        x: { type: 'linear', min: 0, max: 10 },
        categories: ['US', 'DE', 'Other'],
      },
      [
        [50, 17],
        [75, 50],
        [40, 50],
        [15, 83],
      ],
    )
    expect(near(p[0]!, ORANGE, 2), `category 0 ${p[0]}`).toBe(true)
    expect(near(p[1]!, BG, 2), `past category 1 ${p[1]}`).toBe(true)
    expect(near(p[2]!, GREEN, 2), `category 1 ${p[2]}`).toBe(true)
    expect(near(p[3]!, [0x9c, 0x9c, 0x9c], 2), `category 2 ${p[3]}`).toBe(true)
  })

  test('scissor: nothing is drawn into the margins', async ({ page }) => {
    // Margins of 20 px; the rect runs past the plot's x domain and must stop at the plot edge.
    const wide: Rects = { ...one, x0: [-5], x1: [15] }
    const p = await pixelsOf(
      page,
      wide,
      { margins: { top: 20, right: 20, bottom: 20, left: 20 } },
      [
        [30, 70],
        [10, 70],
        [90, 70],
      ],
    )
    expect(near(p[0]!, ORANGE, 2), `inside ${p[0]}`).toBe(true)
    expect(near(p[1]!, BG, 2), `left margin ${p[1]}`).toBe(true)
    expect(near(p[2]!, BG, 2), `right margin ${p[2]}`).toBe(true)
  })
})

test('WebGL context loss and restore redraws the same stacked bars', async ({ page }) => {
  const errors = trackErrors(page)
  await page.goto('/?renderer=webgl2')
  await openSection(page, 'stacked')
  const chart = page.locator('#bars-chart')
  await page.waitForTimeout(300)
  const before = await chart.screenshot()
  await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('#bars-chart canvas')!
    const ext = c.getContext('webgl2')!.getExtension('WEBGL_lose_context')!
    ;(window as unknown as { __ext: WEBGL_lose_context }).__ext = ext
    ext.loseContext()
  })
  await page.waitForTimeout(200)
  await page.evaluate(() =>
    (window as unknown as { __ext: WEBGL_lose_context }).__ext.restoreContext(),
  )
  await page.waitForTimeout(700)
  const after = await chart.screenshot()
  expect(after.equals(before)).toBe(true)
  expect(errors).toEqual([])
})

// T24: primitive L on the demo, for ?renderer=webgl2 and (when an adapter exists) ?renderer=webgpu.
// Needs the debug build (debug_draw_now / debug_read_pixel / debug_bench): playwright.config.ts serves pkg-debug.
import { expect, test, type Page } from '@playwright/test'
import { hasWebGpuAdapter } from './helpers'

// stress last: on software GL the benchmark leaves the GPU process busy for minutes
const SECTIONS = ['trend', 'area', 'gaps', 'open', 'log', 'stress'] as const

function trackErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(String(e)))
  return errors
}

async function openSection(page: Page, name: string): Promise<void> {
  await page.locator(`#line-${name}`).click()
  await expect(page.locator('#line-label')).toHaveAttribute('data-section', name)
  await expect(page.locator('#line-label')).toHaveAttribute('data-status', 'ready', {
    timeout: 20_000,
  })
}

for (const backend of ['webgl2', 'webgpu'] as const) {
  test.describe(`line demo, ${backend}`, () => {
    test.beforeEach(async ({ page }) => {
      if (backend === 'webgpu') {
        test.skip(!(await hasWebGpuAdapter(page)), 'no WebGPU adapter in this runner')
      }
    })

    test('every section renders ready with no console errors', async ({ page }) => {
      test.setTimeout(480_000) // software GL / WebGPU: the stress section alone takes a while
      const errors = trackErrors(page)
      await page.goto(`/?renderer=${backend}&bench=1`) // software GL: keep the benchmark short
      for (const name of SECTIONS) {
        await openSection(page, name)
        await expect(page.locator('#line-label')).toHaveAttribute('data-backend', backend)
        if (name === 'stress') {
          // set_columns time, bench result and the append byte count are shown (not asserted against the budget in CI)
          await expect(page.locator('#line-result')).toContainText('set_columns', {
            timeout: 300_000,
          })
          const text = await page.locator('#line-result').innerText()
          console.log(`[${backend}] stress: ${text}`)
          // one append of 20 series x 1 point uploads 160 bytes, not the whole buffers
          expect(text).toContain('160 bytes')
        }
      }
      expect(errors).toEqual([])
    })

    test('live sparkline appends, then goes idle when toggled off', async ({ page }) => {
      const errors = trackErrors(page)
      await page.goto(`/?renderer=${backend}`)
      await openSection(page, 'area')
      const frames = () => page.evaluate(() => window.__demo.framesDrawn('line') ?? -1)

      await page.locator('#line-live').check()
      const f0 = await frames()
      await page.waitForTimeout(2500)
      expect(await frames()).toBeGreaterThan(f0) // about one draw per appended point

      await page.locator('#line-live').uncheck()
      await page.waitForTimeout(300)
      const idle = await frames()
      await page.waitForTimeout(1500)
      expect(await frames()).toBe(idle) // render-on-demand: nothing draws while idle
      expect(errors).toEqual([])
    })

    test('layout reports the data domains', async ({ page }) => {
      await page.goto(`/?renderer=${backend}`)
      await openSection(page, 'trend')
      const layout = (await page.evaluate(() => window.__demo.layout('line'))) as {
        x: { domain: [number, number] }
        y: { domain: [number, number] }
      }
      expect(layout.x.domain[1]).toBeGreaterThan(layout.x.domain[0])
      expect(layout.y.domain[0]).toBe(0) // y starts at 0 (prototype behaviour)
      expect(layout.y.domain[1]).toBeGreaterThan(100)
    })
  })
}

test.describe('line pixels (webgl2, debug_read_pixel)', () => {
  type Rgb = [number, number, number]
  const BG: Rgb = [250, 250, 248]
  const RED: Rgb = [0xec, 0x46, 0x47]
  const near = (a: number[], b: Rgb, tol: number) =>
    a.slice(0, 3).every((v, i) => Math.abs(v - b[i]!) <= tol)

  /** 100 x 100 chart, no margins, dpr 1, linear 0..1 on both axes, line width 2 (the ticket's setup). */
  async function pixelsOf(
    page: Page,
    kind: 'line' | 'area',
    x: number[],
    y: number[],
    color: number,
    extra: Record<string, unknown>,
    at: Array<[number, number]>,
  ): Promise<number[][]> {
    await page.goto('/?renderer=webgl2')
    await page.waitForFunction(() => typeof window.__demo?.showLine === 'function')
    await page.evaluate(
      ([kind, x, y, color, extra]) => {
        window.__demo.showLine!(
          {
            kind,
            x: { type: 'linear', min: 0, max: 1 },
            y: { type: 'linear', min: 0, max: 1 },
            margins: { top: 0, right: 0, bottom: 0, left: 0 },
            lineWidth: 2,
            ariaLabel: 'pixel test',
            ...extra,
          },
          {
            shape: 'columns',
            x: Float64Array.from(x),
            y: [Float32Array.from(y)],
            keys: ['a'],
            colors: Uint32Array.of(color),
          },
          100,
          100,
        )
      },
      [kind, x, y, color, extra] as const,
    )
    await expect(page.locator('#line-label')).toHaveAttribute('data-status', 'ready')
    return page.evaluate((at) => {
      const r = window.__demo.renderers.line!
      r.debug_draw_now!()
      return at.map(([px, py]) => Array.from(r.debug_read_pixel!(px, py)))
    }, at)
  }

  test('line: colour on the line, background above it', async ({ page }) => {
    const [on, off] = await pixelsOf(page, 'line', [0, 1], [0.5, 0.5], 0xec4647ff, {}, [
      [50, 50],
      [50, 40],
    ])
    expect(near(on!, RED, 2), `on ${on}`).toBe(true)
    expect(near(off!, BG, 2), `off ${off}`).toBe(true)
  })

  test('area: 0.12 alpha fill below the line, nothing above', async ({ page }) => {
    const [fill, above] = await pixelsOf(page, 'area', [0, 1], [0.5, 0.5], 0x257de0ff, {}, [
      [50, 75],
      [50, 25],
    ])
    const expected = [37, 125, 224].map((c, i) => Math.round(0.12 * c + 0.88 * BG[i]!)) as Rgb
    expect(near(fill!, expected, 3), `fill ${fill}`).toBe(true)
    expect(near(above!, BG, 2), `above ${above}`).toBe(true)
  })

  test('gap: segments next to the gap draw, nothing inside it', async ({ page }) => {
    const [left, right, mid] = await pixelsOf(
      page,
      'line',
      [0, 0.2, 0.4, 0.6, 0.8, 1],
      [0.5, 0.5, NaN, NaN, 0.5, 0.5],
      0xec4647ff,
      {},
      [
        [10, 50],
        [90, 50],
        [50, 50],
      ],
    )
    expect(near(left!, RED, 2), `left ${left}`).toBe(true)
    expect(near(right!, RED, 2), `right ${right}`).toBe(true)
    expect(near(mid!, BG, 2), `mid ${mid}`).toBe(true)
  })

  test('dash: 4 px on, 4 px off by canvas x', async ({ page }) => {
    const [a, b, c] = await pixelsOf(
      page,
      'line',
      [0, 1],
      [0.5, 0.5],
      0xec4647ff,
      { dashFromX: 0 },
      [
        [1, 50],
        [5, 50],
        [9, 50],
      ],
    )
    expect(near(a!, RED, 2), `x=1 ${a}`).toBe(true)
    expect(near(b!, BG, 2), `x=5 ${b}`).toBe(true)
    expect(near(c!, RED, 2), `x=9 ${c}`).toBe(true)
  })

  test('scissor: nothing is drawn into the margins', async ({ page }) => {
    // Margins of 20 px: the line runs to the plot edge and must stop there.
    const [inside, margin] = await pixelsOf(
      page,
      'line',
      [0, 1],
      [0.5, 0.5],
      0xec4647ff,
      { margins: { top: 20, right: 20, bottom: 20, left: 20 } },
      [
        [30, 50],
        [10, 50],
      ],
    )
    expect(near(inside!, RED, 2), `inside ${inside}`).toBe(true)
    expect(near(margin!, BG, 2), `margin ${margin}`).toBe(true)
  })
})

test('WebGL context loss and restore redraws the same Trend picture', async ({ page }) => {
  const errors = trackErrors(page)
  await page.goto('/?renderer=webgl2')
  await openSection(page, 'trend')
  const chart = page.locator('#line-chart')
  await page.waitForTimeout(300)
  const before = await chart.screenshot()
  const frames = () => page.evaluate(() => window.__demo.framesDrawn('line') ?? -1)
  await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('#line-chart canvas')!
    const ext = c.getContext('webgl2')!.getExtension('WEBGL_lose_context')!
    ;(window as unknown as { __ext: WEBGL_lose_context }).__ext = ext
    ext.loseContext()
  })
  await page.waitForTimeout(200)
  await page.evaluate(() =>
    (window as unknown as { __ext: WEBGL_lose_context }).__ext.restoreContext(),
  )
  await expect.poll(frames).toBeGreaterThanOrEqual(0)
  await page.waitForTimeout(500)
  const after = await chart.screenshot()
  expect(after.equals(before)).toBe(true)
  expect(errors).toEqual([])
})

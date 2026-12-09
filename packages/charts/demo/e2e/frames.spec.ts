import { expect, test } from '@playwright/test'
import { expectTestPattern, waitReady } from './helpers'

test('render on demand: 2 s idle draws nothing; a resize burst draws at most once per frame', async ({
  page,
}) => {
  await page.goto('/?renderer=webgl2')
  await waitReady(page)
  await page.waitForTimeout(300)
  const before = await page.evaluate(() => window.__demo.framesDrawn('main'))
  expect(before).toBeGreaterThanOrEqual(1)

  await page.waitForTimeout(2000)
  expect(await page.evaluate(() => window.__demo.framesDrawn('main'))).toBe(before)

  // 20 width changes inside one task: one animation frame, so at most 1 extra draw (2 with RO timing).
  await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('#chart-wrap')!
    for (let i = 0; i < 20; i++) el.style.width = `${400 + i * 4}px`
  })
  await page.waitForTimeout(500)
  const after = await page.evaluate(() => window.__demo.framesDrawn('main'))
  expect(after! - before!).toBeGreaterThanOrEqual(1)
  expect(after! - before!).toBeLessThanOrEqual(2)

  // and idle again afterwards
  await page.waitForTimeout(1000)
  expect(await page.evaluate(() => window.__demo.framesDrawn('main'))).toBe(after)
})

test('layout() reports plot rect and ticks in CSS px', async ({ page }) => {
  await page.goto('/?renderer=webgl2')
  await waitReady(page)
  const layout = (await page.evaluate(() => window.__demo.layout('main'))) as {
    plot: { x: number; y: number; w: number; h: number }
    x: { domain: number[]; ticks: Array<{ value: number; px: number }> }
    y: { domain: number[]; ticks: Array<{ value: number; px: number }> }
  }
  expect(layout.plot).toEqual({ x: 48, y: 8, w: 424, h: 228 })
  expect(layout.y.domain).toEqual([0, 1])
  expect(layout.x.ticks).toEqual([{ value: 0, px: 48 }]) // time axis, no data: one tick at 0 ms
  expect(layout.y.ticks[0]).toEqual({ value: 0, px: 236 }) // y grows downward
  expect(layout.y.ticks.at(-1)).toEqual({ value: 1, px: 8 })
})

test('WebGL context loss and restore redraws the test pattern without reload', async ({ page }) => {
  await page.goto('/?renderer=webgl2')
  await waitReady(page)
  await expectTestPattern(page)

  await page.click('#lose')
  await page.waitForTimeout(300)
  await page.click('#restore')
  await page.waitForTimeout(500)

  await expectTestPattern(page)
  // status stayed ready throughout
  const statuses = await page.evaluate(() =>
    window.__demo.statuses.filter((s) => s.chart === 'main'),
  )
  expect(statuses.map((s) => s.status)).not.toContain('no-gpu')
  expect(statuses.at(-1)?.status).toBe('ready')
})

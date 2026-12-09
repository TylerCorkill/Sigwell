import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@analytics/charts', () => ({ loadCharts: vi.fn(), setPanicReporter: vi.fn() }))
vi.mock('../observability', () => ({ reportChartsPanics: vi.fn() }))

const { wireChartsPanics, __resetForTests } = await import('./chartsObservability')

beforeEach(() => __resetForTests())

describe('wireChartsPanics', () => {
  it('loads once and reports once however many times it is called', async () => {
    const loadCharts = vi.fn(async () => ({}))
    const reportChartsPanics = vi.fn()
    const setPanicReporter = vi.fn()
    const deps = { loadCharts, reportChartsPanics, setPanicReporter }
    await Promise.all([wireChartsPanics(deps), wireChartsPanics(deps), wireChartsPanics(deps)])
    await wireChartsPanics(deps)
    expect(loadCharts).toHaveBeenCalledTimes(1)
    expect(reportChartsPanics).toHaveBeenCalledTimes(1)
    expect(reportChartsPanics).toHaveBeenCalledWith(setPanicReporter)
  })

  it('does not throw when loadCharts rejects and retries on the next call', async () => {
    const loadCharts = vi.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValue({})
    const reportChartsPanics = vi.fn()
    const deps = { loadCharts, reportChartsPanics, setPanicReporter: vi.fn() }
    await expect(wireChartsPanics(deps)).resolves.toBeUndefined()
    expect(reportChartsPanics).not.toHaveBeenCalled()
    await wireChartsPanics(deps)
    expect(loadCharts).toHaveBeenCalledTimes(2)
    expect(reportChartsPanics).toHaveBeenCalledTimes(1)
  })
})

import { loadCharts, setPanicReporter } from '@analytics/charts'
import { reportChartsPanics } from '../observability'

export interface ChartsObservabilityDeps {
  loadCharts: () => Promise<unknown>
  setPanicReporter: (cb: (e: { message: string; location?: string }) => void) => void
  reportChartsPanics: (
    setPanicReporter: (cb: (e: { message: string; location?: string }) => void) => void,
  ) => void
}

const defaultDeps: ChartsObservabilityDeps = { loadCharts, setPanicReporter, reportChartsPanics }

let wired: Promise<void> | null = null

/**
 * Wires charts panics to Sentry once per page load, after the WASM is loaded. `loadCharts` returns
 * the one shared promise `<Chart>` already uses, so this never causes an extra load. Called from a
 * mount effect of the chart wrapper (src/ui/ChartPanel.tsx, T28), never at startup.
 */
export function wireChartsPanics(deps: ChartsObservabilityDeps = defaultDeps): Promise<void> {
  if (wired) return wired
  wired = deps
    .loadCharts()
    .then(() => deps.reportChartsPanics(deps.setPanicReporter))
    .catch(() => {
      wired = null // a failed load resets the guard so the next mount retries
    })
  return wired
}

export function __resetForTests(): void {
  wired = null
}

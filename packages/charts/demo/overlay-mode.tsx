// `?overlay=1` mounts the T24 / T25 demo sections with the T26 overlay (axes, tooltip, legend, hidden data table)
// instead of the bare canvas. The pixel tests of T24 / T25 stay on the bare canvas (no gridlines over their samples).

import { Chart, OverlayChart, type ChartProps } from '../src/index'

export const OVERLAY = new URLSearchParams(window.location.search).has('overlay')

export function DemoChart(props: ChartProps) {
  if (!OVERLAY) return <Chart {...props} />
  const { spec, data, height, forceBackend, onStatus, onRenderer, ref } = props
  return (
    <OverlayChart
      ref={ref}
      spec={spec}
      data={data}
      height={height}
      forceBackend={forceBackend}
      onStatus={onStatus}
      onRenderer={onRenderer}
    />
  )
}

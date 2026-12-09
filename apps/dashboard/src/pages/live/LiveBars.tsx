import { Spinner } from '../../ui/Spinner'
import type { Bar, Peak } from './useLiveStream'
import { utcTimeSec } from './format'

export const BACKFILL_COLOR = '#b6d5f8'
export const LIVE_COLOR = '#257de0'

const W = 900
const H = 180
const PLOT_H = 168

/**
 * 90 bars (one per 10 s, newest complete bucket last) as inline SVG. Not packages/charts: see
 * T29 §3. Swap to `<Chart kind:'bar'>` once T23/T25/T26 land.
 */
export function LiveBars({
  bars,
  max,
  peak,
  ready,
}: {
  bars: Bar[]
  max: number
  peak: Peak | null
  ready: boolean
}) {
  if (!ready) {
    return (
      <div className="flex h-[180px] items-center justify-center" data-testid="live-bars-loading">
        <Spinner size={24} />
      </div>
    )
  }
  const denom = Math.max(1, max)
  const peakText = peak ? peak.perSec.toFixed(1) : '0.0'
  const first = bars[0]
  return (
    <div data-testid="live-bars">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        width="100%"
        height={H}
        role="img"
        aria-label={`Events per 10-second window over the last 15 minutes, peak ${peakText}/s`}
        className="block"
      >
        {bars.map((b, i) => {
          const h = (b.count / denom) * PLOT_H
          return (
            <rect
              key={b.start}
              x={i * 10 + 1}
              y={H - 1 - h}
              width={8}
              height={h}
              fill={b.live ? LIVE_COLOR : BACKFILL_COLOR}
              data-live={b.live ? '1' : '0'}
            >
              <title>{`${utcTimeSec(b.start)}–${utcTimeSec(b.start + 10)}: ${b.count} events`}</title>
            </rect>
          )
        })}
        <line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} stroke="#e4e4e0" strokeWidth={1} />
      </svg>
      <div className="mt-1 flex justify-between text-xs text-muted" aria-hidden="true">
        <span>{first ? utcTimeSec(first.start) : ''}</span>
        <span>−7.5 min</span>
        <span>now</span>
      </div>
      <table className="sr-only">
        <caption>Events per 10 seconds, last 15 minutes (UTC)</caption>
        <thead>
          <tr>
            <th>Time</th>
            <th>Events</th>
          </tr>
        </thead>
        <tbody>
          {bars.map((b) => (
            <tr key={b.start}>
              <td>{utcTimeSec(b.start)}</td>
              <td>{b.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

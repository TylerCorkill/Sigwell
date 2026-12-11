import type { ReactNode } from 'react'
import type { LiveState } from '../../live/LiveClient'
import { fmt } from '../../theme'
import { Spinner } from '../../ui/Spinner'
import { Badge, DeltaRow, KpiTile } from './KpiTile'
import type { LiveRateModel } from './useLiveRate'

const SPARK_COLOR = '#257de0'

export function formatRate(perSec: number): string {
  return perSec < 10 ? perSec.toFixed(2) : fmt.compact(perSec)
}

/** KPI tile 1: "Events / s now" (T28 §3.1). `nowSec` is the server-corrected second. */
export function LiveTile({
  model,
  live,
  nowSec,
}: {
  model: LiveRateModel
  live: LiveState
  nowSec: number
}) {
  const status = live.status
  const forbidden = status === 'forbidden'
  const ready = model.hasHello
  const open = status === 'open'
  const at = model.evalSec(nowSec)

  const badges = forbidden ? null : open ? (
    <Badge kind="live" />
  ) : (
    <span className="text-[11px] font-bold text-warn-ink">
      {status === 'offline' ? 'Offline' : ready ? 'Reconnecting…' : 'Connecting…'}
    </span>
  )

  let value: ReactNode
  let foot: ReactNode
  if (forbidden) {
    value = '—'
    foot = <div className="text-[13px] text-muted">No access to live data</div>
  } else if (!ready) {
    value = <Spinner size={24} label="Waiting for live data" />
    foot = <DeltaRow view={{ kind: 'none' }} />
  } else {
    value = formatRate(model.rate(at))
    foot = <DeltaRow view={model.delta(at)} comparison="vs 15 min ago" />
  }

  const n = fmt.n(model.last60(at))
  return (
    <KpiTile
      rootProps={{ 'data-testid': 'live-tile', 'data-state': model.tileState() }}
      label="Events / s now"
      badges={badges}
      value={value}
      valueMuted={ready && !open && !forbidden}
      foot={foot}
      spark={
        ready && !forbidden
          ? {
              values: model.spark(at),
              color: SPARK_COLOR,
              ariaLabel: `Events per second, last 15 minutes, now ${formatRate(model.rate(at))}`,
            }
          : null
      }
      extra={
        forbidden ? null : (
          // Already muted; the status line says the count is stale (no opacity: it breaks contrast).
          <div className="mt-1 text-xs text-muted" data-stale={ready && !open}>
            <span data-testid="live-counter-value">{ready ? n : '—'}</span>{' '}
            {ready && n === '1' ? 'event' : 'events'} in the last 60 s
          </div>
        )
      }
    />
  )
}

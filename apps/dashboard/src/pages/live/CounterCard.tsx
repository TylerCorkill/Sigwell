import { fmt } from '../../theme'
import { Spinner } from '../../ui/Spinner'
import { LiveBars, BACKFILL_COLOR, LIVE_COLOR } from './LiveBars'
import { deltaView, utcTimeSec } from './format'
import type { LiveStreamModel } from './useLiveStream'

const DELTA_TONE = { good: 'text-good', bad: 'text-bad', muted: 'text-muted' } as const

/** Last-60 s counter (left) and the 15-min bar chart (right). Both always count all events. */
export function CounterCard({ model, nowSec }: { model: LiveStreamModel; nowSec: number }) {
  const ready = model.hasHello
  const { current, previous } = model.counter(nowSec)
  const { bars, max, peak } = model.bars(nowSec)
  const delta = deltaView(current, previous)
  return (
    <section
      aria-label="Events in the last 60 seconds"
      className="flex flex-wrap gap-x-8 gap-y-5 rounded-xl border border-line bg-surface px-5 py-[18px]"
    >
      <div className="w-[190px] shrink-0">
        <div className="text-[13px] text-muted">Events in the last 60 s</div>
        <div className="text-[13px] text-muted">(all events)</div>
        {ready ? (
          <>
            <div
              data-testid="live-counter-60s"
              className="mt-1 font-display text-[64px] font-semibold leading-none tabular-nums text-ink"
            >
              {fmt.n(current)}
            </div>
            <div className={`mt-2 text-[13px] font-semibold ${DELTA_TONE[delta.tone]}`}>
              {delta.lead}
              {delta.comparison ? (
                <span className="font-normal text-muted"> vs the 60 s before</span>
              ) : null}
            </div>
            {peak ? (
              <div className="mt-1 text-[13px] text-muted">
                Peak {peak.perSec.toFixed(1)}/s at {utcTimeSec(peak.start)}
              </div>
            ) : null}
          </>
        ) : (
          <div className="mt-3 flex h-16 items-center">
            <Spinner size={24} />
          </div>
        )}
      </div>
      <div className="min-w-[280px] flex-1">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-[15px] font-semibold text-ink">
            Events per 10 s, last 15 min (all events)
          </h2>
          <div className="flex items-center gap-3 text-xs text-muted">
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="size-2.5 rounded-sm"
                style={{ background: BACKFILL_COLOR }}
              />
              backfill from hello
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="size-2.5 rounded-sm"
                style={{ background: LIVE_COLOR }}
              />
              live ticks
            </span>
          </div>
        </div>
        <LiveBars bars={bars} max={max} peak={peak} ready={ready} />
      </div>
    </section>
  )
}

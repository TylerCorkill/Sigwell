import type { LiveState } from '../../live/LiveClient'
import { useNow } from '../../live/liveBuckets'
import { pillView, type PillTone } from './format'

const TONE: Record<PillTone, string> = {
  bad: 'bg-[#fdecea] text-bad',
  warn: 'bg-warn-wash text-warn-ink',
  good: 'bg-good-wash text-good',
}

export function ConnectionPill({
  live,
  paused,
  buffered,
  hasHello,
}: {
  live: LiveState
  paused: boolean
  buffered: number
  hasHello: boolean
}) {
  // "Next try in <s> s" counts down, so re-render once a second. nextRetryAt is client time.
  const nowMs = useNow(1000)
  const v = pillView({
    status: live.status,
    nextRetryAt: live.nextRetryAt,
    paused,
    buffered,
    hasHello,
    nowMs,
  })
  return (
    <div
      aria-live="polite"
      data-testid="connection-pill"
      data-row={v.row}
      className={`inline-flex min-h-10 items-center gap-2 rounded-[9px] px-3 text-[13px] font-semibold ${TONE[v.tone]}`}
    >
      <span aria-hidden="true" className="size-2 rounded-full bg-current" />
      <span>{v.text}</span>
    </div>
  )
}

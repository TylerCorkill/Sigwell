import { shortDay } from './format'
import type { LateNotice as LateNoticeData } from './useLiveStream'

/** Blue info banner for `rollup_delta` frames: late events changed a past day's totals. */
export function LateNotice({
  notice,
  onDismiss,
  currentYear,
}: {
  notice: LateNoticeData
  onDismiss: () => void
  currentYear: number
}) {
  const shown = notice.names.slice(0, 3)
  const list = shown.join(', ') + (notice.names.length > 3 ? ', …' : '')
  return (
    <div
      role="status"
      data-testid="late-notice"
      className="flex items-start gap-3 rounded-[10px] border border-[#cce3fd] bg-accent-wash px-4 py-3 text-[13px] text-ink"
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="#1757ac"
        strokeWidth="1.6"
        strokeLinecap="round"
        aria-hidden="true"
        className="mt-0.5 shrink-0"
      >
        <circle cx="8" cy="8" r="6" />
        <path d="M8 4.5V8l2.5 1.5" />
      </svg>
      <p className="m-0 flex-1">
        <strong>
          {notice.n} late {notice.n === 1 ? 'event' : 'events'} added to{' '}
          {shortDay(notice.day, currentYear)}
        </strong>
        {list ? ` (${list})` : ''}. Daily totals for that day changed; nothing else moved.
      </p>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={onDismiss}
        className="-m-1 cursor-pointer rounded-md border-0 bg-transparent p-1 text-muted hover:text-ink"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 14 14"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M3 3l8 8M11 3l-8 8" />
        </svg>
      </button>
    </div>
  )
}

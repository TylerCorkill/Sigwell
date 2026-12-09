import { fmt, useColor } from '../../theme'
import { Sparkline } from '../../ui/Sparkline'
import { MAX_TILES, type EventStat } from './useLiveStream'
import { utcTimeSec } from './format'

/** Per-event live counters over the sliding 900 s window, from ticks only (§4). */
export function EventTiles({
  stats,
  hidden,
  sinceSec,
  ready,
}: {
  stats: Map<string, EventStat>
  hidden: ReadonlySet<string>
  /** Coverage start second while the window is not full yet, else null ("15 min"). */
  sinceSec: number | null
  ready: boolean
}) {
  const color = useColor()
  if (!ready) return <p className="m-0 text-[13px] text-muted">Waiting for data…</p>
  const visible = [...stats.values()]
    .filter((s) => s.count > 0 && !hidden.has(s.name))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  if (visible.length === 0) {
    return <p className="m-0 text-[13px] text-muted">No events counted in this window yet.</p>
  }
  const shown = visible.slice(0, MAX_TILES)
  const more = visible.length - shown.length
  const caption = sinceSec !== null ? `since ${utcTimeSec(sinceSec)}` : '15 min'
  return (
    <ul
      aria-label="Live counts per event"
      className="m-0 grid list-none gap-2.5 p-0"
      style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}
    >
      {shown.map((s) => (
        <li
          key={s.name}
          data-testid="event-tile"
          className="rounded-[10px] border border-line bg-white px-3 py-2.5"
        >
          <div className="truncate font-mono text-[12.5px] text-ink" title={s.name}>
            {s.name}
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-xl font-bold tabular-nums text-ink">{fmt.n(s.count)}</span>
            <span className="text-xs text-muted">{caption}</span>
          </div>
          <div className="mt-1.5">
            <Sparkline
              values={s.spark}
              color={color(s.name, 'event')}
              ariaLabel={`${s.name}: ${fmt.n(s.count)} events, ${caption}`}
            />
          </div>
        </li>
      ))}
      {more > 0 ? (
        <li className="flex items-center justify-center rounded-[10px] border border-dashed border-line px-3 py-2.5 text-[13px] text-muted">
          +{more} more events
        </li>
      ) : null}
    </ul>
  )
}

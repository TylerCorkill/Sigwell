import { useCallback, useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { LiveEvent, LiveServerMessage } from '@analytics/spec'
import type { LiveStatus } from '../../live/LiveClient'
import { useLiveFrames } from '../../live/LiveProvider'
import type { RangeKey } from '../../search'
import { useColor } from '../../theme'
import { Card } from '../../ui/Card'

export const MAX_ROWS = 6

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

function isLiveEvent(v: unknown): v is LiveEvent {
  return (
    isRec(v) &&
    typeof v.messageId === 'string' &&
    typeof v.event === 'string' &&
    typeof v.receivedAt === 'string' &&
    typeof v.who === 'string'
  )
}

const receivedMs = (e: LiveEvent) => Date.parse(e.receivedAt)

/** Newest 6 by `receivedAt` (stable for equal times: later frames win). */
export function mergeNewest(prev: LiveEvent[], incoming: LiveEvent[]): LiveEvent[] {
  const seen = new Set<string>()
  const all = [...incoming, ...prev].filter((e) => {
    if (!Number.isFinite(receivedMs(e)) || seen.has(e.messageId)) return false
    seen.add(e.messageId)
    return true
  })
  all.sort((a, b) => receivedMs(b) - receivedMs(a))
  return all.slice(0, MAX_ROWS)
}

const secs = (ms: number) => Math.max(0, ms) / 1000

function StatusText({ status, lagSec }: { status: LiveStatus; lagSec: number | null }) {
  if (status === 'open') {
    return (
      <span className="text-xs font-semibold text-good">
        ● Live{lagSec !== null ? ` · ${lagSec.toFixed(1)} s behind` : ''}
      </span>
    )
  }
  if (status === 'forbidden') {
    return <span className="text-xs font-semibold text-warn-ink">No access</span>
  }
  return (
    <span className="text-xs font-semibold text-warn-ink">
      {status === 'offline' ? 'Offline' : 'Reconnecting…'}
    </span>
  )
}

/** Card "Arriving now" (T28 §6). `serverNowMs` is the corrected clock, refreshed by the page each second. */
export function ArrivingNow({
  projectId,
  range,
  status,
  serverNowMs,
}: {
  projectId: string
  range: RangeKey
  status: LiveStatus
  serverNowMs: number
}) {
  const color = useColor()
  const [events, setEvents] = useState<LiveEvent[]>([])
  useLiveFrames(
    ['stream'],
    useCallback((f: LiveServerMessage) => {
      const frame = f as unknown as Rec
      if (frame.v !== 1 || frame.type !== 'events' || !Array.isArray(frame.events)) return
      const incoming = frame.events.filter(isLiveEvent)
      if (incoming.length > 0) setEvents((prev) => mergeNewest(prev, incoming))
    }, []),
  )

  const forbidden = status === 'forbidden'
  const open = status === 'open'
  const lagSec = events[0] ? secs(serverNowMs - receivedMs(events[0])) : null

  return (
    <Link
      to="/p/$projectId/live"
      params={{ projectId }}
      search={{ range, hide: [] }}
      className="block rounded-xl text-inherit no-underline"
    >
      <Card
        title="Arriving now"
        actions={<StatusText status={status} lagSec={lagSec} />}
        footer="Durable Object · WebSocket push, 1/s max"
      >
        {forbidden ? (
          <p className="m-0 text-[13px] text-muted">
            You no longer have access to this project&apos;s live data.
          </p>
        ) : events.length === 0 ? (
          <p className="m-0 text-[13px] text-muted">Waiting for events…</p>
        ) : (
          // Stale rows (socket not open) go muted rather than translucent: opacity pushes the
          // already-muted detail text under WCAG AA contrast. The header says "Reconnecting…".
          <ul className="m-0 list-none p-0" data-testid="arriving-rows" data-stale={!open}>
            {events.map((e) => {
              const detail = [e.who, e.country, e.os].filter(Boolean).join(' · ')
              return (
                <li
                  key={e.messageId}
                  data-testid="arriving-row"
                  className="flex items-center gap-2.5 border-b border-line-soft py-2 text-[13px] last:border-b-0"
                >
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full"
                    style={{ background: color(e.event, 'event') }}
                  />
                  <span className={`font-mono ${open ? 'text-ink' : 'text-muted'}`}>{e.event}</span>
                  <span className="min-w-0 flex-1 truncate text-muted">{detail}</span>
                  <span className="shrink-0 tabular-nums text-muted">
                    {Math.floor(secs(serverNowMs - receivedMs(e)))} s ago
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </Card>
    </Link>
  )
}

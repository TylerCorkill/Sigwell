import { useState } from 'react'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { ToggleButton } from 'react-aria-components'
import type { LiveEvent } from '@analytics/spec'
import { useEventNames } from '../api/hooks'
import { useNow } from '../live/liveBuckets'
import { PageHeader } from '../ui/PageHeader'
import { ConnectionPill } from './live/ConnectionPill'
import { CounterCard } from './live/CounterCard'
import { EventChips } from './live/EventChips'
import { EventTiles } from './live/EventTiles'
import { Inspector } from './live/Inspector'
import { LateNotice } from './live/LateNotice'
import { StreamTable } from './live/StreamTable'
import { useLiveStream } from './live/useLiveStream'

export function LivePage() {
  const { projectId } = useParams({ from: '/p/$projectId/live' })
  return <LiveView key={projectId} projectId={projectId} />
}

function LiveView({ projectId }: { projectId: string }) {
  const { range, hide } = useSearch({ from: '/p/$projectId/live' })
  const navigate = useNavigate({ from: '/p/$projectId/live' })
  const { model, live } = useLiveStream(projectId)
  const names = useEventNames(projectId)
  useNow(1000) // re-render every second: the counter falls to 0 without frames
  const [selected, setSelected] = useState<LiveEvent | null>(null)

  const nowSec = model.clock.nowSec()
  const ready = model.hasHello
  const hidden = new Set(hide)

  const setHidden = (next: string[]) => {
    void navigate({
      search: (prev) => ({ ...prev, hide: next.length ? next : undefined }) as typeof prev,
      replace: true,
    })
  }
  const toggle = (name: string, on: boolean) => {
    if (on) {
      setHidden(hide.filter((n) => n !== name))
    } else {
      if (!hidden.has(name)) setHidden([...hide, name])
      if (selected?.event === name) setSelected(null)
    }
  }

  const rows = model.rows.filter((r) => !hidden.has(r.event))
  const inspected = selected && !hidden.has(selected.event) ? selected : null
  const stats = model.eventStats(nowSec)
  const chipNames = model.chipNames(names.data ?? [], nowSec)
  const notes = [
    model.serverSkipped > 0
      ? `Server skipped ${model.serverSkipped} events (more than 100 per second)`
      : '',
    model.skippedWhilePaused > 0 ? `${model.skippedWhilePaused} events skipped while paused` : '',
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Live events"
        sub={
          <>
            Pushed by the project&apos;s Durable Object at most once a second. The last 15 minutes
            live here; older data is in{' '}
            <Link
              to="/p/$projectId/insights"
              params={{ projectId }}
              search={{ range }}
              className="text-accent-ink underline"
            >
              Insights
            </Link>
            .
          </>
        }
        actions={
          <>
            <ConnectionPill
              live={live}
              paused={model.paused}
              buffered={model.bufferedCount}
              hasHello={ready}
            />
            <ToggleButton
              isSelected={model.paused}
              onChange={(p) => (p ? model.pause() : model.resume())}
              className="inline-flex min-h-10 cursor-pointer items-center justify-center rounded-[9px] border border-line bg-surface px-3.5 text-sm font-semibold text-ink pressed:opacity-80 selected:bg-warn-wash selected:text-warn-ink"
            >
              {model.paused ? 'Resume' : 'Pause stream'}
            </ToggleButton>
          </>
        }
      />

      {model.late && !model.lateDismissed ? (
        <LateNotice
          notice={model.late}
          onDismiss={() => model.dismissLate()}
          currentYear={new Date(model.clock.nowMs()).getUTCFullYear()}
        />
      ) : null}

      <EventChips
        names={chipNames}
        hidden={hide}
        onToggle={toggle}
        onShowAll={() => {
          setHidden([])
        }}
      />

      <CounterCard model={model} nowSec={nowSec} />

      <EventTiles stats={stats} hidden={hidden} sinceSec={model.sinceSec(nowSec)} ready={ready} />

      <div
        className={`grid items-start gap-4 ${
          inspected ? 'min-[980px]:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]' : ''
        }`}
      >
        <StreamTable
          rows={rows}
          hiddenCount={model.rows.length - rows.length}
          ready={ready}
          selectedId={inspected?.messageId ?? null}
          onSelect={setSelected}
          notes={notes}
          paused={model.paused}
        />
        {inspected ? <Inspector event={inspected} onClose={() => setSelected(null)} /> : null}
      </div>
    </div>
  )
}

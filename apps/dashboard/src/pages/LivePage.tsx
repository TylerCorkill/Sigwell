import { useState } from 'react'
import type { LiveServerMessage } from '@analytics/spec'
import { useLiveFrames } from '../live/LiveProvider'
import { PageHeader } from '../ui/PageHeader'

// Placeholder: filled by T29.

/** Dev-only `?debugLive=1`: subscribes to all:1s and prints frames. Remove when T29 lands. */
function DebugLive() {
  const [frames, setFrames] = useState<LiveServerMessage[]>([])
  useLiveFrames(['all:1s'], (f) => setFrames((prev) => [...prev.slice(-19), f]))
  return (
    <pre className="max-h-[480px] overflow-auto rounded-xl border border-line bg-surface p-4 font-mono text-xs">
      {frames.map((f) => JSON.stringify(f)).join('\n')}
    </pre>
  )
}

export function LivePage() {
  const debug = import.meta.env.DEV && new URLSearchParams(location.search).get('debugLive') === '1'
  return (
    <>
      <PageHeader title="Live events" />
      {debug ? <DebugLive /> : null}
    </>
  )
}

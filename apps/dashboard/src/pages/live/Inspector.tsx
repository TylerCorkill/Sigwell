import { useEffect, useRef, useState } from 'react'
import type { LiveEvent } from '@analytics/spec'
import { Button } from '../../ui/Button'
import { formatLag, utcDateTimeIso } from './format'

/** Right-hand panel with the trimmed live frame of the selected event (§7). */
export function Inspector({ event, onClose }: { event: LiveEvent; onClose: () => void }) {
  const [copy, setCopy] = useState<'idle' | 'ok' | 'fail'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const json = JSON.stringify(event, null, 2)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    // Capture phase: React Aria's table handles (and may stop) Escape while a row has focus.
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose])
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  const flash = (state: 'ok' | 'fail') => {
    setCopy(state)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopy('idle'), 2000)
  }
  const onCopy = () => {
    navigator.clipboard.writeText(json).then(
      () => flash('ok'),
      () => flash('fail'),
    )
  }

  const rows: [string, string][] = [
    ['Message id', event.messageId],
    ['Event', event.event],
    ['Event time', utcDateTimeIso(event.timestamp)],
    ['Received', utcDateTimeIso(event.receivedAt)],
    ['Lag', formatLag(Date.parse(event.receivedAt) - Date.parse(event.timestamp))],
    ['Who', event.who],
    ['Country', event.country],
    ['OS', event.os ?? '—'],
    ['Path', event.path ?? '—'],
  ]

  return (
    <section
      aria-label="Event inspector"
      className="min-w-0 rounded-xl border border-line bg-surface px-5 py-[18px]"
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="m-0 text-[15px] font-semibold text-ink">Event</h2>
          <p className="m-0 mt-0.5 break-words text-[13px] text-muted">
            {event.event} · live frame (trimmed)
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button onPress={onCopy}>
            {copy === 'ok' ? 'Copied' : copy === 'fail' ? 'Copy failed' : 'Copy JSON'}
          </Button>
          <Button aria-label="Close inspector" onPress={onClose}>
            Close
          </Button>
        </div>
      </div>
      <dl className="m-0 grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="m-0 break-all font-mono text-xs text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      <pre className="mt-3 max-h-[320px] overflow-auto rounded-lg border border-[#ecece8] bg-[#f7f7f5] p-3 font-mono text-xs text-ink">
        {json}
      </pre>
      <p className="m-0 mt-3 text-xs text-muted">
        Properties, context and enrichment aren&apos;t sent over the live connection. In v1
        you&apos;ll open the full stored row from the archive.
      </p>
    </section>
  )
}

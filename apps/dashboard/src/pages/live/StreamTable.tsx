import { Cell, Column, Row, Table, TableBody, TableHeader } from 'react-aria-components'
import type { LiveEvent } from '@analytics/spec'
import { useColor } from '../../theme'
import { formatLag, isLate, utcTimeIso } from './format'

function where(e: LiveEvent): string {
  const parts = [e.country, e.os, e.path].filter((p): p is string => !!p)
  return parts.length ? parts.join(' · ') : '—'
}

const TH = 'px-3 py-2 text-left text-xs font-semibold text-muted'
const TD = 'px-3 py-2 align-middle'

export function StreamTable({
  rows,
  hiddenCount,
  ready,
  selectedId,
  onSelect,
  notes,
  paused,
}: {
  /** Already filtered by the chips. */
  rows: LiveEvent[]
  /** Rows removed by the filter (only used to pick the empty text). */
  hiddenCount: number
  ready: boolean
  selectedId: string | null
  onSelect: (e: LiveEvent) => void
  notes: string
  paused: boolean
}) {
  const color = useColor()
  const byId = new Map(rows.map((r) => [r.messageId, r]))
  const empty = !ready
    ? 'Waiting for events…'
    : hiddenCount > 0
      ? 'No events match the filter'
      : 'Waiting for events…'
  return (
    <section
      aria-label="Stream"
      className="min-w-0 rounded-xl border border-line bg-surface px-5 py-[18px]"
    >
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="m-0 text-[15px] font-semibold text-ink">Stream</h2>
        <span className="text-xs text-muted">
          {paused
            ? 'Paused. New events wait in the buffer.'
            : 'Newest first · click a row to inspect'}
        </span>
      </div>
      {notes ? (
        <p data-testid="stream-notes" className="m-0 mb-2 text-xs text-muted">
          {notes}
        </p>
      ) : null}
      <div className="overflow-x-auto">
        <Table
          aria-label="Live event stream"
          selectionMode="single"
          selectionBehavior="replace"
          disallowEmptySelection
          selectedKeys={selectedId && byId.has(selectedId) ? [selectedId] : []}
          onSelectionChange={(keys) => {
            if (keys === 'all') return
            const id = [...keys][0]
            const e = id === undefined ? undefined : byId.get(String(id))
            if (e) onSelect(e)
          }}
          className="w-full min-w-[560px] border-collapse text-[13px]"
        >
          <TableHeader className="border-b border-line-soft">
            <Column isRowHeader id="received" className={TH}>
              Received
            </Column>
            <Column id="event" className={TH}>
              Event
            </Column>
            <Column id="who" className={TH}>
              Who
            </Column>
            <Column id="where" className={TH}>
              Where
            </Column>
            <Column id="lag" className={`${TH} text-right`}>
              Lag
            </Column>
          </TableHeader>
          <TableBody
            items={rows}
            renderEmptyState={() => <div className="px-3 py-6 text-center text-muted">{empty}</div>}
          >
            {(e) => (
              <Row
                id={e.messageId}
                textValue={`${e.event} ${utcTimeIso(e.receivedAt)}`}
                onAction={() => onSelect(e)}
                className="cursor-pointer border-b border-line-soft selected:bg-accent-wash hover:bg-page selected:hover:bg-accent-wash"
              >
                <Cell className={`${TD} whitespace-nowrap font-mono text-xs tabular-nums`}>
                  {utcTimeIso(e.receivedAt)}
                </Cell>
                <Cell className={TD}>
                  <span className="inline-flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0 rounded-full"
                      style={{ background: color(e.event, 'event') }}
                    />
                    <span className="font-mono text-[12.5px]">{e.event}</span>
                    {isLate(e.receivedAt, e.timestamp) ? (
                      <span className="rounded bg-warn-wash px-1.5 py-px text-[11px] font-semibold text-warn-ink">
                        late
                      </span>
                    ) : null}
                  </span>
                </Cell>
                <Cell className={`${TD} font-mono text-xs`}>{e.who}</Cell>
                <Cell className={`${TD} text-muted`}>{where(e)}</Cell>
                <Cell className={`${TD} whitespace-nowrap text-right tabular-nums text-muted`}>
                  {formatLag(Date.parse(e.receivedAt) - Date.parse(e.timestamp))}
                </Cell>
              </Row>
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}

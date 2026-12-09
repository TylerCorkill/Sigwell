import { useMemo, useState } from 'react'
import type { Aggregation, Interval } from '@analytics/query-spec'
import {
  Cell,
  Column,
  Row,
  Table,
  TableBody,
  TableHeader,
  type SortDescriptor,
} from 'react-aria-components'
import { fmt } from '../../theme'
import { Sparkline } from '../../ui/Sparkline'
import { BREAKDOWN_LABEL, RANGE_LABEL, isTailLabel, seriesTotals } from './buildQuery'
import type { BreakdownKey } from './search'
import type { RangeKey } from '../../search'

const HEAD = 'px-3 py-2 text-left text-xs font-semibold text-muted cursor-default'
const NUM = 'tabular-nums text-right'

type SortKey = 'label' | 'total' | 'share' | 'perInterval'

export interface ResultsTableProps {
  title: string
  series: { label: string; data: number[] }[]
  measure: Aggregation
  breakdown: BreakdownKey
  interval: Interval
  range: RangeKey
  /** `label` to `#rrggbb` */
  colorOf: (label: string) => string
}

/** §8: the same result as a table (totals, share, per-interval average, trend). */
export function ResultsTable({
  title,
  series,
  measure,
  breakdown,
  interval,
  range,
  colorOf,
}: ResultsTableProps) {
  const [sort, setSort] = useState<SortDescriptor>({ column: 'total', direction: 'descending' })
  const rows = useMemo(() => {
    const base = seriesTotals(series)
    const sum = base.reduce((a, r) => a + r.total, 0)
    return base.map((r) => ({
      ...r,
      share: measure === 'total' && breakdown !== 'none' && sum > 0 ? r.total / sum : null,
    }))
  }, [series, measure, breakdown])

  const sorted = useMemo(() => {
    const key = (sort.column ?? 'total') as SortKey
    const dir = sort.direction === 'ascending' ? 1 : -1
    const val = (r: (typeof rows)[number]): number | string =>
      key === 'label' ? r.label.toLowerCase() : (r[key] ?? -Infinity)
    return [...rows].sort((a, b) => {
      // `Other` and `(none)` always last, whatever the direction.
      const ta = isTailLabel(a.label)
      const tb = isTailLabel(b.label)
      if (ta !== tb) return ta ? 1 : -1
      const va = val(a)
      const vb = val(b)
      const c = va < vb ? -1 : va > vb ? 1 : 0
      return c === 0 ? a.label.localeCompare(b.label) : c * dir
    })
  }, [rows, sort])

  const rangeText = RANGE_LABEL[range]
  const totalHeader =
    measure === 'unique_users'
      ? `Sum of ${interval} uniques`
      : `${rangeText.charAt(0).toUpperCase()}${rangeText.slice(1)} total`
  const firstHeader = breakdown === 'none' ? 'Event' : BREAKDOWN_LABEL[breakdown]

  return (
    <div data-testid="results-table">
      <p id="results-table-caption" className="m-0 mb-1.5 text-xs text-muted">
        Same result as a table.
      </p>
      <div className="overflow-x-auto">
        <Table
          aria-label={`${title} as a table`}
          aria-describedby="results-table-caption"
          sortDescriptor={sort}
          onSortChange={setSort}
          className="w-full min-w-[560px] border-collapse text-[13px]"
        >
          <TableHeader className="border-b border-line">
            <Column id="label" isRowHeader allowsSorting className={HEAD}>
              {firstHeader}
            </Column>
            <Column id="total" allowsSorting className={`${HEAD} text-right`}>
              <span
                title={
                  measure === 'unique_users'
                    ? `Uniques are counted per ${interval} and not de-duplicated across ${interval}s, so this sum can exceed the real number of distinct users.`
                    : undefined
                }
              >
                {totalHeader}
              </span>
            </Column>
            <Column id="share" allowsSorting className={`${HEAD} text-right`}>
              Share
            </Column>
            <Column id="perInterval" allowsSorting className={`${HEAD} text-right`}>
              Per {interval}
            </Column>
            <Column id="trend" className={HEAD}>
              Trend
            </Column>
          </TableHeader>
          <TableBody>
            {sorted.map((r) => (
              <Row key={r.label} id={r.label} className="border-b border-line-soft">
                <Cell className="px-3 py-2">
                  <span className="inline-flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="inline-block size-2.5 shrink-0 rounded-[3px]"
                      style={{ background: colorOf(r.label) }}
                    />
                    <span className={breakdown === 'none' ? 'font-mono' : ''}>{r.label}</span>
                  </span>
                </Cell>
                <Cell className={`px-3 py-2 ${NUM}`}>{fmt.n(r.total)}</Cell>
                <Cell className={`px-3 py-2 ${NUM}`}>
                  {r.share === null ? '—' : fmt.pct(r.share, 1)}
                </Cell>
                <Cell className={`px-3 py-2 ${NUM}`}>
                  {r.perInterval === null ? '—' : fmt.n(r.perInterval)}
                </Cell>
                <Cell className="px-3 py-2">
                  <Sparkline
                    values={r.data}
                    color={colorOf(r.label)}
                    ariaLabel={`${r.label} trend`}
                    width={120}
                    height={22}
                  />
                </Cell>
              </Row>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}

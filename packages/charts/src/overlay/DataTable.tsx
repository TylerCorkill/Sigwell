// The data table behind every chart (T26): visually hidden (screen readers, copy), or visible in place of the canvas
// in the "No GPU at all" state. Built from the wrapper's own copy of the data (`ChartDataContext`), never from Rust.

import { useMemo, useState } from 'react'
import { useChartColumns, useChartRects } from '../context'
import type { ChartSpec } from '../types'
import { buildTable } from './tableModel'

export function DataTable({
  spec,
  id,
  visible,
}: {
  spec: ChartSpec
  id: string
  /** true = shown in place of the canvas (no GPU), false = visually hidden */
  visible: boolean
}) {
  const cols = useChartColumns()
  const rects = useChartRects()
  const model = useMemo(() => buildTable(spec, cols, rects), [spec, cols, rects])
  const [copied, setCopied] = useState('')

  const copy = () => {
    const text = model.csv()
    const rows = Math.max(0, text.split('\r\n').length - 1)
    navigator.clipboard.writeText(text).then(
      () => setCopied(`Copied ${rows.toLocaleString('en-US')} rows as CSV`),
      () => setCopied('Could not copy the data'),
    )
  }

  const table = (
    <table id={id} className="pc-table" data-data-table="">
      <caption>{model.caption}</caption>
      <thead>
        <tr>
          {model.columns.map((c, i) => (
            <th key={i} scope="col">
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {model.rows.map((row, r) => (
          <tr key={r}>
            {row.map((cell, c) =>
              c === 0 ? (
                <th key={c} scope="row">
                  {cell}
                </th>
              ) : (
                <td key={c}>{cell}</td>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  )

  const button = (
    <button
      type="button"
      className={visible ? 'pc-btn pc-focus' : 'pc-sr-focus pc-focus'}
      onClick={copy}
      data-copy-csv=""
    >
      Copy data as CSV
    </button>
  )
  const status = (
    <span className="pc-sr" role="status" data-copy-status="">
      {copied}
    </span>
  )

  if (!visible) {
    return (
      <div data-table-wrap="hidden">
        <div className="pc-sr">{table}</div>
        {button}
        {status}
      </div>
    )
  }
  return (
    <div
      data-table-wrap="visible"
      tabIndex={0}
      role="region"
      aria-label={`${spec.ariaLabel}: data table`}
      className="pc-focus"
      style={{ position: 'absolute', inset: 0, overflow: 'auto', background: '#fff' }}
    >
      <div style={{ padding: '4px 4px 0' }}>{button}</div>
      {table}
      {status}
    </div>
  )
}

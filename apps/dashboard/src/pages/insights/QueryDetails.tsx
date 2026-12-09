import type { InsightsQuery } from '@analytics/query-spec'
import type { Ref } from 'react'
import { CopyButton } from '../settings/CopyButton'

const PLACEHOLDER = '-- SQL appears after the query runs'

/** The text of the `<pre>`. `sql` is the SQL of the result on screen; `fresh` = it answers `spec`. */
export function detailsText(spec: InsightsQuery, sql: string | null, fresh: boolean): string {
  const json = JSON.stringify(spec, null, 2)
  if (sql === null) return `${json}\n\n${PLACEHOLDER}`
  if (fresh) return `${json}\n\n-- Analytics Engine SQL\n${sql}`
  return `${json}\n\n${PLACEHOLDER}\n\n-- Analytics Engine SQL of the result on screen\n${sql}`
}

/** §9: "Query spec and compiled SQL" (closed by default; the open state is local). */
export function QueryDetails({
  spec,
  sql,
  fresh,
  open,
  onOpenChange,
  detailsRef,
}: {
  spec: InsightsQuery
  sql: string | null
  fresh: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  detailsRef: Ref<HTMLDetailsElement>
}) {
  return (
    <details
      ref={detailsRef}
      open={open}
      onToggle={(e) => onOpenChange(e.currentTarget.open)}
      data-testid="query-details"
      className="rounded-xl border border-line bg-surface px-5 py-3"
    >
      <summary className="flex min-h-8 cursor-pointer items-center font-semibold text-ink">
        Query spec and compiled SQL
      </summary>
      <div className="mt-2 flex flex-wrap gap-2">
        <CopyButton text={JSON.stringify(spec, null, 2)} label="Copy query spec" />
        <CopyButton text={sql ?? ''} label="Copy SQL" />
      </div>
      <pre className="mt-2 mb-0 overflow-x-auto rounded-lg bg-[#f7f7f5] p-3 font-mono text-xs leading-normal text-ink">
        {detailsText(spec, sql, fresh)}
      </pre>
    </details>
  )
}

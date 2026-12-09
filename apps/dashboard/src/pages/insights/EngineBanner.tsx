import type { Aggregation, Interval, QueryEngine } from '@analytics/query-spec'
import { ENGINE_LABEL } from '../../ui/QueryFooter'

/**
 * §6: always the Analytics Engine variant in v0 (every range is within 90 days). `engine` is only
 * passed when a response says otherwise (not expected in v0).
 */
export function EngineBanner({
  measure,
  interval,
  engine = 'ae',
}: {
  measure: Aggregation
  interval: Interval
  engine?: QueryEngine
}) {
  return (
    <div
      data-testid="engine-banner"
      className="rounded-lg bg-accent-wash px-3 py-2.5 text-[13px] text-accent-ink"
    >
      <strong className="font-semibold">{ENGINE_LABEL[engine]}</strong>{' '}
      {measure === 'total'
        ? 'Fast path for the last 90 days. Totals use SUM(_sample_interval × double4), so sampling never undercounts.'
        : `Fast path for the last 90 days. Unique users use COUNT(DISTINCT user hash) per ${interval}.`}
    </div>
  )
}

import type { ReactNode } from 'react'
import type { Aggregation, Interval } from '@analytics/query-spec'
import {
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  Select,
  SelectValue,
  Button,
} from 'react-aria-components'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { BREAKDOWN_LABEL, INTERVAL_LABEL, MEASURE_LABEL } from './buildQuery'
import { EngineBanner } from './EngineBanner'
import { EventPicker, type EventPickerProps } from './EventPicker'
import {
  ALLOWED_INTERVALS,
  BREAKDOWNS,
  type BreakdownKey,
  type ChartKind,
  type InsightsState,
} from './search'
import type { QueryEngine } from '@analytics/query-spec'

const CHART_OPTIONS: { value: ChartKind; label: string }[] = [
  { value: 'line', label: 'Line' },
  { value: 'area', label: 'Area' },
  { value: 'bar', label: 'Bar' },
  { value: 'table', label: 'Table' },
]

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-[13px] font-semibold text-muted">{label}</span>
      {children}
    </div>
  )
}

export interface QueryBuilderProps {
  /** Resolved URL state; `events` is the effective list (null while the default is picked). */
  state: InsightsState
  names: EventPickerProps['names']
  onEvents: (next: string[]) => void
  onMeasure: (v: Aggregation) => void
  onBreakdown: (v: BreakdownKey) => void
  onInterval: (v: Interval) => void
  onChart: (v: ChartKind) => void
  /** Engine of the last response when it is not `ae` (not expected in v0). */
  engine?: QueryEngine
}

/** §3 builder card: events row, the four groups, hints and the engine banner. */
export function QueryBuilder({
  state,
  names,
  onEvents,
  onMeasure,
  onBreakdown,
  onInterval,
  onChart,
  engine,
}: QueryBuilderProps) {
  const events = state.events ?? []
  const breakdownOn = state.breakdown !== 'none'
  return (
    <section
      aria-label="Query builder"
      className="flex flex-col gap-4 rounded-xl border border-line bg-surface px-5 py-[18px]"
    >
      <EventPicker
        events={events}
        dimExtra={breakdownOn}
        names={names}
        resolving={state.events === null}
        onChange={onEvents}
      />

      <div className="grid grid-cols-1 gap-4 min-[620px]:grid-cols-2 min-[1100px]:grid-cols-4">
        <Group label="Measure">
          <SegmentedControl
            label="Measure"
            value={state.measure}
            options={(['total', 'unique_users'] as const).map((v) => ({
              value: v,
              label: MEASURE_LABEL[v],
            }))}
            onChange={onMeasure}
          />
        </Group>
        <Group label="Breakdown">
          <Select
            aria-label="Breakdown"
            selectedKey={state.breakdown}
            onSelectionChange={(k) => {
              if (k !== null) onBreakdown(String(k) as BreakdownKey)
            }}
            className="flex flex-col"
          >
            <Label className="sr-only">Breakdown</Label>
            <Button className="inline-flex min-h-9 w-full max-w-60 cursor-pointer items-center justify-between gap-2 rounded-[9px] border border-line bg-surface px-3 font-semibold text-ink">
              <SelectValue />
              <span aria-hidden="true" className="text-xs text-muted">
                ▾
              </span>
            </Button>
            <Popover className="min-w-[var(--trigger-width)] rounded-lg border border-line bg-surface p-1 shadow-lg">
              <ListBox className="outline-none">
                {BREAKDOWNS.map((b) => (
                  <ListBoxItem
                    key={b}
                    id={b}
                    textValue={BREAKDOWN_LABEL[b]}
                    className="cursor-pointer rounded-md px-3 py-2 text-ink outline-none focused:bg-accent-wash selected:font-semibold"
                  >
                    {BREAKDOWN_LABEL[b]}
                  </ListBoxItem>
                ))}
              </ListBox>
            </Popover>
          </Select>
        </Group>
        <Group label="Interval">
          <SegmentedControl
            label="Interval"
            value={state.interval}
            options={ALLOWED_INTERVALS[state.range].map((v) => ({
              value: v,
              label: INTERVAL_LABEL[v],
            }))}
            onChange={onInterval}
          />
        </Group>
        <Group label="Chart">
          <SegmentedControl
            label="Chart"
            value={state.chart}
            options={CHART_OPTIONS}
            onChange={onChart}
          />
        </Group>
      </div>

      {breakdownOn && events.length > 1 ? (
        <p className="m-0 text-[13px] text-muted" data-testid="breakdown-hint">
          Breaking down <strong className="font-semibold text-ink">{events[0]}</strong> only. Remove
          the other events or set Breakdown to None to compare events.
        </p>
      ) : null}
      {state.measure === 'unique_users' ? (
        <p className="m-0 text-[13px] text-muted" data-testid="unique-note">
          Unique users are counted per {state.interval} and aren&apos;t added up across{' '}
          {state.interval}s. Under sampling they&apos;re approximate.
        </p>
      ) : null}

      <EngineBanner measure={state.measure} interval={state.interval} engine={engine} />
    </section>
  )
}

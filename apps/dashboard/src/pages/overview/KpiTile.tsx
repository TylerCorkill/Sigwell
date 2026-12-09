import type { HTMLAttributes, ReactNode } from 'react'
import { Sparkline } from '../../ui/Sparkline'
import type { DeltaView } from './periods'

export function Badge({ kind }: { kind: 'live' | 'ae' }) {
  return kind === 'live' ? (
    <span className="text-[11px] font-bold text-good">LIVE</span>
  ) : (
    <span className="text-[11px] text-muted">AE</span>
  )
}

export function SampledBadge() {
  return (
    <span className="rounded-[5px] bg-warn-wash px-1.5 py-px text-[11px] font-bold text-warn-ink">
      Sampled
    </span>
  )
}

/** Row 3: delta + comparison text. `none` keeps the row height with a muted dash. */
export function DeltaRow({ view, comparison }: { view: DeltaView; comparison?: string }) {
  if (view.kind === 'none') {
    return (
      <div className="text-[13px] font-semibold text-muted" aria-label="No comparison">
        —
      </div>
    )
  }
  return (
    <div className="text-[13px] font-semibold">
      {view.kind === 'new' ? (
        <span className="text-good">new</span>
      ) : (
        <span className={view.up ? 'text-good' : 'text-bad'}>
          {view.up ? '↑' : '↓'} {view.pct.toFixed(1)}%
        </span>
      )}
      {comparison ? <span className="font-normal text-muted"> {comparison}</span> : null}
    </div>
  )
}

/** The two-line "Couldn't load" foot with a Retry text button. */
export function TileError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="text-[13px] text-muted">
      Couldn&apos;t load{' '}
      <button
        type="button"
        title={message}
        onClick={onRetry}
        className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-semibold text-accent-ink underline"
      >
        Retry
      </button>
    </div>
  )
}

export interface KpiTileProps {
  label: ReactNode
  /** Right of the label: `<Badge/>`, `<SampledBadge/>`, status text. */
  badges: ReactNode
  /** Row 2. */
  value: ReactNode
  valueMuted?: boolean
  /** Row 3. */
  foot: ReactNode
  spark?: { values: number[]; color: string; ariaLabel: string } | null
  title?: string
  /** Below the sparkline (the last-60 s line). */
  extra?: ReactNode
  rootProps?: HTMLAttributes<HTMLElement> & { 'data-testid'?: string; 'data-state'?: string }
}

export function KpiTile(p: KpiTileProps) {
  return (
    <article
      {...p.rootProps}
      title={p.title}
      className="min-w-0 rounded-xl border border-line bg-surface px-4 py-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 truncate text-[13px] text-muted">{p.label}</div>
        <div className="flex shrink-0 items-center gap-1.5">{p.badges}</div>
      </div>
      <div
        className={`mt-1 flex min-h-9 items-center font-display text-[30px] font-semibold leading-9 tabular-nums ${
          p.valueMuted ? 'text-muted' : 'text-ink'
        }`}
      >
        {p.value}
      </div>
      <div className="mt-0.5 min-h-5">{p.foot}</div>
      <div className="mt-1.5 h-[34px]">
        {p.spark ? (
          <Sparkline values={p.spark.values} color={p.spark.color} ariaLabel={p.spark.ariaLabel} />
        ) : null}
      </div>
      {p.extra}
    </article>
  )
}

/** Grey bar used while loading (`#ecece8`, radius 4). */
export function Skeleton({ width = '60%', height = 30 }: { width?: string; height?: number }) {
  return (
    <span
      aria-hidden="true"
      className="block rounded"
      style={{ background: '#ecece8', width, height }}
    />
  )
}

export function SkeletonTile() {
  return (
    <article
      data-testid="kpi-skeleton"
      aria-busy="true"
      className="min-w-0 rounded-xl border border-line bg-surface px-4 py-3.5"
    >
      <Skeleton width="40%" height={13} />
      <div className="mt-2">
        <Skeleton />
      </div>
      <div className="mt-2">
        <Skeleton width="50%" height={13} />
      </div>
      <div className="mt-2">
        <Skeleton width="100%" height={34} />
      </div>
    </article>
  )
}

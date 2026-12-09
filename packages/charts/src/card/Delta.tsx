// Up/down delta for number tiles (T26, used by T28): arrow + percentage in green or red, never colour alone.

import { tokens } from '../tokens'
import { percent } from '../overlay/format'
import { ensureStyles } from '../overlay/styles'

export interface DeltaProps {
  /** Relative change as a fraction: `0.124` is +12.4 %, `-0.03` is -3 % */
  value: number
  /** Which direction is good news (`down` for error rates and latency); default `up` */
  goodDirection?: 'up' | 'down'
}

export function Delta({ value, goodDirection = 'up' }: DeltaProps) {
  ensureStyles()
  const rounded = Math.round(Math.abs(value) * 1000) / 1000
  const flat = !Number.isFinite(value) || rounded === 0
  const up = value > 0
  const good = !flat && up === (goodDirection === 'up')
  const color = flat ? tokens.muted : good ? tokens.good : tokens.bad
  const text = flat ? '0%' : percent(Math.abs(value))
  const word = flat ? 'no change' : `${up ? 'up' : 'down'} ${text}`
  return (
    <span
      data-delta={flat ? 'flat' : up ? 'up' : 'down'}
      style={{ color, fontWeight: 600, fontSize: 13, whiteSpace: 'nowrap' }}
    >
      <span aria-hidden="true">
        {flat ? '–' : up ? '▲' : '▼'} {text}
      </span>
      <span className="pc-sr">{word}</span>
    </span>
  )
}

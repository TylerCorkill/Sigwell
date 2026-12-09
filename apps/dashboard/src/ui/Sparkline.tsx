/** Plain inline SVG sparkline (T28 §3): no GPU context per tile. */
export function Sparkline({
  values,
  color,
  ariaLabel,
  width,
  height = 34,
}: {
  values: number[]
  color: string
  ariaLabel: string
  /** CSS px; default fills the container (T28 tiles). T30's table uses 120 x 22. */
  width?: number
  height?: number
}) {
  const W = 120
  const H = 32
  const n = values.length
  const min = n ? Math.min(...values) : 0
  const max = n ? Math.max(...values) : 0
  const flat = n < 2 || max === 0 || min === max
  const lo = min * 0.8
  const hi = max * 1.08
  const x = (i: number) => (n <= 1 ? 0 : (i / (n - 1)) * W)
  const y = (v: number) => H - 1 - ((v - lo) / (hi - lo || 1)) * (H - 2)
  const pts = flat
    ? [`0,${H - 1}`, `${W},${H - 1}`]
    : values.map((v, i) => `${x(i).toFixed(2)},${y(v).toFixed(2)}`)
  const line = `M${pts.join('L')}`
  const area = `${line}L${W},${H}L0,${H}Z`
  return (
    <svg
      role="img"
      aria-label={ariaLabel}
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      width={width ?? '100%'}
      height={height}
      className="block"
    >
      <path d={area} fill={`${color}1f`} />
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth={1.8}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

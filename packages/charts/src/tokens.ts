// Visual tokens of the Chart kit artboard (Pulse Dashboard Design Mocks). T27 may import them for the rest of the UI.

export const FONT = 'Inter, system-ui, sans-serif'

export const tokens = {
  font: FONT,
  tickLabel: { size: 11, color: '#5c5f66' },
  /** y gridlines except the baseline */
  gridline: { width: 1, color: '#ecece8' },
  /** baseline / x-axis line */
  baseline: { width: 1, color: '#c9c9c4' },
  crosshair: { width: 1, color: '#17181a' },
  tooltip: {
    bg: '#17181a',
    color: '#ffffff',
    radius: 7,
    padding: '8px 10px',
    headerSize: 11.5,
    rowSize: 11.5,
    dot: 8,
  },
  card: { bg: '#ffffff', border: '#e4e4e0', radius: 12, padding: '18px 20px' },
  title: { size: 16, weight: 600, color: '#17181a' },
  subtitle: { size: 13, color: '#5c5f66' },
  footer: {
    size: 12,
    color: '#5c5f66',
    border: '#ecece8',
    engine: { ae: '#1757ac', duckdb: '#4b32b8', do: '#c2551a' },
  },
  badge: {
    size: 11.5,
    weight: 700,
    radius: 4,
    padding: '2px 6px',
    warning: { bg: '#fff3d6', ink: '#8a5a00' },
    error: { bg: '#fde8e8', ink: '#b3261e' },
    neutral: { bg: '#ecece8', ink: '#3d3f44' },
    partial: { bg: '#eef4fc', ink: '#1757ac' },
    ae: { bg: '#eef4fc', ink: '#1757ac' },
    duckdb: { bg: '#f1edfc', ink: '#4b32b8' },
    // ink darkened from the mock's #c2551a: that pair is 4.0:1, below WCAG AA for 11.5 px text
    do: { bg: '#fdeee6', ink: '#a8480f' },
  },
  ink: '#17181a',
  muted: '#5c5f66',
  plotBg: '#fafaf8',
  placeholder: '#ecece8',
  good: '#007a51',
  bad: '#b3261e',
  focus: '#1757ac',
  button: { minHeight: 36, border: '#c9c9c4', radius: 7, bg: '#ffffff' },
} as const

/** Engine names shown in the footer and the loading text. */
export const ENGINE_NAMES = {
  ae: 'Analytics Engine',
  duckdb: 'DuckDB-WASM',
  do: 'Durable Object',
} as const

export type Engine = keyof typeof ENGINE_NAMES

/** Visually hidden, still read by screen readers (the standard clip pattern). */
export const visuallyHidden = {
  position: 'absolute',
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
} as const

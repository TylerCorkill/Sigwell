export type IconId =
  | 'overview'
  | 'live'
  | 'insights'
  | 'settings'
  | 'sql'
  | 'funnels'
  | 'retention'
  | 'paths'
  | 'distributions'
  | 'events'
  | 'pipeline'

export interface NavItem {
  id: string
  label: string
  group: 'Analyze' | 'Data' | 'Project'
  phase: 'v0' | 'v1'
  icon: IconId
  /** A plain string (not typed against the route tree) so entries for routes that do not exist yet typecheck. */
  to: string
}

/** 16x16 stroke icons (SVG path data). */
export const ICONS: Record<IconId, string> = {
  overview: 'M2.5 2.5h4.5v4.5H2.5zM9 2.5h4.5v4.5H9zM2.5 9H7v4.5H2.5zM9 9h4.5v4.5H9z',
  live: 'M1.5 8h2.5l1.5-4.5 3 9 1.5-4.5h4.5',
  insights: 'M2 13.5V2.5M2 13.5h12M4.5 10l3-3.5 2.5 2 3.5-4.5',
  settings: 'M3 4.5h10M3 8h10M3 11.5h10M6 3v3M10 6.5v3M5 10v3',
  sql: 'M3 5l3 3-3 3M8 12h5',
  funnels: 'M2 3h12l-4.5 5.5v4l-3 1.5V8.5z',
  retention: 'M2.5 2.5h11v11h-11zM2.5 6.2h11M2.5 9.8h11M6.2 2.5v11M9.8 2.5v11',
  paths: 'M3 3.5h3v3H3zM10 3.5h3v3h-3zM6.5 11h3v3h-3zM4.5 6.5v2h7v-2M8 8.5V11',
  distributions: 'M2.5 13.5V9M6 13.5V4M9.5 13.5V6.5M13 13.5V10.5',
  events: 'M3 2.5h10v11H3zM5.5 6h5M5.5 8.5h5M5.5 11h3',
  pipeline: 'M2 5h8M7.5 2.5L10 5 7.5 7.5M14 11H6M8.5 8.5L6 11l2.5 2.5',
}

const p = (id: string) => `/p/$projectId/${id}`

export const NAV: NavItem[] = [
  {
    id: 'overview',
    label: 'Overview',
    group: 'Analyze',
    phase: 'v0',
    icon: 'overview',
    to: p('overview'),
  },
  { id: 'live', label: 'Live events', group: 'Analyze', phase: 'v0', icon: 'live', to: p('live') },
  {
    id: 'insights',
    label: 'Insights',
    group: 'Analyze',
    phase: 'v0',
    icon: 'insights',
    to: p('insights'),
  },
  {
    id: 'funnels',
    label: 'Funnels',
    group: 'Analyze',
    phase: 'v1',
    icon: 'funnels',
    to: p('funnels'),
  },
  {
    id: 'retention',
    label: 'Retention & lifecycle',
    group: 'Analyze',
    phase: 'v1',
    icon: 'retention',
    to: p('retention'),
  },
  { id: 'paths', label: 'Paths', group: 'Analyze', phase: 'v1', icon: 'paths', to: p('paths') },
  {
    id: 'distributions',
    label: 'Distributions',
    group: 'Analyze',
    phase: 'v1',
    icon: 'distributions',
    to: p('distributions'),
  },
  {
    id: 'events',
    label: 'Events & tracking plan',
    group: 'Data',
    phase: 'v1',
    icon: 'events',
    to: p('events'),
  },
  {
    id: 'pipeline',
    label: 'Pipeline health',
    group: 'Data',
    phase: 'v1',
    icon: 'pipeline',
    to: p('pipeline'),
  },
  { id: 'sql', label: 'SQL', group: 'Data', phase: 'v1', icon: 'sql', to: p('sql') },
  {
    id: 'settings',
    label: 'Members & keys',
    group: 'Project',
    phase: 'v0',
    icon: 'settings',
    to: p('settings'),
  },
]

const GROUP_ORDER: NavItem['group'][] = ['Analyze', 'Data', 'Project']

/** v0 items grouped Analyze -> Data -> Project; empty groups removed. */
export function visibleNav(items: NavItem[]): { group: NavItem['group']; items: NavItem[] }[] {
  return GROUP_ORDER.map((group) => ({
    group,
    items: items.filter((i) => i.phase === 'v0' && i.group === group),
  })).filter((g) => g.items.length > 0)
}

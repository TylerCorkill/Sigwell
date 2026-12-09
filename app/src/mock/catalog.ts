// The fictional product the prototype tracks: a B2B SaaS app.

export interface CatalogEvent {
  name: string
  description: string
  /** Mean events per day today. */
  perDay: number
  inPlan: boolean
  props: { name: string; type: 'string' | 'number' | 'boolean'; required: boolean; values?: (string | number | boolean)[] }[]
}

export const CATALOG: CatalogEvent[] = [
  {
    name: '$page', description: 'Any page load. Stored name for page calls (docs/07 §2).', perDay: 182_000, inPlan: true,
    props: [{ name: 'title', type: 'string', required: true }, { name: 'path', type: 'string', required: true }],
  },
  {
    name: 'signed_up', description: 'Account created.', perDay: 1_420, inPlan: true,
    props: [{ name: 'method', type: 'string', required: true, values: ['email', 'google', 'github'] }],
  },
  {
    name: 'onboarding_completed', description: 'Finished the 4-step onboarding.', perDay: 910, inPlan: true,
    props: [{ name: 'steps_skipped', type: 'number', required: false, values: [0, 0, 0, 1, 2] }],
  },
  {
    name: 'project_created', description: 'Created a project.', perDay: 2_300, inPlan: true,
    props: [{ name: 'template', type: 'string', required: false, values: ['blank', 'web', 'mobile', 'server'] }],
  },
  {
    name: 'invite_sent', description: 'Invited a teammate.', perDay: 1_150, inPlan: true,
    props: [{ name: 'role', type: 'string', required: true, values: ['admin', 'member', 'viewer'] }],
  },
  {
    name: 'dashboard_viewed', description: 'Opened a dashboard.', perDay: 41_000, inPlan: true,
    props: [{ name: 'tiles', type: 'number', required: false, values: [3, 4, 6, 8, 12] }],
  },
  {
    name: 'checkout_started', description: 'Opened the upgrade checkout.', perDay: 260, inPlan: true,
    props: [{ name: 'plan', type: 'string', required: true, values: ['pro', 'team'] }],
  },
  {
    name: 'plan_upgraded', description: 'Paid upgrade succeeded.', perDay: 118, inPlan: true,
    props: [{ name: 'plan', type: 'string', required: true, values: ['pro', 'team'] }, { name: 'mrr', type: 'number', required: true, values: [29, 29, 99] }],
  },
  {
    name: 'export_clicked', description: 'Not in the tracking plan yet.', perDay: 640, inPlan: false,
    props: [{ name: 'format', type: 'string', required: false, values: ['csv', 'png'] }],
  },
]

export const DIMENSIONS = {
  country: [['US', 0.38], ['DE', 0.11], ['GB', 0.09], ['IN', 0.08], ['FR', 0.06], ['BR', 0.05], ['CA', 0.05], ['Other', 0.18]],
  os: [['macOS', 0.36], ['Windows', 0.31], ['iOS', 0.14], ['Android', 0.11], ['Linux', 0.08]],
  browser: [['Chrome', 0.58], ['Safari', 0.22], ['Edge', 0.08], ['Firefox', 0.07], ['Other', 0.05]],
  referrer_domain: [['(direct)', 0.41], ['google.com', 0.29], ['github.com', 0.1], ['news.ycombinator.com', 0.06], ['linkedin.com', 0.05], ['Other', 0.09]],
} as const satisfies Record<string, [string, number][]>

export const PATHS = ['/', '/pricing', '/docs', '/docs/sdk/web', '/app/dashboards', '/app/insights', '/app/funnels', '/signup', '/blog/clickhouse-at-scale']

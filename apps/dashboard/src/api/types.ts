import type { InsightsQuery, InsightsResult } from '@analytics/query-spec'

export interface ProjectSummary {
  id: string // prj_…
  name: string
  /** The signed-in user's role in this project (v0 roles, doc 06 §10). */
  role: 'owner' | 'viewer'
  createdAt: string // ISO
}

/** v0 subset of the prototype's AnalyticsApi. T31 adds members / keys methods here. */
export interface PulseApi {
  listProjects(): Promise<ProjectSummary[]>
  createProject(name: string): Promise<ProjectSummary>
  getProject(id: string): Promise<ProjectSummary>
  query(projectId: string, spec: InsightsQuery): Promise<InsightsResult>
  eventNames(projectId: string): Promise<string[]>
}

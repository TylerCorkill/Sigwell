import type { InsightsQuery, InsightsResult } from '@analytics/query-spec'

export interface ProjectSummary {
  id: string // prj_…
  name: string
  /** The signed-in user's role in this project (v0 roles, doc 06 §10). */
  role: 'owner' | 'viewer'
  createdAt: string // ISO
}

export interface Member {
  userId: string
  email: string | null
  name: string | null
  image: string | null
  /** 'admin' is never written in v0 (T43) but returned unchanged if a row has it. */
  role: 'owner' | 'admin' | 'viewer'
  addedAt: string // ISO
}

export type KeyEnvironment = 'production' | 'staging' | 'development'

export interface WriteKey {
  id: string // key_…
  name: string
  environment: KeyEnvironment
  /** The full key, wk_live_… / wk_test_…. Write keys are public by design (doc 06 §5). */
  key: string
  createdAt: string
  revokedAt: string | null
}

/** v0 subset of the prototype's AnalyticsApi. T31 adds members / keys methods here. */
export interface SigwellApi {
  listProjects(): Promise<ProjectSummary[]>
  createProject(name: string): Promise<ProjectSummary>
  getProject(id: string): Promise<ProjectSummary>
  query(projectId: string, spec: InsightsQuery): Promise<InsightsResult>
  eventNames(projectId: string): Promise<string[]>
  listMembers(projectId: string): Promise<Member[]>
  addMember(projectId: string, email: string): Promise<Member>
  removeMember(projectId: string, userId: string): Promise<void>
  listKeys(projectId: string): Promise<WriteKey[]>
  createKey(
    projectId: string,
    input: { name: string; environment: KeyEnvironment },
  ): Promise<WriteKey>
  revokeKey(projectId: string, keyId: string): Promise<WriteKey>
}

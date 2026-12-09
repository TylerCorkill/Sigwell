// Response shapes of /api/projects (T21). T27 / T31 copy these into the dashboard.

export interface ProjectSummary {
  /** `prj_…` */
  id: string
  name: string
  /** The caller's role. v0 only ever creates owners and viewers. */
  role: 'owner' | 'viewer'
  /** ISO 8601, from `projects.created_at` (epoch ms). */
  createdAt: string
}

export interface Member {
  /** `user_…` */
  userId: string
  email: string | null
  name: string | null
  image: string | null
  /** `'admin'` is never written in v0 (T43) but returned unchanged if a row has it. */
  role: 'owner' | 'admin' | 'viewer'
  /** ISO 8601, from `members.created_at`. */
  addedAt: string
}

export interface WriteKey {
  /** `key_…` */
  id: string
  name: string
  environment: 'production' | 'staging' | 'development'
  /** The full key, `wk_live_…` / `wk_test_…`. Write keys are public by design (doc 06 section 5). */
  key: string
  createdAt: string
  revokedAt: string | null
}

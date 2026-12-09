import type { Generated, Insertable, Selectable, Updateable } from 'kysely'

// Hand-written mirror of infra/migrations/*.sql. Column names stay snake_case.
// Every value (ids, timestamps) is supplied by our code, so no Generated<> here.
// Timestamps are epoch milliseconds (UTC). Update this file and TABLE_COLUMNS in the
// same PR as any migration; test/schema.test.ts fails on drift.

export interface ProjectsTable {
  id: string
  name: string
  hmac_secret: string
  created_by: string
  created_at: number
  deleted_at: number | null
  /** Collector rate-limit tier (T13); the column defaults to 'standard'. */
  ingest_rate_tier: Generated<'low' | 'standard' | 'high'>
}

export interface MembersTable {
  project_id: string
  user_id: string
  role: 'owner' | 'admin' | 'viewer'
  created_at: number
}

export interface ApiKeysTable {
  id: string
  kind: 'write' | 'server' | 'pat'
  project_id: string | null
  user_id: string | null
  name: string | null
  hash: string
  display_key: string | null
  key_prefix: string
  environment: 'production' | 'staging' | 'development'
  allowed_origins: string | null
  scopes: string | null
  created_by: string | null
  created_at: number
  expires_at: number | null
  revoked_at: number | null
}

export interface UserCacheTable {
  user_id: string
  email: string | null
  name: string | null
  image: string | null
  updated_at: number
  deleted_at: number | null
}

export interface Database {
  projects: ProjectsTable
  members: MembersTable
  api_keys: ApiKeysTable
  user_cache: UserCacheTable
}

export type Role = MembersTable['role']
export type KeyKind = ApiKeysTable['kind']
export type Environment = ApiKeysTable['environment']

export type Project = Selectable<ProjectsTable>
export type NewProject = Insertable<ProjectsTable>
export type ProjectUpdate = Updateable<ProjectsTable>
export type Member = Selectable<MembersTable>
export type NewMember = Insertable<MembersTable>
export type MemberUpdate = Updateable<MembersTable>
export type ApiKey = Selectable<ApiKeysTable>
export type NewApiKey = Insertable<ApiKeysTable>
export type ApiKeyUpdate = Updateable<ApiKeysTable>
export type UserCache = Selectable<UserCacheTable>
export type NewUserCache = Insertable<UserCacheTable>
export type UserCacheUpdate = Updateable<UserCacheTable>

export const TABLE_COLUMNS: Record<keyof Database, readonly string[]> = {
  projects: [
    'id',
    'name',
    'hmac_secret',
    'created_by',
    'created_at',
    'deleted_at',
    'ingest_rate_tier',
  ],
  members: ['project_id', 'user_id', 'role', 'created_at'],
  api_keys: [
    'id',
    'kind',
    'project_id',
    'user_id',
    'name',
    'hash',
    'display_key',
    'key_prefix',
    'environment',
    'allowed_origins',
    'scopes',
    'created_by',
    'created_at',
    'expires_at',
    'revoked_at',
  ],
  user_cache: ['user_id', 'email', 'name', 'image', 'updated_at', 'deleted_at'],
}

/** Columns API handlers may select from `projects`: never `hmac_secret`. */
export const PUBLIC_PROJECT_COLUMNS = [
  'id',
  'name',
  'created_by',
  'created_at',
  'deleted_at',
  'ingest_rate_tier',
] as const
export type PublicProject = Omit<Project, 'hmac_secret'>

import { createContext, createElement, useContext, type ReactNode } from 'react'
import type { InsightsQuery, InsightsResult } from '@analytics/query-spec'
import { endpoints } from './endpoints'
import { createApiFetch, type GetToken } from './http'
import type { Member, ProjectSummary, SigwellApi, WriteKey } from './types'

export function createApi(getToken: GetToken, fetchImpl?: typeof fetch): SigwellApi {
  const apiFetch = createApiFetch(getToken, fetchImpl)
  return {
    async listProjects() {
      const r = await apiFetch<{ projects: ProjectSummary[] }>(endpoints.projects())
      return r.projects
    },
    async createProject(name) {
      const r = await apiFetch<{ project: ProjectSummary }>(endpoints.projects(), {
        method: 'POST',
        json: { name },
      })
      return r.project
    },
    async getProject(id) {
      const r = await apiFetch<{ project: ProjectSummary }>(endpoints.project(id))
      return r.project
    },
    query(projectId, spec: InsightsQuery) {
      return apiFetch<InsightsResult>(endpoints.query(projectId), { method: 'POST', json: spec })
    },
    async eventNames(projectId) {
      const r = await apiFetch<{ events: string[] }>(endpoints.eventNames(projectId))
      return r.events
    },
    async listMembers(projectId) {
      const r = await apiFetch<{ members: Member[] }>(endpoints.members(projectId))
      return r.members
    },
    async addMember(projectId, email) {
      const r = await apiFetch<{ member: Member }>(endpoints.members(projectId), {
        method: 'POST',
        json: { email },
      })
      return r.member
    },
    async removeMember(projectId, userId) {
      await apiFetch<unknown>(endpoints.member(projectId, userId), { method: 'DELETE' })
    },
    async listKeys(projectId) {
      const r = await apiFetch<{ keys: WriteKey[] }>(endpoints.keys(projectId))
      return r.keys
    },
    async createKey(projectId, input) {
      const r = await apiFetch<{ key: WriteKey }>(endpoints.keys(projectId), {
        method: 'POST',
        json: input,
      })
      return r.key
    },
    async revokeKey(projectId, keyId) {
      const r = await apiFetch<{ key: WriteKey }>(endpoints.key(projectId, keyId), {
        method: 'DELETE',
      })
      return r.key
    },
  }
}

const ApiContext = createContext<SigwellApi | null>(null)

export function ApiProvider({ api, children }: { api: SigwellApi; children: ReactNode }) {
  return createElement(ApiContext.Provider, { value: api }, children)
}

export function useApi(): SigwellApi {
  const api = useContext(ApiContext)
  if (!api) throw new Error('useApi() outside <ApiProvider>')
  return api
}

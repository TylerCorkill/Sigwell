import { createContext, createElement, useContext, type ReactNode } from 'react'
import type { InsightsQuery, InsightsResult } from '@analytics/query-spec'
import { endpoints } from './endpoints'
import { createApiFetch, type GetToken } from './http'
import type { ProjectSummary, PulseApi } from './types'

export function createApi(getToken: GetToken, fetchImpl?: typeof fetch): PulseApi {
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
  }
}

const ApiContext = createContext<PulseApi | null>(null)

export function ApiProvider({ api, children }: { api: PulseApi; children: ReactNode }) {
  return createElement(ApiContext.Provider, { value: api }, children)
}

export function useApi(): PulseApi {
  const api = useContext(ApiContext)
  if (!api) throw new Error('useApi() outside <ApiProvider>')
  return api
}

import { useQuery } from '@tanstack/react-query'
import type { InsightsQuery } from '@analytics/query-spec'
import { useApi } from './client'

export const queryKeys = {
  projects: () => ['projects'] as const,
  project: (id: string) => ['project', id] as const,
  query: (projectId: string, spec: InsightsQuery) => ['query', projectId, spec] as const,
  eventNames: (projectId: string) => ['eventNames', projectId] as const,
}

export function useProjects() {
  const api = useApi()
  return useQuery({ queryKey: queryKeys.projects(), queryFn: () => api.listProjects() })
}

export function useProject(id: string) {
  const api = useApi()
  return useQuery({ queryKey: queryKeys.project(id), queryFn: () => api.getProject(id) })
}

export function useInsights(projectId: string, spec: InsightsQuery) {
  const api = useApi()
  return useQuery({
    queryKey: queryKeys.query(projectId, spec),
    queryFn: () => api.query(projectId, spec),
  })
}

export function useEventNames(projectId: string) {
  const api = useApi()
  return useQuery({
    queryKey: queryKeys.eventNames(projectId),
    queryFn: () => api.eventNames(projectId),
  })
}

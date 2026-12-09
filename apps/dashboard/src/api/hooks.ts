import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { InsightsQuery } from '@analytics/query-spec'
import { useApi } from './client'
import type { KeyEnvironment } from './types'

export const queryKeys = {
  projects: () => ['projects'] as const,
  project: (id: string) => ['project', id] as const,
  query: (projectId: string, spec: InsightsQuery) => ['query', projectId, spec] as const,
  eventNames: (projectId: string) => ['eventNames', projectId] as const,
  members: (projectId: string) => ['members', projectId] as const,
  keys: (projectId: string) => ['keys', projectId] as const,
}

export function useProjects() {
  const api = useApi()
  return useQuery({ queryKey: queryKeys.projects(), queryFn: () => api.listProjects() })
}

export function useProject(id: string) {
  const api = useApi()
  return useQuery({ queryKey: queryKeys.project(id), queryFn: () => api.getProject(id) })
}

export interface UseInsightsOptions {
  /** Default true. T30 waits for the event list before it knows which event to query. */
  enabled?: boolean
  /** Keep the previous result as placeholder data while the next spec loads (T30). */
  keepPrevious?: boolean
}

export function useInsights(
  projectId: string,
  spec: InsightsQuery,
  options: UseInsightsOptions = {},
) {
  const api = useApi()
  return useQuery({
    queryKey: queryKeys.query(projectId, spec),
    queryFn: () => api.query(projectId, spec),
    enabled: options.enabled ?? true,
    placeholderData: options.keepPrevious ? keepPreviousData : undefined,
  })
}

export function useEventNames(projectId: string) {
  const api = useApi()
  return useQuery({
    queryKey: queryKeys.eventNames(projectId),
    queryFn: () => api.eventNames(projectId),
  })
}

export function useMembers(projectId: string) {
  const api = useApi()
  return useQuery({
    queryKey: queryKeys.members(projectId),
    queryFn: () => api.listMembers(projectId),
  })
}

export function useKeys(projectId: string) {
  const api = useApi()
  return useQuery({ queryKey: queryKeys.keys(projectId), queryFn: () => api.listKeys(projectId) })
}

export function useAddMember(projectId: string) {
  const api = useApi()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (email: string) => api.addMember(projectId, email),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.members(projectId) }),
  })
}

export function useRemoveMember(projectId: string) {
  const api = useApi()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { userId: string; isSelf?: boolean }) => api.removeMember(projectId, v.userId),
    onSuccess: (_data, v) => {
      // Removing yourself: the members list would now 403, so refresh the project list instead.
      if (v.isSelf) return qc.invalidateQueries({ queryKey: queryKeys.projects() })
      return qc.invalidateQueries({ queryKey: queryKeys.members(projectId) })
    },
  })
}

export function useCreateKey(projectId: string) {
  const api = useApi()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { name: string; environment: KeyEnvironment }) =>
      api.createKey(projectId, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.keys(projectId) }),
  })
}

export function useRevokeKey(projectId: string) {
  const api = useApi()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (keyId: string) => api.revokeKey(projectId, keyId),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.keys(projectId) }),
  })
}

// The only file that knows API URLs. If T19/T20/T21 ship different paths, only this file changes.

const enc = encodeURIComponent

export const endpoints = {
  projects: () => '/api/projects',
  project: (id: string) => `/api/projects/${enc(id)}`,
  query: (projectId: string) => `/api/query?project=${enc(projectId)}`,
  eventNames: (projectId: string) => `/api/projects/${enc(projectId)}/event-names`,
  /** WebSocket path (T20); the host and protocol are added by LiveClient. */
  live: (projectId: string) => `/api/live?project=${enc(projectId)}`,
}

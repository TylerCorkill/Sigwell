// Single switch point: replace mockApi with an HTTP + WebSocket client that
// talks to the real Query API and live gateway, and nothing else changes.
import { mockApi } from '../mock/mockApi'
import type { AnalyticsApi } from './types'

export const api: AnalyticsApi = mockApi

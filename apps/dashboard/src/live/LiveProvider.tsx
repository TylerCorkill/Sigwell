import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import type { LiveChannel, LiveServerMessage } from '@analytics/spec'
import { useApi } from '../api/client'
import { ApiError } from '../api/http'
import { LiveClient, type LiveState } from './LiveClient'

const LiveContext = createContext<LiveClient | null>(null)

/** One shared WebSocket per project. Mounted inside ProjectLayout (key it by project id). */
export function LiveProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const api = useApi()
  const [client] = useState(
    () =>
      new LiveClient({
        projectId,
        checkAccess: () =>
          api.getProject(projectId).then(
            () => true,
            (e: unknown) => !(e instanceof ApiError && [401, 403, 404].includes(e.status)),
          ),
      }),
  )
  useEffect(() => () => client.close(), [client])
  return <LiveContext.Provider value={client}>{children}</LiveContext.Provider>
}

const IDLE_STATE: LiveState = {
  status: 'closed',
  connectedSince: null,
  lastFrameAt: null,
  nextRetryAt: null,
  ignoredFrames: 0,
}

export function useLiveStatus(): LiveState {
  const client = useContext(LiveContext)
  return useSyncExternalStore(
    (cb) => (client ? client.onStateChange(cb) : () => {}),
    () => client?.getState() ?? IDLE_STATE,
  )
}

/** Subscribes while mounted. The socket opens lazily on the first subscription. */
export function useLiveFrames(channels: LiveChannel[], onFrame: (f: LiveServerMessage) => void) {
  const client = useContext(LiveContext)
  const handler = useRef(onFrame)
  useEffect(() => {
    handler.current = onFrame
  })
  const key = channels.join('|')
  useEffect(() => {
    if (!client) return
    return client.subscribe(key ? (key.split('|') as LiveChannel[]) : [], (f) => handler.current(f))
  }, [client, key])
}

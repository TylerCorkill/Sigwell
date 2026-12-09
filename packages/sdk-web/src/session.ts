import type { Store } from './storage'

export interface Session {
  id: string
  lastActivityMs: number
  startedDay: string
}

const IDLE_MS = 30 * 60_000

function rand36(n: number): string {
  const b = crypto.getRandomValues(new Uint8Array(n))
  let s = ''
  for (let i = 0; i < n; i++) s += (b[i] % 36).toString(36)
  return s
}

/** Candidate session for an event at `now`. Reads storage, writes nothing. */
export function peekSession(store: Store, now: number): { session: Session; start: boolean } {
  const cur = store.get<Session>('session')
  const day = new Date(now).toDateString()
  if (cur && now - cur.lastActivityMs <= IDLE_MS && cur.startedDay === day) {
    return { session: { ...cur, lastActivityMs: now }, start: false }
  }
  return {
    session: { id: 'sess_' + rand36(16), lastActivityMs: now, startedDay: day },
    start: true,
  }
}

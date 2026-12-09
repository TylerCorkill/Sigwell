// Live WebSocket protocol v1, DO side (T15): constants, types and client-frame parsing. Pure.
import type { LiveEvent } from '@analytics/spec'
// Subpath import: keeps the TypeBox validators of the spec index out of the DO bundle.
import { LIVE_CLOSE } from '@analytics/spec/live-protocol'

export const CLOSE_EXPIRED = LIVE_CLOSE.sessionExpired
export const CLOSE_REVOKED = LIVE_CLOSE.forbidden
export const CLOSE_INTERNAL = LIVE_CLOSE.internal

export const MAX_FRAME_BYTES = 4096
export const MAX_CHANNELS = 50
export const MAX_SOCKETS_PER_USER = 10
export const SESSION_MAX_MS = 3_600_000
export const FLUSH_INTERVAL_MS = 1000
export const MAX_EVENTS_PER_FRAME = 100
export const BACKFILL_WINDOW_SEC = 900

export const PING_FRAME = '{"v":1,"type":"ping"}'
export const PONG_FRAME = '{"v":1,"type":"pong"}'

/** Same pattern as derived.schema.json liveClientMessage.channels.items. */
export const CHANNEL_RE = /^(event:[^:]+|all):(1s|10s)$|^stream$/

/** Stored in the WebSocket attachment so it survives hibernation (max 2 KB). */
export interface SocketState {
  userId: string
  connectedAt: number
  channels: string[]
}

export type ErrorCode =
  'bad_request' | 'unsupported_version' | 'session_expired' | 'revoked' | 'internal'

export type ServerFrame =
  | {
      v: 1
      type: 'hello'
      projectId: string
      serverTime: string
      backfill: { channel: 'all:10s'; buckets: [number, number][] }
    }
  | { v: 1; type: 'tick'; channel: string; t: number; counts: Record<string, number> }
  | { v: 1; type: 'events'; channel: 'stream'; events: LiveEvent[]; dropped: number }
  | { v: 1; type: 'rollup_delta'; day: string; counts: Record<string, number> }
  | { v: 1; type: 'error'; code: ErrorCode; message: string; close: boolean }
  | { v: 1; type: 'pong' }

export function errorFrame(code: ErrorCode, message: string, close: boolean): string {
  return JSON.stringify({ v: 1, type: 'error', code, message, close } satisfies ServerFrame)
}

export type ClientAction =
  | { kind: 'subscribe'; channels: string[] }
  | { kind: 'unsubscribe'; channels: string[] }
  | { kind: 'ping' }
  | { kind: 'ignore' }
  | { kind: 'error'; code: ErrorCode; message: string }

const bad = (message: string): ClientAction => ({ kind: 'error', code: 'bad_request', message })

/** Parse and validate one client message (string or binary). Never throws. */
export function parseClientFrame(message: string | ArrayBuffer): ClientAction {
  if (typeof message !== 'string') return bad('binary frames not supported')
  if (new TextEncoder().encode(message).byteLength > MAX_FRAME_BYTES) return bad('invalid frame')
  let obj: unknown
  try {
    obj = JSON.parse(message)
  } catch {
    return bad('invalid frame')
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return bad('invalid frame')
  const f = obj as Record<string, unknown>
  if (f.v !== 1) {
    return { kind: 'error', code: 'unsupported_version', message: 'protocol version not supported' }
  }
  switch (f.type) {
    case 'ping':
      return { kind: 'ping' }
    case 'subscribe':
    case 'unsubscribe': {
      const ch = f.channels
      if (!Array.isArray(ch) || ch.length === 0 || ch.some((c) => typeof c !== 'string')) {
        return bad('channels must be a non-empty array of strings')
      }
      return { kind: f.type, channels: [...new Set(ch as string[])] }
    }
    default:
      return { kind: 'ignore' }
  }
}

/** Apply subscribe to a socket's channel list. Returns the new list or an error message. */
export function applySubscribe(
  current: string[],
  add: string[],
): { channels: string[] } | { error: string } {
  const invalid = add.find((c) => !CHANNEL_RE.test(c))
  if (invalid !== undefined) return { error: `invalid channel ${invalid}` }
  const union = [...new Set([...current, ...add])]
  if (union.length > MAX_CHANNELS) return { error: 'too many channels' }
  return { channels: union }
}

export function applyUnsubscribe(current: string[], remove: string[]): string[] {
  const rm = new Set(remove)
  return current.filter((c) => !rm.has(c))
}

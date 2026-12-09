// Live WebSocket close codes and the reconnect contract, shared by the Durable Object (T15),
// the query Worker's /api/live route (T20) and the dashboard's LiveClient (T27).
//
// Reconnect contract (implemented by the dashboard's LiveClient, T27):
//
// 1. Connect to `wss://<host>/api/live?project=<id>` (same origin; the `__session` cookie
//    authenticates; no headers can be set from a browser).
// 2. The first frame is always either `hello` (success) or `error` with `close: true`.
// 3. After `hello`, discard local live state and rebuild from `hello.backfill`, then re-send
//    `subscribe` with the current channels.
// 4. Close 4000 (`sessionExpired`, 1 h) -> reconnect immediately. The client also rotates the
//    socket itself at 55 min.
// 5. Close 4001 -> stop (signed out). 4003 -> `checkAccess()`, then stop or reconnect.
//    4029 / 1013 -> back off for at least `retryAfterSec`.
// 6. Any other close (1006 network or refused upgrade, 1001 deploy, 1011) -> exponential backoff
//    with full jitter `random(0, min(30 s, 1 s * 2^attempt))`; reset `attempt` after 60 s open.
// 7. Unknown frame types and `v` other than 1 are ignored.

/**
 * WebSocket close codes used on wss://<host>/api/live. 1xxx are standard; 4xxx are ours.
 * The close reason string is the error `code` of the preceding `error` frame (<= 123 bytes).
 */
export const LIVE_CLOSE = {
  normal: 1000,
  internal: 1011,
  tryAgainLater: 1013,
  sessionExpired: 4000,
  unauthorized: 4001,
  forbidden: 4003,
  rateLimited: 4029,
} as const

export type LiveCloseCode = (typeof LIVE_CLOSE)[keyof typeof LIVE_CLOSE]

/**
 * An `error` frame. When the query Worker refuses an upgrade after it was valid HTTP-wise, it
 * accepts the socket, sends this frame (`close: true`) and closes with the matching LIVE_CLOSE
 * code. `retryAfterSec` is set for `rate_limited`, `too_many_connections` and `unavailable`.
 */
export interface LiveErrorFrame {
  v: 1
  type: 'error'
  code: string
  message: string
  close?: boolean
  retryAfterSec?: number
}

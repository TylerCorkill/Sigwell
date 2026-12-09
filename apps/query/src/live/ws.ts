// LiveDO WebSocket side (T15): upgrade, client frames, push on ingest, revoke.
// live-do.ts only delegates here. No timers: pushes happen inside onIngested().
import type { IngestDelta } from './live-do'
import {
  CLOSE_EXPIRED,
  CLOSE_INTERNAL,
  CLOSE_REVOKED,
  MAX_SOCKETS_PER_USER,
  PING_FRAME,
  PONG_FRAME,
  SESSION_MAX_MS,
  applySubscribe,
  applyUnsubscribe,
  errorFrame,
  parseClientFrame,
  type SocketState,
} from './protocol'
import {
  backfillCutoff,
  dropUnsubscribed,
  flushChannel,
  helloFrame,
  isDue,
  mergeIntoChannel,
  newPushState,
  rollupDeltaFrames,
  type PushState,
} from './push'

function log(obj: Record<string, unknown>): void {
  console.log(JSON.stringify(obj))
}

export function newWsState(): PushState {
  return newPushState()
}

/** Constructor hook: ping/pong without waking the DO. */
export function installAutoResponse(ctx: DurableObjectState): void {
  ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING_FRAME, PONG_FRAME))
}

function jsonError(
  status: number,
  code: string,
  message: string,
  retryable = false,
  extra: Record<string, unknown> = {},
): Response {
  return new Response(
    JSON.stringify({ ok: false, error: { code, message, retryable, ...extra } }),
    {
      status,
      headers: { 'content-type': 'application/json' },
    },
  )
}

function projectIdOf(ctx: DurableObjectState): string {
  const rows = ctx.storage.sql.exec(`SELECT value FROM meta WHERE key = 'project_id'`).toArray()
  return rows.length > 0 ? (rows[0]!.value as string) : ''
}

function stateOf(ws: WebSocket): SocketState | null {
  return (ws.deserializeAttachment() as SocketState | null) ?? null
}

function openSockets(ctx: DurableObjectState, tag?: string): WebSocket[] {
  return ctx.getWebSockets(tag).filter((w) => w.readyState === WebSocket.READY_STATE_OPEN)
}

function safeSend(ws: WebSocket, data: string): boolean {
  try {
    ws.send(data)
    return true
  } catch {
    return false
  }
}

function closeWith(ws: WebSocket, errorJson: string, code: number, reason: string): void {
  safeSend(ws, errorJson)
  try {
    ws.close(code, reason)
  } catch {
    // already closing
  }
}

function closeExpired(ws: WebSocket): void {
  closeWith(
    ws,
    errorFrame('session_expired', 'reconnect with a fresh session', true),
    CLOSE_EXPIRED,
    'session_expired',
  )
}

function isExpired(ws: WebSocket, now: number): boolean {
  const s = stateOf(ws)
  return s !== null && now - s.connectedAt > SESSION_MAX_MS
}

/** DO fetch(): the T20 -> DO connect contract. */
export function handleUpgrade(ctx: DurableObjectState, request: Request): Response {
  if ((request.headers.get('Upgrade') ?? '').toLowerCase() !== 'websocket') {
    return jsonError(426, 'upgrade_required', 'expected a WebSocket upgrade')
  }
  const userId = request.headers.get('X-Pulse-User-Id')
  const headerProject = request.headers.get('X-Pulse-Project-Id')
  if (!userId || !headerProject) {
    return jsonError(400, 'bad_request', 'missing X-Pulse-User-Id or X-Pulse-Project-Id')
  }
  const bound = projectIdOf(ctx)
  if (bound !== '' && bound !== headerProject) {
    console.error(JSON.stringify({ msg: 'live_project_mismatch', projectId: headerProject }))
    return jsonError(400, 'project_mismatch', 'project does not match this object')
  }
  if (openSockets(ctx, 'user:' + userId).length >= MAX_SOCKETS_PER_USER) {
    return jsonError(429, 'too_many_connections', 'too many open live connections', true, {
      retryAfterSec: 5,
    })
  }
  if (bound === '') {
    ctx.storage.sql
      .exec(`INSERT OR IGNORE INTO meta (key, value) VALUES ('project_id', ?)`, headerProject)
      .toArray()
  }
  const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket]
  ctx.acceptWebSocket(server, ['user:' + userId])
  server.serializeAttachment({
    userId,
    connectedAt: Date.now(),
    channels: [],
  } satisfies SocketState)

  const now = Date.now()
  const rows = ctx.storage.sql
    .exec(
      `SELECT bucket, SUM(count) AS n FROM live_10s WHERE bucket >= ? GROUP BY bucket ORDER BY bucket`,
      backfillCutoff(now),
    )
    .toArray()
  const buckets = rows.map((r) => [Number(r.bucket), Number(r.n)] as [number, number])
  server.send(helloFrame(headerProject, now, buckets))
  log({ msg: 'live_ws_open', projectId: headerProject, sockets: openSockets(ctx).length })
  return new Response(null, { status: 101, webSocket: client })
}

/** webSocketMessage(): never lets an exception escape; closes only this socket on failure. */
export function handleMessage(
  ctx: DurableObjectState,
  ws: WebSocket,
  message: string | ArrayBuffer,
): void {
  try {
    if (isExpired(ws, Date.now())) return closeExpired(ws)
    const action = parseClientFrame(message)
    const send = (code: Parameters<typeof errorFrame>[0], msg: string) =>
      safeSend(ws, errorFrame(code, msg, false))
    switch (action.kind) {
      case 'error':
        send(action.code, action.message)
        return
      case 'ping':
        safeSend(ws, PONG_FRAME)
        return
      case 'ignore':
        return
      case 'subscribe': {
        const s = stateOf(ws)
        if (!s) return
        const r = applySubscribe(s.channels, action.channels)
        if ('error' in r) send('bad_request', r.error)
        else ws.serializeAttachment({ ...s, channels: r.channels } satisfies SocketState)
        return
      }
      case 'unsubscribe': {
        const s = stateOf(ws)
        if (!s) return
        ws.serializeAttachment({
          ...s,
          channels: applyUnsubscribe(s.channels, action.channels),
        } satisfies SocketState)
        return
      }
    }
  } catch (error) {
    log({ msg: 'live_ws_error', projectId: projectIdOf(ctx), error: String(error) })
    closeWith(ws, errorFrame('internal', 'internal error', true), CLOSE_INTERNAL, 'internal')
  }
}

export function handleClose(
  ctx: DurableObjectState,
  ws: WebSocket,
  code: number,
  reason: string,
): void {
  try {
    // 1005/1006 are reserved and cannot be sent back.
    if (code === 1005 || code === 1006 || code === 1015) ws.close()
    else ws.close(code, reason)
  } catch {
    // already closed
  }
  log({ msg: 'live_ws_close', projectId: projectIdOf(ctx), code })
}

export function handleError(ctx: DurableObjectState, ws: WebSocket): void {
  log({ msg: 'live_ws_error', projectId: projectIdOf(ctx) })
  try {
    ws.close(CLOSE_INTERNAL, 'internal')
  } catch {
    // already closed
  }
}

export function revokeUser(ctx: DurableObjectState, userId: string): { closed: number } {
  let closed = 0
  for (const ws of openSockets(ctx, 'user:' + userId)) {
    closeWith(ws, errorFrame('revoked', 'access revoked', true), CLOSE_REVOKED, 'revoked')
    closed++
  }
  return { closed }
}

/** onIngested(): expiry check, merge, throttled flush, rollup_delta. Synchronous. */
export function pushDelta(ctx: DurableObjectState, st: PushState, delta: IngestDelta): void {
  const all = openSockets(ctx)
  if (all.length === 0) {
    st.pending.clear()
    st.lastFlush.clear()
    return
  }
  const t0 = Date.now()
  const projectId = projectIdOf(ctx)
  try {
    const now = t0
    const byChannel = new Map<string, WebSocket[]>()
    const live: WebSocket[] = []
    for (const ws of all) {
      if (isExpired(ws, now)) {
        closeExpired(ws)
        continue
      }
      live.push(ws)
      for (const c of stateOf(ws)?.channels ?? []) {
        let l = byChannel.get(c)
        if (!l) byChannel.set(c, (l = []))
        l.push(ws)
      }
    }
    dropUnsubscribed(st, new Set(byChannel.keys()))
    for (const c of byChannel.keys()) mergeIntoChannel(st, c, delta)

    let frames = 0
    let sends = 0
    const deliver = (targets: WebSocket[], frame: string) => {
      frames++
      for (const ws of targets) if (safeSend(ws, frame)) sends++
    }
    for (const [channel, targets] of byChannel) {
      if (!st.pending.has(channel) || !isDue(st, channel, now)) continue
      for (const f of flushChannel(st, channel, now)) deliver(targets, f)
    }
    for (const f of rollupDeltaFrames(delta)) deliver(live, f)

    if (frames > 0) {
      log({
        msg: 'live_push',
        projectId,
        sockets: live.length,
        frames,
        sends,
        ms: Date.now() - t0,
      })
    }
  } catch (error) {
    log({ msg: 'live_push_failed', projectId, error: String(error) })
  }
}

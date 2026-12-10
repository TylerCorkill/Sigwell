import type { LiveChannel, LiveClientMessage, LiveServerMessage } from '@analytics/spec'
import { endpoints } from '../api/endpoints'

export type LiveStatus = 'connecting' | 'open' | 'reconnecting' | 'offline' | 'forbidden' | 'closed'
export interface LiveState {
  status: LiveStatus
  connectedSince: number | null
  lastFrameAt: number | null
  nextRetryAt: number | null
  ignoredFrames: number
}
export interface LiveClientOptions {
  projectId: string
  /** Called after 3 consecutive failed opens. Resolve true = the user may still access the project (keep retrying); false = stop with 'forbidden'. The provider passes () => api.getProject(id).then(() => true, e => !(e instanceof ApiError && [401, 403, 404].includes(e.status))) */
  checkAccess: () => Promise<boolean>
  url?: string // default: built from location
  WebSocketImpl?: typeof WebSocket // tests inject a fake
  now?: () => number
  random?: () => number
  setTimeout?: typeof setTimeout
  clearTimeout?: typeof clearTimeout
}

export const PING_MS = 30_000
export const ROTATE_MS = 55 * 60_000
export const STABLE_MS = 60_000
export const IDLE_CLOSE_MS = 10_000
export const MAX_BACKOFF_MS = 30_000
/** A cached hello younger than this is replayed to a new subscriber; an older one is not (its serverTime and backfill are stale), and the socket is reopened so every subscriber gets a fresh hello. */
export const HELLO_REPLAY_MS = 2_000
const FAILS_BEFORE_CHECK = 3
const FRAME_TYPES = new Set(['hello', 'tick', 'events', 'rollup_delta', 'error'])

type Timer = ReturnType<typeof setTimeout>
interface Subscriber {
  channels: LiveChannel[]
  onFrame: (f: LiveServerMessage) => void
}

export class LiveClient {
  private readonly opts: LiveClientOptions
  private readonly now: () => number
  private readonly random: () => number
  private readonly setT: typeof setTimeout
  private readonly clearT: typeof clearTimeout
  private readonly WS: typeof WebSocket

  private state: LiveState = {
    status: 'closed',
    connectedSince: null,
    lastFrameAt: null,
    nextRetryAt: null,
    ignoredFrames: 0,
  }
  private readonly listeners = new Set<() => void>()
  private readonly subs = new Set<Subscriber>()
  private readonly counts = new Map<string, number>()
  private lastHello: LiveServerMessage | null = null
  private lastHelloAt = 0

  private ws: WebSocket | null = null
  private sent = new Set<string>() // channels subscribed on the current socket
  private openedAt = 0
  private attempt = 0
  private failures = 0 // consecutive attempts that never reached `open`
  private destroyed = false
  private stopped = false // forbidden
  private waitingOnline = false
  private hadSocket = false
  private pingTimer: Timer | null = null
  private rotateTimer: Timer | null = null
  private retryTimer: Timer | null = null
  private idleTimer: Timer | null = null

  constructor(opts: LiveClientOptions) {
    this.opts = opts
    this.now = opts.now ?? (() => Date.now())
    this.random = opts.random ?? Math.random
    this.setT =
      opts.setTimeout ??
      (((fn: () => void, ms?: number) => globalThis.setTimeout(fn, ms)) as typeof setTimeout)
    this.clearT =
      opts.clearTimeout ?? (((t: Timer) => globalThis.clearTimeout(t)) as typeof clearTimeout)
    this.WS = opts.WebSocketImpl ?? globalThis.WebSocket
  }

  // ---- public API -------------------------------------------------------------------

  subscribe(channels: LiveChannel[], onFrame: (f: LiveServerMessage) => void): () => void {
    const sub: Subscriber = { channels: [...new Set(channels)], onFrame }
    this.destroyed = false // a subscribe after close() starts a fresh lazy connection (React StrictMode re-runs effects)
    this.subs.add(sub)
    this.clearIdle()
    const added: string[] = []
    for (const c of sub.channels) {
      const n = this.counts.get(c) ?? 0
      this.counts.set(c, n + 1)
      if (n === 0) added.push(c)
    }
    let refresh = false
    if (this.lastHello) {
      if (this.now() - this.lastHelloAt <= HELLO_REPLAY_MS) sub.onFrame(this.lastHello)
      else {
        // A stale hello would set the new subscriber's clock back by the connection's age.
        this.lastHello = null
        refresh = this.isOpen()
      }
    }
    if (refresh) this.rotate()
    else if (!this.ws && !this.retryTimer && !this.waitingOnline && !this.stopped) this.connect()
    else if (this.isOpen() && added.length) this.syncChannels()

    let done = false
    return () => {
      if (done) return
      done = true
      this.subs.delete(sub)
      for (const c of sub.channels) {
        const n = (this.counts.get(c) ?? 1) - 1
        if (n <= 0) this.counts.delete(c)
        else this.counts.set(c, n)
      }
      if (this.isOpen()) this.syncChannels()
      if (this.subs.size === 0 && !this.destroyed) {
        this.clearIdle()
        this.idleTimer = this.setT(() => this.idleClose(), IDLE_CLOSE_MS)
      }
    }
  }

  getState(): LiveState {
    return this.state
  }

  onStateChange(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }

  close(): void {
    this.destroyed = true
    this.teardown(1000)
    this.clearIdle()
    this.setState({ status: 'closed', connectedSince: null, nextRetryAt: null })
  }

  // ---- internals ---------------------------------------------------------------------

  private setState(patch: Partial<LiveState>): void {
    let changed = false
    for (const k of Object.keys(patch) as (keyof LiveState)[]) {
      if (this.state[k] !== patch[k]) changed = true
    }
    if (!changed) return
    this.state = { ...this.state, ...patch }
    for (const l of [...this.listeners]) l()
  }

  private isOpen(): boolean {
    return !!this.ws && this.state.status === 'open'
  }

  private clearIdle(): void {
    if (this.idleTimer) this.clearT(this.idleTimer)
    this.idleTimer = null
  }

  private idleClose(): void {
    this.idleTimer = null
    if (this.subs.size > 0 || this.destroyed) return
    this.teardown(1000)
    this.attempt = 0
    this.failures = 0
    if (!this.stopped) this.setState({ status: 'closed', connectedSince: null, nextRetryAt: null })
  }

  /** Close the socket and cancel every timer. Does not touch status. */
  private teardown(code: number): void {
    if (this.pingTimer) this.clearT(this.pingTimer)
    if (this.rotateTimer) this.clearT(this.rotateTimer)
    if (this.retryTimer) this.clearT(this.retryTimer)
    this.pingTimer = this.rotateTimer = this.retryTimer = null
    this.waitingOnline = false
    const ws = this.ws
    this.ws = null
    this.sent = new Set()
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
      try {
        ws.close(code)
      } catch {
        // already closed
      }
    }
  }

  private url(): string {
    if (this.opts.url) return this.opts.url
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    return `${proto}://${location.host}${endpoints.live(this.opts.projectId)}`
  }

  private connect(): void {
    if (this.destroyed || this.stopped) return
    this.retryTimer = null
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.waitOnline()
      return
    }
    this.setState({
      status: this.hadSocket ? 'reconnecting' : 'connecting',
      nextRetryAt: null,
    })
    let ws: WebSocket
    try {
      ws = new this.WS(this.url())
    } catch {
      this.onSocketGone(false, 1006)
      return
    }
    this.ws = ws
    this.hadSocket = true
    let opened = false
    ws.onopen = () => {
      if (this.ws !== ws) return
      opened = true
      this.openedAt = this.now()
      this.failures = 0
      this.sent = new Set()
      this.setState({ status: 'open', connectedSince: this.openedAt, nextRetryAt: null })
      this.syncChannels()
      this.schedulePing()
      this.rotateTimer = this.setT(() => this.rotate(), ROTATE_MS)
    }
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return
      this.onMessage(ev.data)
    }
    ws.onerror = () => {
      // A close event always follows; reconnect logic lives there.
    }
    ws.onclose = (ev) => {
      if (this.ws !== ws) return
      this.onSocketGone(opened, ev.code)
    }
  }

  private schedulePing(): void {
    this.pingTimer = this.setT(() => {
      this.send({ v: 1, type: 'ping' })
      this.schedulePing()
    }, PING_MS)
  }

  private send(msg: LiveClientMessage): void {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg))
  }

  /** Send subscribe / unsubscribe for the difference between the channel union and what the socket has. */
  private syncChannels(): void {
    const want = new Set(this.counts.keys())
    const add = [...want].filter((c) => !this.sent.has(c))
    const remove = [...this.sent].filter((c) => !want.has(c))
    if (add.length) this.send({ v: 1, type: 'subscribe', channels: add })
    if (remove.length) this.send({ v: 1, type: 'unsubscribe', channels: remove })
    this.sent = want
  }

  private onMessage(data: unknown): void {
    if (typeof data !== 'string') return
    let f: unknown
    try {
      f = JSON.parse(data)
    } catch {
      return
    }
    if (!f || typeof f !== 'object' || !('v' in f) || !('type' in f)) return
    const frame = f as LiveServerMessage
    if ((frame as { v: unknown }).v !== 1) {
      this.setState({ ignoredFrames: this.state.ignoredFrames + 1 })
      return
    }
    const type = String(frame.type)
    if (type === 'pong') {
      this.setState({ lastFrameAt: this.now() })
      return
    }
    if (!FRAME_TYPES.has(type)) return // unknown types are ignored silently (doc 07 §6 #19)
    if (type === 'hello') {
      this.lastHello = frame
      this.lastHelloAt = this.now()
    }
    this.setState({ lastFrameAt: this.now() })
    for (const s of [...this.subs]) s.onFrame(frame)
    const e = frame as { type: string; close?: boolean; code?: string }
    if (
      type === 'error' &&
      e.close === true &&
      (e.code === 'unauthorized' || e.code === 'forbidden')
    ) {
      this.forbid()
    }
  }

  private forbid(): void {
    this.stopped = true
    this.teardown(1000)
    this.setState({ status: 'forbidden', connectedSince: null, nextRetryAt: null })
  }

  private rotate(): void {
    this.rotateTimer = null
    const ws = this.ws
    if (!ws) return
    this.teardown(1000)
    this.setState({ connectedSince: null })
    this.connect()
  }

  private onSocketGone(wasOpen: boolean, code: number): void {
    const ws = this.ws
    this.ws = null
    this.sent = new Set()
    if (ws) ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
    if (this.pingTimer) this.clearT(this.pingTimer)
    if (this.rotateTimer) this.clearT(this.rotateTimer)
    this.pingTimer = this.rotateTimer = null
    if (this.destroyed || this.stopped) return
    if (wasOpen) {
      if (this.now() - this.openedAt >= STABLE_MS) this.attempt = 0
    } else {
      this.failures++
    }
    this.setState({ status: 'reconnecting', connectedSince: null })

    if (code === 4003) {
      void this.checkThenReconnect()
      return
    }
    if (!wasOpen && this.failures >= FAILS_BEFORE_CHECK) {
      this.failures = 0
      void this.checkThenReconnect()
      return
    }
    this.scheduleReconnect()
  }

  private async checkThenReconnect(): Promise<void> {
    let ok = true
    try {
      ok = await this.opts.checkAccess()
    } catch {
      ok = true
    }
    if (this.destroyed || this.stopped) return
    if (!ok) {
      this.forbid()
      return
    }
    if (!this.ws && !this.retryTimer) this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (this.retryTimer) return
    if (this.subs.size === 0) {
      this.setState({ status: 'closed', nextRetryAt: null })
      return
    }
    const delay = this.random() * Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.attempt)
    this.attempt++
    this.setState({ status: 'reconnecting', nextRetryAt: this.now() + delay })
    this.retryTimer = this.setT(() => this.connect(), delay)
  }

  private waitOnline(): void {
    if (this.waitingOnline) return
    this.waitingOnline = true
    this.setState({ status: 'offline', nextRetryAt: null })
    const on = () => {
      globalThis.removeEventListener?.('online', on)
      if (!this.waitingOnline) return
      this.waitingOnline = false
      this.connect()
    }
    globalThis.addEventListener?.('online', on)
  }
}

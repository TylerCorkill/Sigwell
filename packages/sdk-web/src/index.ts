import type { Properties } from '@analytics/spec'
import { WRITE_KEY_RE, log, resolveConfig, type Config, type Options } from './config'
import { pageContext, pageInfo } from './context'
import { IdbQueue, type Batch, type Queue, type WireEvent } from './queue'
import { peekSession } from './session'
import { Store } from './storage'
import { backoff, batchUrl, buildBody, post } from './transport'
import { uuidv4, uuidv7 } from './uuidv7'

export { DEFAULT_HOST } from './config'
export type { Options as AnalyticsOptions } from './config'
export type { Properties }

export type CallOptions = {
  timestamp?: Date | string
  /** Shallow-merged over the SDK's per-event context (caller wins). */
  context?: Record<string, unknown>
}

const MAX_EVENT_BYTES = 32_768
const GROUP_TYPE_RE = /^[a-z][a-z0-9_]{0,31}$/
const instances = new Map<string, Analytics>()

type Over = { userId?: string; groups?: Record<string, string> }

export class Analytics {
  private on = false
  private cfg!: Config
  private store!: Store
  private q!: Queue
  private halted = false
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private running: Promise<void> | null = null
  private again = false
  private inFlight: number | null = null
  private stops: Array<() => void> = []

  private constructor() {}

  static load(options: Options): Analytics {
    try {
      const key = options?.writeKey
      const existing = typeof key === 'string' ? instances.get(key) : undefined
      if (existing) return existing
      const a = new Analytics()
      if (typeof window === 'undefined' || typeof document === 'undefined') {
        if (options?.debug) console.debug('[pulse] no browser, SDK disabled')
        return a
      }
      if (typeof key !== 'string' || !WRITE_KEY_RE.test(key)) {
        log('invalid writeKey, SDK disabled')
        return a
      }
      a.init(resolveConfig(options))
      instances.set(key, a)
      return a
    } catch (e) {
      log('load failed', e)
      return new Analytics()
    }
  }

  private init(cfg: Config): void {
    this.cfg = cfg
    this.store = new Store()
    this.q = new IdbQueue(cfg.writeKey, cfg.maxQueueSize, cfg.debug)
    this.anonymousId()
    this.on = true
    const listen = (t: EventTarget, type: string, fn: () => void) => {
      t.addEventListener(type, fn)
      this.stops.push(() => t.removeEventListener(type, fn))
    }
    listen(window, 'pagehide', this.hide)
    listen(document, 'visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.hide()
    })
    listen(window, 'online', () => {
      const first = this.q.batches().sort((a, b) => a.nextAttemptAt - b.nextAttemptAt)[0]
      if (first) first.nextAttemptAt = 0
      void this.pump()
    })
    // Records left by an earlier page: send them shortly after load.
    void this.q.ready.then(() => {
      if (this.q.restored > 0 && this.on) {
        const t = setTimeout(() => {
          this.formAll()
          void this.pump()
        }, 1000)
        this.stops.push(() => clearTimeout(t))
      }
    })
  }

  // ---- public API ------------------------------------------------------------------

  track(event: string, properties?: Properties, options?: CallOptions): void {
    this.safe(() => {
      if (typeof event !== 'string' || !event || event.length > 255 || event.startsWith('$')) {
        return log('invalid track event name (non-empty, <= 255 chars, no "$" prefix)')
      }
      this.record('track', { event, properties: { ...properties } }, options, event)
    })
  }

  page(name?: string, properties?: Properties, options?: CallOptions): void {
    this.safe(() => {
      if (name !== undefined && (typeof name !== 'string' || name.length > 255)) {
        return log('invalid page name')
      }
      const { path, url, title, referrer } = pageInfo()
      const props = { path, url, title, ...(referrer ? { referrer } : {}), ...properties }
      this.record(
        'page',
        { ...(name !== undefined ? { name } : {}), properties: props },
        options,
        '$page',
      )
    })
  }

  identify(userId?: string, traits?: Properties, options?: CallOptions): void {
    this.safe(() => {
      if (userId === undefined && traits === undefined)
        return log('identify needs a userId or traits')
      if (userId !== undefined && !validId(userId)) return log('invalid identify userId')
      this.record(
        'identify',
        traits ? { traits: { ...traits } } : {},
        options,
        undefined,
        userId === undefined ? {} : { userId },
        () => userId !== undefined && this.store.set('userId', userId),
      )
    })
  }

  group(
    groupId: string,
    traits?: Properties,
    options?: CallOptions & { groupType?: string },
  ): void {
    this.safe(() => {
      if (!validId(groupId)) return log('invalid groupId')
      const groupType = options?.groupType ?? 'company'
      if (typeof groupType !== 'string' || !GROUP_TYPE_RE.test(groupType)) {
        return log('invalid groupType')
      }
      let groups = this.store.get<Record<string, string>>('groups') ?? {}
      if (!(groupType in groups) && Object.keys(groups).length >= 5) {
        log('too many group types (max 5), group not remembered')
      } else groups = { ...groups, [groupType]: groupId }
      const next = groups
      this.record(
        'group',
        { groupId, groupType, ...(traits ? { traits: { ...traits } } : {}) },
        options,
        undefined,
        { groups: next },
        () => this.store.set('groups', next),
      )
    })
  }

  alias(userId: string, previousId?: string, options?: CallOptions): void {
    this.safe(() => {
      if (!validId(userId)) return log('invalid alias userId')
      if (previousId !== undefined && !validId(previousId)) return log('invalid alias previousId')
      const prev = previousId ?? this.store.get<string>('userId') ?? this.anonymousId()
      this.record('alias', { previousId: prev }, options, undefined, { userId }, () =>
        this.store.set('userId', userId),
      )
    })
  }

  /** Logout: new anonymousId, no userId/groups, seq back to 0, new session. Queued events are untouched. */
  reset(): void {
    this.safe(() => {
      this.store.set('anonymousId', uuidv4())
      this.store.del('userId')
      this.store.del('groups')
      this.store.del('session')
      this.store.set('seq', 0)
    })
  }

  /** Batch everything queued and send now. Resolves when the outbox is empty or waiting on backoff. */
  async flush(): Promise<void> {
    try {
      if (!this.on || this.halted) return
      await this.q.ready
      this.formAll()
      await this.pump()
    } catch (e) {
      log('flush failed', e)
    }
  }

  getAnonymousId(): string {
    try {
      return this.on ? this.anonymousId() : ''
    } catch {
      return ''
    }
  }

  /** Stops timers and listeners and forgets this instance. Queued events stay on the device. */
  destroy(): void {
    this.on = false
    for (const s of this.stops.splice(0)) s()
    if (this.flushTimer) clearTimeout(this.flushTimer)
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.flushTimer = this.retryTimer = null
    if (this.cfg && instances.get(this.cfg.writeKey) === this) instances.delete(this.cfg.writeKey)
  }

  // ---- building events -------------------------------------------------------------

  private safe(fn: () => void): void {
    if (!this.on || this.halted) return
    try {
      fn()
    } catch (e) {
      log(e)
    }
  }

  private anonymousId(): string {
    let id = this.store.get<string>('anonymousId')
    if (!id) this.store.set('anonymousId', (id = uuidv4()))
    return id
  }

  /** Order: timestamp check, sampling, build with candidate seq/session, size check, then commit. */
  private record(
    type: string,
    extra: Record<string, unknown>,
    o: CallOptions | undefined,
    sampleKey?: string,
    over: Over = {},
    commit?: () => void,
  ): void {
    let timestamp = new Date().toISOString()
    if (o?.timestamp !== undefined) {
      const d = new Date(o.timestamp)
      if (isNaN(d.getTime())) return log('invalid timestamp')
      timestamp = d.toISOString()
    }
    let rate: number | undefined
    const r = sampleKey === undefined ? undefined : this.cfg.sampling[sampleKey]
    if (r !== undefined && r < 1) {
      if (Math.random() >= r) return
      rate = r
    }
    const store = this.store
    const now = Date.now()
    const { session, start } = peekSession(store, now)
    const seq = store.get<number>('seq') ?? 0
    const userId = over.userId ?? store.get<string>('userId')
    const groups = over.groups ?? store.get<Record<string, string>>('groups')
    const extraCtx = o?.context && typeof o.context === 'object' ? o.context : {}
    const event: WireEvent = {
      type,
      messageId: uuidv7(now),
      timestamp,
      anonymousId: this.anonymousId(),
      ...(userId ? { userId } : {}),
      ...extra,
      context: {
        ...pageContext(),
        session: start ? { id: session.id, start: true } : { id: session.id },
        seq,
        ...(groups && Object.keys(groups).length ? { groups } : {}),
        ...(rate !== undefined ? { sampling: { rate } } : {}),
        ...extraCtx,
      },
    }
    if (new TextEncoder().encode(JSON.stringify(event)).length > MAX_EVENT_BYTES) {
      return log(`event too large (> ${MAX_EVENT_BYTES} bytes), not sent`)
    }
    commit?.()
    store.set('seq', seq + 1)
    store.set('session', session)
    this.q.add(event)
    if (this.q.pending() >= this.cfg.flushAt) {
      while (this.q.pending() >= this.cfg.flushAt) this.q.form(this.cfg.flushAt)
      void this.pump()
    }
    this.armFlush()
  }

  // ---- flushing --------------------------------------------------------------------

  private formAll(): void {
    while (this.q.form(this.cfg.flushAt));
    this.armFlush()
  }

  /** One timer while `events` is non-empty (or `force`d after losing the tab lock). */
  private armFlush(force = false): void {
    if (this.flushTimer && !this.q.pending() && !force) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (this.flushTimer || !this.on || this.halted || !(force || this.q.pending())) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.q.form(this.cfg.flushAt)
      void this.pump()
      this.armFlush()
    }, this.cfg.flushInterval)
  }

  private armRetry(ms: number): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = null
        void this.pump()
      },
      Math.max(0, Math.ceil(ms)), // fractional jitter must not wake us a hair early
    )
  }

  /** Runs the send loop; concurrent callers share one loop (one request in flight). */
  private pump(): Promise<void> {
    if (!this.on || this.halted) return Promise.resolve()
    if (this.running) {
      this.again = true
      return this.running
    }
    const run = (async () => {
      await this.q.ready
      const body = async () => {
        do {
          this.again = false
          await this.loop()
        } while (this.again && !this.halted)
      }
      const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
      if (locks && typeof locks.request === 'function') {
        const got = await locks.request(
          'pulse-sdk-flush-' + this.cfg.writeKey,
          { ifAvailable: true },
          async (lock) => {
            if (!lock) return false
            await body()
            return true
          },
        )
        if (!got) this.armFlush(true)
      } else await body()
    })()
      .catch((e) => log('send failed', e))
      .finally(() => {
        this.running = null
      })
    return (this.running = run)
  }

  private async loop(): Promise<void> {
    while (!this.halted && this.on) {
      const now = Date.now()
      let due: Batch | undefined
      let next = Infinity
      for (const b of this.q.batches()) {
        if (b.nextAttemptAt <= now) {
          if (!due || b.nextAttemptAt < due.nextAttemptAt) due = b
        } else next = Math.min(next, b.nextAttemptAt)
      }
      if (!due) {
        if (next < Infinity) this.armRetry(next - now)
        return
      }
      await this.sendOne(due)
    }
  }

  private async sendOne(b: Batch): Promise<void> {
    const { q, cfg } = this
    b.attempt++
    q.save(b)
    this.inFlight = b.id
    const body = buildBody(b, b.attempt)
    if (cfg.debug) console.debug('[pulse] send', b.events.length, 'events, attempt', b.attempt)
    let d
    try {
      d = await post(cfg.host, cfg.writeKey, body)
    } finally {
      this.inFlight = null
    }
    if (cfg.debug) console.debug('[pulse] response', d)
    switch (d.k) {
      case 'ok':
        q.remove(b.id)
        for (const r of d.rejected) console.warn('[pulse] rejected', r.code, r.message)
        if (cfg.debug) for (const w of d.warnings) console.debug('[pulse] warning', w)
        break
      case 'split':
        if (b.events.length >= 2) {
          const h = Math.floor(b.events.length / 2)
          q.replace(b.id, [b.events.slice(0, h), b.events.slice(h)])
        } else {
          q.remove(b.id)
          log('event rejected as too large, dropped')
        }
        break
      case 'halt':
        q.remove(b.id)
        log(`write key rejected: ${d.code}`)
        this.halted = true
        if (this.flushTimer) clearTimeout(this.flushTimer)
        if (this.retryTimer) clearTimeout(this.retryTimer)
        this.flushTimer = this.retryTimer = null
        break
      case 'drop':
        q.remove(b.id)
        log(`batch dropped by collector: ${d.code}`)
        break
      case 'retry':
        b.nextAttemptAt = Date.now() + backoff(b.attempt, d.afterSec)
        q.save(b)
        break
    }
  }

  /** pagehide / hidden: synchronous, no awaits. Batches go out by sendBeacon, fire and forget. */
  private hide = (): void => {
    try {
      if (!this.on || this.halted) return
      this.formAll()
      if (typeof navigator.sendBeacon !== 'function') return void this.pump()
      const url = batchUrl(this.cfg.host)
      for (const b of this.q.batches()) {
        if (b.id === this.inFlight) continue
        if (!navigator.sendBeacon(url, buildBody(b, b.attempt + 1, this.cfg.writeKey))) break
        this.q.remove(b.id)
      }
    } catch (e) {
      log(e)
    }
  }
}

function validId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 255
}

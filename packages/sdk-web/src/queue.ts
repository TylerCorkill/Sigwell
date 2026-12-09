import { MemoryQueue } from './queue-memory'

export type WireEvent = Record<string, unknown> & { messageId: string }

export interface EventRecord {
  messageId: string
  enqueuedAt: number
  event: WireEvent
}

/** A frozen batch: retries resend exactly these events (same batch key, 07 §3). */
export interface Batch {
  id: number
  events: WireEvent[]
  /** Number of sends already made. */
  attempt: number
  nextAttemptAt: number
}

/**
 * Two stores: `events` (waiting to be batched) and `outbox` (frozen batches).
 * Reads are synchronous (in-memory mirror); persistence is write-behind.
 */
export interface Queue {
  /** Resolves once persisted records from earlier pages are merged in. */
  readonly ready: Promise<void>
  /** Records merged in from earlier pages (0 until `ready`). */
  readonly restored: number
  /** Events dropped by the maxQueueSize cap since this instance was created. */
  readonly dropped: number
  add(event: WireEvent): void
  /** Events + all outbox events. */
  size(): number
  /** Events not yet in a batch. */
  pending(): number
  form(max: number): Batch | null
  /** Outbox, oldest first. */
  batches(): Batch[]
  save(b: Batch): void
  remove(id: number): void
  replace(id: number, parts: WireEvent[][]): Batch[]
  /** Resolves when all queued writes have reached storage. */
  settled(): Promise<void>
}

const OPEN_TIMEOUT_MS = 1000

/** IndexedDB queue `pulse-sdk-<writeKey>`; degrades to memory-only if IndexedDB is unusable. */
export class IdbQueue extends MemoryQueue {
  private db: IDBDatabase | null = null
  private chain: Promise<void> = Promise.resolve()

  constructor(
    private writeKey: string,
    max: number,
    private debug: boolean,
  ) {
    super(max)
    this.ready = this.open().then(
      (db) => {
        this.db = db
        if (db) return this.load(db)
        if (this.debug) console.debug('[pulse] IndexedDB unavailable, using memory queue')
      },
      () => undefined,
    )
  }

  override settled(): Promise<void> {
    return this.ready.then(() => this.chain)
  }

  private open(): Promise<IDBDatabase | null> {
    return new Promise((resolve) => {
      let done = false
      const finish = (db: IDBDatabase | null) => {
        if (done) return db?.close()
        done = true
        clearTimeout(timer)
        resolve(db)
      }
      const timer = setTimeout(() => finish(null), OPEN_TIMEOUT_MS)
      try {
        if (typeof indexedDB === 'undefined') return finish(null)
        const req = indexedDB.open('pulse-sdk-' + this.writeKey, 1)
        req.onupgradeneeded = () => {
          const db = req.result
          db.createObjectStore('events', { keyPath: 'messageId' }).createIndex(
            'enqueuedAt',
            'enqueuedAt',
          )
          db.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true })
        }
        req.onsuccess = () => finish(req.result)
        req.onerror = req.onblocked = () => finish(null)
      } catch {
        finish(null)
      }
    })
  }

  /** Merge records left by earlier pages (older) under what this page already queued. */
  private load(db: IDBDatabase): Promise<void> {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(['events', 'outbox'], 'readonly')
        const ev = tx.objectStore('events').getAll()
        const ob = tx.objectStore('outbox').getAll()
        tx.oncomplete = () => {
          const have = new Set(this.events.map((r) => r.messageId))
          const old = (ev.result as EventRecord[]).filter((r) => !have.has(r.messageId))
          this.restored = old.length
          this.events = [...old, ...this.events].sort((a, b) => a.enqueuedAt - b.enqueuedAt)
          const ids = new Set(this.box.map((b) => b.id))
          for (const b of ob.result as Batch[]) {
            if (ids.has(b.id)) continue
            this.box.push(b)
            this.restored++
          }
          this.box.sort((a, b) => a.id - b.id)
          this.evict()
          resolve()
        }
        tx.onerror = tx.onabort = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  private write(fn: (tx: IDBTransaction) => void): void {
    this.chain = this.chain
      .then(() => this.ready)
      .then(
        () =>
          new Promise<void>((resolve) => {
            if (!this.db) return resolve()
            try {
              const tx = this.db.transaction(['events', 'outbox'], 'readwrite')
              tx.oncomplete = tx.onerror = tx.onabort = () => resolve()
              fn(tx)
            } catch {
              resolve()
            }
          }),
      )
  }

  protected override persistAdd(rec: EventRecord): void {
    this.write((tx) => tx.objectStore('events').put(rec))
  }

  protected override persistBatch(b: Batch): void {
    const copy = { ...b, events: [...b.events] }
    this.write((tx) => tx.objectStore('outbox').put(copy))
  }

  protected override persistForm(
    delEvents: string[],
    putBatches: Batch[],
    delBatch: number | null,
  ): void {
    const puts = putBatches.map((b) => ({ ...b, events: [...b.events] }))
    this.write((tx) => {
      const events = tx.objectStore('events')
      const outbox = tx.objectStore('outbox')
      for (const id of delEvents) events.delete(id)
      for (const b of puts) outbox.put(b)
      if (delBatch !== null) outbox.delete(delBatch)
    })
  }
}

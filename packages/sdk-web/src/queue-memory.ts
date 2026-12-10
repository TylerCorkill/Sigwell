import type { Batch, EventRecord, Queue, WireEvent } from './queue'

/**
 * In-memory queue. It is also the synchronous mirror that the IndexedDB queue
 * extends: every mutation updates memory first and then calls a `persist*` hook
 * (no-ops here), so the page-hide handler never has to await IndexedDB.
 */
export class MemoryQueue implements Queue {
  ready: Promise<void> = Promise.resolve()
  dropped = 0
  restored = 0
  protected events: EventRecord[] = []
  protected box: Batch[] = []
  private lastId = 0
  private warned = false

  constructor(protected max: number) {}

  size(): number {
    return this.box.reduce((n, b) => n + b.events.length, this.events.length)
  }

  pending(): number {
    return this.events.length
  }

  add(event: WireEvent): void {
    const rec = { messageId: event.messageId, enqueuedAt: Date.now(), event }
    this.events.push(rec)
    this.persistAdd(rec)
    this.evict()
  }

  /** Move the oldest `max` queued events into a new frozen outbox batch. */
  form(max: number): Batch | null {
    const taken = this.events.splice(0, max)
    if (!taken.length) return null
    const b = this.create(taken.map((r) => r.event))
    this.persistForm(
      taken.map((r) => r.messageId),
      [b],
      null,
    )
    return b
  }

  batches(): Batch[] {
    return [...this.box].sort((a, b) => a.id - b.id)
  }

  save(b: Batch): void {
    if (this.box.includes(b)) this.persistBatch(b)
  }

  remove(id: number): void {
    const i = this.box.findIndex((b) => b.id === id)
    if (i < 0) return
    this.box.splice(i, 1)
    this.persistForm([], [], id)
  }

  /** Replace one batch by several new ones (413 split). */
  replace(id: number, parts: WireEvent[][]): Batch[] {
    const i = this.box.findIndex((b) => b.id === id)
    if (i >= 0) this.box.splice(i, 1)
    const created = parts.map((p) => this.create(p))
    this.persistForm([], created, i >= 0 ? id : null)
    return created
  }

  settled(): Promise<void> {
    return Promise.resolve()
  }

  protected create(events: WireEvent[]): Batch {
    this.lastId = Math.max(this.lastId + 1, Date.now())
    const b = { id: this.lastId, events, attempt: 0, nextAttemptAt: Date.now() }
    this.box.push(b)
    return b
  }

  /**
   * Over the cap: drop the oldest events. Batches that were never sent (`attempt === 0`) and
   * queued events may be trimmed, oldest first. A batch that was sent may already be stored
   * (only its ack lost), so it is never trimmed: a shorter retry would get a new batch key and
   * the server would store its events twice. Such batches are dropped whole, last resort.
   */
  protected evict(): void {
    let over = this.size() - this.max
    if (over <= 0) return
    let n = 0
    const trim = (b: Batch, k: number) => {
      b.events.splice(0, k)
      if (b.events.length) this.persistBatch(b)
      else {
        this.box.splice(this.box.indexOf(b), 1)
        this.persistForm([], [], b.id)
      }
    }
    for (const b of this.batches()) {
      if (over <= 0) break
      if (b.attempt > 0) continue
      const k = Math.min(over, b.events.length)
      trim(b, k)
      over -= k
      n += k
    }
    if (over > 0) {
      const gone = this.events.splice(0, over)
      this.persistForm(
        gone.map((r) => r.messageId),
        [],
        null,
      )
      over -= gone.length
      n += gone.length
    }
    for (const b of this.batches()) {
      if (over <= 0) break
      const k = b.events.length
      trim(b, k) // whole batch
      over -= k
      n += k
    }
    this.dropped += n
    if (!this.warned) {
      this.warned = true
      console.warn(`[pulse] queue full, dropped ${n} oldest events`)
    }
  }

  /* eslint-disable @typescript-eslint/no-unused-vars -- no-op hooks, overridden by IdbQueue */
  protected persistAdd(_rec: EventRecord): void {}
  protected persistBatch(_b: Batch): void {}
  /** One logical transaction: delete events, put batches, delete one outbox record. */
  protected persistForm(
    _delEvents: string[],
    _putBatches: Batch[],
    _delBatch: number | null,
  ): void {}
}

const PREFIX = 'pulse:'

/**
 * localStorage-backed key/value store (values are JSON). If localStorage throws on
 * read or write (disabled, Safari private mode, quota) everything lives in memory for
 * the page's lifetime. No cookies are ever written.
 */
export class Store {
  private mem = new Map<string, unknown>()
  private broken = false

  get<T>(key: string): T | undefined {
    if (!this.broken) {
      try {
        const raw = localStorage.getItem(PREFIX + key)
        if (raw === null) this.mem.delete(key)
        else this.mem.set(key, JSON.parse(raw))
      } catch {
        this.broken = true
      }
    }
    return this.mem.get(key) as T | undefined
  }

  set(key: string, value: unknown): void {
    this.mem.set(key, value)
    if (this.broken) return
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(value))
    } catch {
      this.broken = true
    }
  }

  del(key: string): void {
    this.mem.delete(key)
    if (this.broken) return
    try {
      localStorage.removeItem(PREFIX + key)
    } catch {
      this.broken = true
    }
  }
}

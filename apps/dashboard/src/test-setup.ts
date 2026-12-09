import { afterEach } from 'vitest'
import { cleanup, configure } from '@testing-library/react'

// The first test in a file cold-imports the router and lazy pages; on a busy CI runner that can
// exceed Testing Library's default 1 s for findBy*/waitFor.
configure({ asyncUtilTimeout: 5000 })

// Node 26 ships an experimental global `localStorage` that shadows jsdom's and is unusable without
// --localstorage-file. Install a small in-memory Storage when the global is not a working one.
if (typeof (globalThis.localStorage as Storage | undefined)?.clear !== 'function') {
  class MemoryStorage {
    private m = new Map<string, string>()
    get length() {
      return this.m.size
    }
    key(i: number) {
      return [...this.m.keys()][i] ?? null
    }
    getItem(k: string) {
      return this.m.has(k) ? this.m.get(k)! : null
    }
    setItem(k: string, v: string) {
      this.m.set(k, String(v))
    }
    removeItem(k: string) {
      this.m.delete(k)
    }
    clear() {
      this.m.clear()
    }
  }
  Object.defineProperty(globalThis, 'Storage', { value: MemoryStorage, configurable: true })
  Object.defineProperty(globalThis, 'localStorage', {
    value: new MemoryStorage(),
    configurable: true,
  })
}

// jsdom does not implement scrollTo (TanStack Router calls it on navigation).
window.scrollTo = () => {}

afterEach(() => {
  cleanup()
  localStorage.clear()
})

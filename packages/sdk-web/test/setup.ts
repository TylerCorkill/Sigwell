import 'fake-indexeddb/auto'
import { afterEach, vi } from 'vitest'
import { live } from './helpers'

afterEach(() => {
  for (const a of live.splice(0)) a.destroy()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  if (typeof window !== 'undefined') localStorage.clear()
})

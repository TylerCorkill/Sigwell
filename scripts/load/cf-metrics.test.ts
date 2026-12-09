import { describe, expect, it } from 'vitest'
import { classifyR2, gbSeconds } from './cf-metrics.ts'

describe('cf-metrics helpers', () => {
  it('splits R2 operations into class A, class B and free', () => {
    const r = classifyR2([
      { dimensions: { actionType: 'PutObject' }, sum: { requests: 10 } },
      { dimensions: { actionType: 'ListObjects' }, sum: { requests: 2 } },
      { dimensions: { actionType: 'GetObject' }, sum: { requests: 5 } },
      { dimensions: { actionType: 'HeadObject' }, sum: { requests: 1 } },
      { dimensions: { actionType: 'DeleteObject' }, sum: { requests: 99 } },
    ])
    expect(r.classA).toBe(12)
    expect(r.classB).toBe(6)
    expect(r.byAction.DeleteObject).toBe(99)
  })

  it('converts DO active time (us) to GB-s at 128 MB', () => {
    expect(gbSeconds(8_000_000)).toBe(1) // 8 s * 0.125 GB
    expect(gbSeconds(86_400 * 1e6)).toBe(10_800)
  })
})

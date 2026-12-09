import { describe, expect, it } from 'vitest'
import { judge } from './verify-archive.ts'

describe('judge', () => {
  it('needs equality for a complete run', () => {
    expect(judge(100, 100, 0, false).pass).toBe(true)
    expect(judge(99, 100, 0, false).pass).toBe(false)
    expect(judge(101, 100, 0, false).pass).toBe(false)
  })
  it('allows the unacked events for an interrupted run', () => {
    expect(judge(100, 100, 5, true).pass).toBe(true)
    expect(judge(105, 100, 5, true).pass).toBe(true)
    expect(judge(106, 100, 5, true).pass).toBe(false)
    expect(judge(99, 100, 5, true).pass).toBe(false)
    expect(judge(100, 100, 5, true).note).toContain('interrupted')
  })
})

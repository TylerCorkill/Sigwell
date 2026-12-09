import { describe, expect, it } from 'vitest'
import { validateBatchRequest, validateWireEvent } from '@analytics/spec'
import {
  EVENTS_PER_SECOND,
  STORED_EVENT_NAMES,
  TrafficModel,
  makeRng,
  storedName,
} from './traffic-model.ts'

function simulate(seed: number, seconds: number, runId = 'run_test') {
  const model = new TrafficModel({ seed, loadRunId: runId })
  const t0 = Date.parse('2026-12-09T10:00:00Z')
  let t = 0
  const events = []
  for (;;) {
    t += model.nextGapSec()
    if (t > seconds) break
    events.push(model.nextEvent(t0 + t * 1000))
  }
  return events
}

describe('traffic model', () => {
  it('has the 3M/30 days rate', () => {
    expect(EVENTS_PER_SECOND).toBeCloseTo(1.157, 3)
  })

  it('produces 1.157 +- 0.1 events/s over 10,000 simulated seconds and only the listed names', () => {
    const events = simulate(42, 10_000)
    const rate = events.length / 10_000
    expect(Math.abs(rate - 1.157)).toBeLessThan(0.1)
    const names = new Set(events.map(storedName))
    for (const n of names) expect(STORED_EVENT_NAMES).toContain(n)
    // all three kinds show up
    expect(names.has('$page')).toBe(true)
    expect(names.has('$identify')).toBe(true)
    expect(names.has('signed_up')).toBe(true)
  })

  it('is deterministic for a seed', () => {
    expect(simulate(7, 200)).toEqual(simulate(7, 200))
    expect(simulate(7, 200)).not.toEqual(simulate(8, 200))
  })

  it('tags every event with load_run_id and sends an identify right after signed_up', () => {
    const events = simulate(3, 5_000, 'run_abc')
    for (const e of events) {
      const tag =
        e.type === 'identify'
          ? (e.traits as Record<string, unknown>).load_run_id
          : (e as { properties?: Record<string, unknown> }).properties?.load_run_id
      expect(tag).toBe('run_abc')
    }
    for (let i = 0; i < events.length; i++) {
      const e = events[i]!
      if (e.type === 'track' && e.event === 'signed_up') {
        const next = events[i + 1]
        if (next) {
          expect(next.type).toBe('identify')
          expect(next.userId).toBe(e.userId)
        }
      }
    }
  })

  it('mixes new and returning users (about 22% new)', () => {
    const events = simulate(11, 5_000)
    const ids = new Set(events.map((e) => e.anonymousId))
    const share = ids.size / events.length
    expect(share).toBeGreaterThan(0.1)
    expect(share).toBeLessThan(0.35)
  })

  it('builds events the collector schema accepts', () => {
    const events = simulate(5, 300)
    for (const e of events) expect(validateWireEvent(e)).toEqual({ ok: true })
    const body = { sentAt: new Date().toISOString(), batch: events.slice(0, 20) }
    expect(validateBatchRequest(body)).toEqual({ ok: true })
  })

  it('rng is in [0,1)', () => {
    const r = makeRng(1)
    for (let i = 0; i < 1000; i++) {
      const v = r()
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(1)
    }
  })
})

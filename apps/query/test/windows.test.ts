import { describe, expect, it } from 'vitest'
import type { LiveIngestEvent, LiveIngestSummary } from '@analytics/spec'
import { aggregate, bucket10s, bucket5m, utcDay } from '../src/live/windows'

const RECEIVED = 1796742190000 // 2026-12-08T15:03:10.000Z

function ev(over: Partial<LiveIngestEvent> = {}): LiveIngestEvent {
  return {
    messageId: 'm',
    event: '$page',
    ts: RECEIVED - 5000,
    country: 'US',
    weight: 1,
    who: 'anon:abcd1234',
    ...over,
  }
}

function summary(events: LiveIngestEvent[]): LiveIngestSummary {
  return { projectId: 'prj_x', receivedAt: RECEIVED, day: '2026-12-08', events }
}

describe('bucket functions', () => {
  it('floors to 10 s, 5 min and UTC day', () => {
    const ts = 1796742187999 // 15:03:07.999
    expect(bucket10s(ts)).toBe(1796742180)
    expect(bucket5m(ts)).toBe(1796742000)
    expect(utcDay(ts)).toBe('2026-12-08')
    expect(utcDay(Date.UTC(2026, 11, 8, 23, 59, 59, 999))).toBe('2026-12-08')
    expect(utcDay(Date.UTC(2026, 11, 9))).toBe('2026-12-09')
  })
})

describe('aggregate', () => {
  it('puts a 5 s old event into every window', () => {
    const a = aggregate(summary([ev({ ts: 1796742187999 })]))
    expect([...a.live10s.values()]).toEqual([{ bucket: 1796742180, event: '$page', count: 1 }])
    expect([...a.rollup5m.values()]).toEqual([{ bucket: 1796742000, event: '$page', count: 1 }])
    expect([...a.rollupDay.values()]).toEqual([
      { day: '2026-12-08', event: '$page', country: 'US', count: 1 },
    ])
    expect(a.seconds.get(1796742187)?.get('$page')).toBe(1)
    expect(a.lateDays.size).toBe(0)
  })

  it('20 min old: no live_10s and no seconds; 31 d old: rollup_day only', () => {
    const a = aggregate(
      summary([
        ev({ ts: RECEIVED - 20 * 60_000 }),
        ev({ event: 'old', ts: RECEIVED - 31 * 86_400_000 }),
      ]),
    )
    expect(a.live10s.size).toBe(0)
    expect(a.seconds.size).toBe(0)
    expect([...a.rollup5m.values()].map((r) => r.event)).toEqual(['$page'])
    expect(a.rollupDay.size).toBe(2)
    expect(a.lateDays.size).toBe(1)
  })

  it('events 120 s to 15 min old skip the 1 s map', () => {
    const a = aggregate(summary([ev({ ts: RECEIVED - 200_000 })]))
    expect(a.live10s.size).toBe(1)
    expect(a.seconds.size).toBe(0)
  })

  it('applies weights and aggregates identical keys', () => {
    const a = aggregate(summary([ev({ weight: 10 }), ev({ weight: 2.5 })]))
    expect([...a.live10s.values()][0]!.count).toBe(12.5)
    expect([...a.rollupDay.values()][0]!.count).toBe(12.5)
  })

  it('clamps future timestamps to receivedAt + 1 h', () => {
    const a = aggregate(summary([ev({ ts: RECEIVED + 2 * 3_600_000 })]))
    expect(a.clamped).toBe(1)
    expect([...a.rollup5m.values()][0]!.bucket).toBe(bucket5m(RECEIVED + 3_600_000))
    expect([...a.live10s.values()][0]!.bucket).toBe(bucket10s(RECEIVED + 3_600_000))
  })

  it('late days only include days before the receive day', () => {
    const a = aggregate(
      summary([
        ev({ event: '$screen', ts: Date.UTC(2026, 11, 5, 21, 10), country: 'DE' }),
        ev({ ts: RECEIVED + 3_600_000 }),
      ]),
    )
    expect(a.lateDays).toEqual(new Map([['2026-12-05', new Map([['$screen', 1]])]]))
  })
})

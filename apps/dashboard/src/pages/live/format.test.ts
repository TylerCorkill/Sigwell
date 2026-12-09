import { describe, expect, it } from 'vitest'
import {
  decodeHide,
  deltaView,
  formatLag,
  isLate,
  pillView,
  shortDay,
  utcDateTimeIso,
  utcTimeIso,
  validateLiveSearch,
  type PillInput,
} from './format'

describe('formatLag', () => {
  it.each([
    [400, '0.4 s'],
    [1800, '1.8 s'],
    [59_900, '59.9 s'],
    [12 * 60_000, '12 min'],
    [(3 * 60 + 5) * 60_000, '3 h 5 min'],
    [(3 * 24 + 2) * 3_600_000, '3 d 2 h'],
    [-5000, '0 s'],
    [0, '0.0 s'],
  ])('%d ms -> %s', (ms, text) => {
    expect(formatLag(ms)).toBe(text)
  })
})

describe('time helpers', () => {
  it('formats UTC times and dates', () => {
    expect(utcTimeIso('2026-12-08T15:04:03.999Z')).toBe('15:04:03')
    expect(utcDateTimeIso('2026-12-08T15:04:03Z')).toBe('2026-12-08 15:04:03 UTC')
    expect(utcTimeIso('nope')).toBe('—')
  })
  it('shortDay adds the year only when it is not the current one', () => {
    expect(shortDay('2026-12-05', 2026)).toBe('Dec 5')
    expect(shortDay('2025-12-05', 2026)).toBe('Dec 5, 2025')
  })
  it('late means more than 24 h between event time and receipt', () => {
    expect(isLate('2026-12-08T00:00:00Z', '2026-12-07T00:00:00Z')).toBe(false)
    expect(isLate('2026-12-08T00:00:01Z', '2026-12-07T00:00:00Z')).toBe(true)
  })
})

describe('hide param', () => {
  it('decodes the comma-joined, URI-encoded string form', () => {
    expect(decodeHide('%24page,a%2Cb,100%25,dashboard_viewed')).toEqual([
      '$page',
      'a,b',
      '100%',
      'dashboard_viewed',
    ])
  })
  it('keeps names untouched in the array form the router writes back (comma survives)', () => {
    expect(decodeHide(['$page', 'a,b', '100%'])).toEqual(['$page', 'a,b', '100%'])
  })
  it('drops empties, bad escapes and duplicates, and keeps the first 50', () => {
    expect(decodeHide('a,,b,%E0%A4%A,a,c')).toEqual(['a', 'b', 'c'])
    const many = Array.from({ length: 60 }, (_, i) => `e${i}`).join(',')
    const out = decodeHide(many)
    expect(out).toHaveLength(50)
    expect(out[49]).toBe('e49')
  })
  it("accepts what the router's JSON-ish search parser can hand over", () => {
    expect(decodeHide(123)).toEqual(['123'])
    expect(decodeHide(true)).toEqual(['true'])
    expect(decodeHide(undefined)).toEqual([])
    expect(decodeHide({})).toEqual([])
  })
  it('validateLiveSearch keeps range and falls back safely', () => {
    expect(validateLiveSearch({ range: '7d', hide: '%24page,x' })).toEqual({
      range: '7d',
      hide: ['$page', 'x'],
    })
    expect(validateLiveSearch({ range: 'bogus' })).toEqual({ range: '30d', hide: [] })
  })
})

describe('pill precedence', () => {
  const base: PillInput = {
    status: 'open',
    nextRetryAt: null,
    paused: false,
    buffered: 0,
    hasHello: true,
    nowMs: 1_000_000,
  }
  it('1: forbidden wins over everything', () => {
    const v = pillView({ ...base, status: 'forbidden', paused: true, nextRetryAt: 1 })
    expect(v).toMatchObject({ row: 1, tone: 'bad' })
    expect(v.text).toBe("No access to this project's live data · paused")
  })
  it('2: offline', () => {
    expect(pillView({ ...base, status: 'offline' })).toMatchObject({
      row: 2,
      text: 'Offline · waiting for network',
      tone: 'warn',
    })
  })
  it('3: connecting / reconnecting / closed, with the countdown when a retry is scheduled', () => {
    expect(pillView({ ...base, status: 'connecting', hasHello: false }).text).toBe('Connecting…')
    expect(pillView({ ...base, status: 'closed' }).row).toBe(3)
    expect(pillView({ ...base, status: 'reconnecting', nextRetryAt: base.nowMs + 4200 }).text).toBe(
      'Reconnecting… next try in 5 s',
    )
    expect(
      pillView({ ...base, status: 'reconnecting', nextRetryAt: base.nowMs - 10, paused: true })
        .text,
    ).toBe('Reconnecting… next try in 0 s · paused')
  })
  it('3: an open socket without a hello yet still reads "Connecting…"', () => {
    expect(pillView({ ...base, hasHello: false })).toMatchObject({ row: 3, text: 'Connecting…' })
  })
  it('4: paused while open', () => {
    expect(pillView({ ...base, paused: true, buffered: 12 })).toMatchObject({
      row: 4,
      text: 'Paused · buffering 12 events',
      tone: 'warn',
    })
  })
  it('5: connected', () => {
    expect(pillView(base)).toMatchObject({
      row: 5,
      text: 'Connected · protocol v1',
      tone: 'good',
    })
  })
})

describe('deltaView', () => {
  it('formats up, down, new and both-zero', () => {
    expect(deltaView(112.3, 100)).toEqual({ lead: '↑ 12.3%', tone: 'good', comparison: true })
    expect(deltaView(90, 100)).toEqual({ lead: '↓ 10.0%', tone: 'bad', comparison: true })
    expect(deltaView(5, 0)).toEqual({ lead: 'new', tone: 'good', comparison: true })
    expect(deltaView(0, 0)).toEqual({ lead: '—', tone: 'muted', comparison: false })
  })
})

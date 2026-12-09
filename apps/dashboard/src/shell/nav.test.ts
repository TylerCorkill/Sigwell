import { describe, expect, it } from 'vitest'
import { NAV, visibleNav } from './nav'

describe('nav', () => {
  it('has the sql entry in Data as a v1 item', () => {
    expect(NAV.find((i) => i.id === 'sql')).toEqual({
      id: 'sql',
      label: 'SQL',
      group: 'Data',
      phase: 'v1',
      icon: 'sql',
      to: '/p/$projectId/sql',
    })
  })

  it('shows only Analyze and Project in v0', () => {
    const v = visibleNav(NAV)
    expect(v.map((g) => g.group)).toEqual(['Analyze', 'Project'])
    expect(v[0]!.items.map((i) => i.id)).toEqual(['overview', 'live', 'insights'])
    expect(v[1]!.items.map((i) => i.id)).toEqual(['settings'])
  })

  it('flipping sql to v0 reveals the Data group', () => {
    const flipped = NAV.map((i) => (i.id === 'sql' ? { ...i, phase: 'v0' as const } : i))
    expect(visibleNav(flipped).map((g) => g.group)).toEqual(['Analyze', 'Data', 'Project'])
  })
})

import { describe, expect, it } from 'vitest'
import { assignRoles, nextPhase, points, rank, score, tally } from '../shared/rules.js'
import type { Role } from '../shared/protocol.js'

describe('round rules', () => {
  const split = tally(['A', 'A', 'B', null])
  it.each([
    [{ kind: 'citizen' }, 'B', 15],
    [{ kind: 'citizen' }, 'A', 0],
    [{ kind: 'contrarian' }, 'A', 15],
    [{ kind: 'contrarian' }, 'B', 0],
    [{ kind: 'spy', target: 'B' }, 'A', 10],
    [{ kind: 'spy', target: 'A' }, 'B', 0],
    [{ kind: 'gambler' }, 'B', 50],
    [{ kind: 'gambler' }, 'A', 0],
    [{ kind: 'balancer' }, 'B', 30],
    [{ kind: 'balancer' }, null, 0],
  ] as const)('scores %j voting %s as %s', (role, ballot, expected) => {
    expect(points(role, ballot, split)).toBe(expected)
  })
  it('awards 45, 45 and 30 points for a four-to-one vote to the winning citizen, contrarian and spy', () => {
    for (const [majority, minority] of [['A', 'B'], ['B', 'A']] as const) {
      const result = tally([majority, majority, majority, majority, minority])
      expect(points({ kind: 'citizen' }, minority, result)).toBe(45)
      expect(points({ kind: 'contrarian' }, majority, result)).toBe(45)
      expect(points({ kind: 'spy', target: minority }, majority, result)).toBe(30)
      expect(points({ kind: 'balancer' }, majority, result)).toBe(0)
      expect(points({ kind: 'spy', target: minority }, null, result)).toBe(0)
    }
  })
  it('handles ties, unanimous votes, and empty results', () => {
    const tied = tally(['A', 'B'])
    expect(points({ kind: 'balancer' }, 'A', tied)).toBe(30)
    expect(points({ kind: 'citizen' }, 'A', tied)).toBe(0)
    expect(points({ kind: 'contrarian' }, 'A', tied)).toBe(0)
    expect(points({ kind: 'spy', target: 'A' }, 'B', tied)).toBe(0)
    expect(tied).toEqual({ counts: { A: 1, B: 1 }, minority: null, majority: null })
    expect(tally(['A', 'A', null])).toEqual({ counts: { A: 2, B: 0 }, minority: null, majority: 'A' })
    expect(tally([null])).toEqual({ counts: { A: 0, B: 0 }, minority: null, majority: null })
    expect(points({ kind: 'balancer' }, 'A', tally(['A', 'A']))).toBe(0)
    const result = score([{ id: 'a', name: 'A', online: true, ready: true, declaration: 'B', total: 100, role: { kind: 'spy', target: 'B' }, ballot: null }])
    expect(result.entries[0]).toMatchObject({ total: 100, points: 0, ballot: null })
  })
  it('preserves tied places and skips occupied places', () => {
    expect(rank([{ total: 100 }, { total: 0 }, { total: 100 }]).map(player => player.place)).toEqual([1, 1, 3])
  })
  it('deals all five roles every round with five players and rotates the citizen', () => {
    const histories = Array.from({ length: 5 }, (): Role['kind'][] => [])
    for (let round = 0; round < 5; round++) {
      const roles = assignRoles(histories, () => 0.5)
      expect(roles.map(role => role.kind).sort()).toEqual(['balancer', 'citizen', 'contrarian', 'gambler', 'spy'])
      roles.forEach((role, index) => histories[index].push(role.kind))
    }
    for (const history of histories) expect(history.filter(kind => kind === 'citizen')).toHaveLength(1)
  })
  it.each([6, 7, 12, 25, 50])('balances assignment histories with %i players', size => {
    const histories = Array.from({ length: size }, (): Role['kind'][] => [])
    for (let round = 0; round < 10; round++) {
      const roles = assignRoles(histories, () => 0.5)
      expect(roles.filter(role => role.kind === 'citizen').length).toBeGreaterThan(size / 2)
      roles.forEach((role, index) => histories[index].push(role.kind))
      const counts = histories.map(history => history.filter(kind => kind !== 'citizen').length)
      expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1)
    }
  })
  it('restricts transitions to the proper triggers', () => {
    expect(nextPhase('lobby', 'timeout', 0, 5)).toBeNull()
    expect(nextPhase('lobby', 'start', 0, 5)).toBe('role')
    expect(nextPhase('role', 'start', 1, 5)).toBeNull()
    expect(nextPhase('role', 'timeout', 1, 5)).toBe('declare')
    expect(nextPhase('role', 'complete', 1, 5)).toBe('declare')
    expect(nextPhase('declare', 'complete', 1, 5)).toBeNull()
    expect(nextPhase('vote', 'complete', 1, 1)).toBe('final')
    expect(nextPhase('vote', 'timeout', 1, 1)).toBe('final')
    expect(nextPhase('vote', 'complete', 1, 5)).toBe('result')
    expect(nextPhase('declare', 'timeout', 1, 5)).toBe('vote')
    expect(nextPhase('vote', 'timeout', 1, 5)).toBe('result')
    expect(nextPhase('result', 'timeout', 4, 5)).toBe('role')
    expect(nextPhase('result', 'timeout', 5, 5)).toBe('final')
    expect(nextPhase('final', 'start', 5, 5)).toBeNull()
    expect(nextPhase('final', 'rematch', 1, 1)).toBe('role')
    expect(nextPhase('vote', 'rematch', 1, 1)).toBeNull()
    for (const phase of ['lobby', 'role', 'declare', 'vote', 'result'] as const) {
      expect(nextPhase(phase, 'end', 1, 5)).toBe('final')
    }
    expect(nextPhase('final', 'end', 5, 5)).toBeNull()
  })
})

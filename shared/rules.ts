import { choices, specialRoles, type Choice, type Entry, type Phase, type Result, type Role } from './protocol.js'

export const rewards = { citizen: 15, contrarian: 15, spy: 10, gambler: 50, balancer: 30 } as const

export function tally(ballots: readonly (Choice | null)[]) {
  const counts = { A: 0, B: 0 }
  for (const ballot of ballots) if (ballot) counts[ballot]++
  const [small, large]: [Choice, Choice] = counts.A < counts.B ? ['A', 'B'] : ['B', 'A']
  const tied = counts.A === counts.B
  return { counts, minority: !tied && counts[small] > 0 ? small : null, majority: tied ? null : large }
}

export function points(role: Role, ballot: Choice | null, { counts, minority, majority }: ReturnType<typeof tally>) {
  if (!ballot) return 0
  const gap = Math.abs(counts.A - counts.B)
  switch (role.kind) {
    case 'citizen': return ballot === minority ? gap * rewards.citizen : 0
    case 'contrarian': return ballot === majority ? gap * rewards.contrarian : 0
    case 'spy': return role.target === minority ? gap * rewards.spy : 0
    case 'gambler': return counts[ballot] === 1 ? rewards.gambler : 0
    case 'balancer': return gap <= 1 ? rewards.balancer : 0
  }
}

export function score(players: readonly Omit<Entry, 'points'>[]): Result {
  const counts = tally(players.map(player => player.ballot))
  return {
    ...counts,
    entries: players.map(player => {
      const earned = points(player.role, player.ballot, counts)
      return { ...player, points: earned, total: player.total + earned }
    }),
  }
}

type History = readonly Role['kind'][]
export function assignRoles(histories: readonly History[], random: () => number): Role[] {
  const candidates = histories.map((history, index) => ({
    history, index, special: history.filter(kind => kind !== 'citizen').length, tie: random(),
  }))
  candidates.sort((a, b) => a.special - b.special ||
    Number(a.history.at(-1) !== 'citizen' && a.history.length > 0) -
    Number(b.history.at(-1) !== 'citizen' && b.history.length > 0) || a.tie - b.tie)
  const roles: Role[] = histories.map(() => ({ kind: 'citizen' }))
  const count = histories.length === 5
    ? specialRoles.length
    : Math.min(Math.floor((histories.length - 1) / 2), Math.ceil(histories.length / 3))
  const use = Object.fromEntries(specialRoles.map(kind => [kind, 0])) as Record<typeof specialRoles[number], number>
  for (const player of candidates.slice(0, Math.max(0, count))) {
    const options = specialRoles.map(kind => ({
      kind, seen: player.history.filter(previous => previous === kind).length,
      repeat: Number(player.history.at(-1) === kind), tie: random(),
    }))
    options.sort((a, b) => use[a.kind] - use[b.kind] || a.repeat - b.repeat || a.seen - b.seen || a.tie - b.tie)
    const { kind } = options[0]
    use[kind]++
    roles[player.index] = kind === 'spy' ? { kind, target: choices[Math.floor(random() * choices.length)] } : { kind }
  }
  return roles
}

export function nextPhase(phase: Phase, trigger: 'start' | 'timeout' | 'complete' | 'end' | 'rematch', round: number, rounds: number): Phase | null {
  if (trigger === 'end') return phase === 'final' ? null : 'final'
  if (trigger === 'start') return phase === 'lobby' ? 'role' : null
  if (trigger === 'rematch') return phase === 'final' ? 'role' : null
  if (trigger === 'complete' && phase !== 'role' && phase !== 'vote') return null
  switch (phase) {
    case 'role': return 'declare'
    case 'declare': return 'vote'
    case 'vote': return round < rounds ? 'result' : 'final'
    case 'result': return round < rounds ? 'role' : 'final'
    default: return null
  }
}

export function rank<T extends { total: number }>(players: readonly T[]) {
  const sorted = [...players].sort((a, b) => b.total - a.total)
  let place = 0
  return sorted.map((player, index) => {
    if (index === 0 || sorted[index - 1].total !== player.total) place = index + 1
    return { ...player, place }
  })
}

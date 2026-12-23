import type { Prompt } from './prompts.js'

export const choices = ['A', 'B'] as const
export type Choice = typeof choices[number]
export const specialRoles = ['contrarian', 'spy', 'gambler', 'balancer'] as const
export type Role = { kind: 'spy'; target: Choice } | { kind: 'citizen' | 'contrarian' | 'gambler' | 'balancer' }
export type Phase = 'lobby' | 'role' | 'declare' | 'vote' | 'result' | 'final'
export type Settings = { rounds: number; role: number; declare: number; vote: number; result: number }
export const defaults: Settings = { rounds: 1, role: 30, declare: 180, vote: 60, result: 20 }
export type PlayerView = { id: string; name: string; online: boolean; ready: boolean; declaration: Choice | null; total: number }
export type Entry = PlayerView & { role: Role; ballot: Choice | null; points: number }
export type Result = { counts: Record<Choice, number>; minority: Choice | null; majority: Choice | null; entries: Entry[] }
export type GameView = {
  code: string; phase: Phase; gameNumber: number; round: number; deadline: number | null; now: number;
  settings: Settings; ownerId: string; players: PlayerView[]; completed: number | null; result: Result | null;
  endedEarly: boolean; prompt: Prompt | null
}
type RoundRef = { gameNumber: number; round: number }
export type PrivateView = RoundRef & { id: string; role: Role | null; ballot: Choice | null; confirmed: boolean }
export type Session = { code: string; token: string; mode: 'player' }
export type Ack<T = undefined> = (response: { ok: true; data: T } | { ok: false; error: string }) => void
export interface ClientEvents {
  create: (input: { name: string }, ack: Ack<Session>) => void
  join: (input: { code: string; name: string }, ack: Ack<Session>) => void
  resume: (input: { code: string; token: string }, ack: Ack<Session>) => void
  watch: (input: { code: string }, ack: Ack) => void
  ready: (input: { ready: boolean }, ack: Ack) => void
  start: (ack: Ack) => void
  end: (input: Pick<RoundRef, 'gameNumber'>, ack: Ack) => void
  rematch: (input: Pick<RoundRef, 'gameNumber'>, ack: Ack) => void
  confirmRole: (input: RoundRef, ack: Ack) => void
  declare: (input: RoundRef & { choice: Choice }, ack: Ack) => void
  vote: (input: RoundRef & { choice: Choice }, ack: Ack) => void
}
export interface ServerEvents {
  state: (state: GameView) => void
  personal: (state: PrivateView) => void
  replaced: () => void
}

export type Command = Exclude<keyof ClientEvents, 'create'>
export type WireRequest = { id: number; event: Command; input?: unknown }
export type WireResponse =
  | { event: 'state'; data: GameView }
  | { event: 'personal'; data: PrivateView }
  | { event: 'replaced' }
  | { id: number; ok: true; data?: Session }
  | { id: number; ok: false; error: string }

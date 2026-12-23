import { DurableObject } from 'cloudflare:workers'
import { choices, defaults, type Choice, type GameView, type Phase, type PlayerView, type PrivateView, type Result, type Role, type Session, type Settings, type WireResponse } from '../shared/protocol.js'
import { redBlue, type Prompt } from '../shared/prompts.js'
import { assignRoles, nextPhase, score } from '../shared/rules.js'

interface Env {
  ROOMS: DurableObjectNamespace<GameRoom>
  TEST_MODE?: string
  BROWSER_ORIGIN?: string
}
type Player = Omit<PlayerView, 'online'> & {
  token: string; role: Role | null; history: Role['kind'][]; ballot: Choice | null; confirmed: boolean
}
type Room = {
  code: string; ownerId: string; settings: Settings; phase: Phase; round: number;
  deadline: number | null; expires: number | null; players: Player[]; result: Result | null
  endedEarly?: boolean
  gameNumber?: number
  prompt: Prompt | null
}
type ScheduledRoom = Omit<Room, 'prompt'> & { prompts: Prompt[] }
type LegacyChoice = 'RED' | 'BLUE'
type LegacyRole = Exclude<Role, { kind: 'spy' }> | { kind: 'spy'; target: LegacyChoice }
type LegacyVotes = { declaration: LegacyChoice | null; ballot: LegacyChoice | null }
type LegacyPlayer = Omit<Player, keyof LegacyVotes | 'role'> & LegacyVotes & { role: LegacyRole | null }
type LegacyEntry = Omit<Result['entries'][number], keyof LegacyVotes | 'role'> & LegacyVotes & { role: LegacyRole }
type LegacyRoom = Omit<Room, 'prompt' | 'players' | 'result'> & {
  players: LegacyPlayer[]
  result: { counts: Record<LegacyChoice, number>; minority: LegacyChoice | null; majority: LegacyChoice | null; entries: LegacyEntry[] } | null
}
type Identity = { mode: 'watch' } | { mode: 'player'; id: string }
type Change = { identity?: Identity; session?: Session; publish?: boolean }
const day = 24 * 60 * 60 * 1000
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const codePattern = /^[A-HJ-NP-Z2-9]{6}$/
const testSettings = { ...defaults, role: 5, declare: 4, vote: 5, result: 2 }

function random() {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32
}

function upgradeRoom(room: LegacyRoom): Room {
  function choice(value: LegacyChoice): Choice
  function choice(value: LegacyChoice | null): Choice | null
  function choice(value: LegacyChoice | null) { return value === 'RED' ? 'A' : value === 'BLUE' ? 'B' : null }
  function votes(value: LegacyVotes) {
    return { declaration: choice(value.declaration), ballot: choice(value.ballot) }
  }
  function role(value: LegacyRole): Role {
    return value.kind === 'spy' ? { kind: 'spy', target: choice(value.target) } : value
  }
  const result = room.result
  return {
    ...room,
    prompt: room.round > 0 ? redBlue : null,
    players: room.players.map(player => ({ ...player, ...votes(player), role: player.role && role(player.role) })),
    result: result && {
      counts: { A: result.counts.RED, B: result.counts.BLUE },
      minority: choice(result.minority), majority: choice(result.majority),
      entries: result.entries.map(entry => ({ ...entry, ...votes(entry), role: role(entry.role) })),
    },
  }
}

function currentRoom(stored: Room | ScheduledRoom | LegacyRoom): Room {
  if ('prompt' in stored) return stored
  if ('prompts' in stored) {
    const { prompts, ...room } = stored
    // Keep already revealed labels paired with their votes and results.
    return { ...room, prompt: prompts[room.round - 1] ?? null }
  }
  return upgradeRoom(stored)
}

function fail(message: string): never { throw new Error(message) }
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('入力形式が無効です。')
  return value as Record<string, unknown>
}
function nickname(value: unknown) {
  if (typeof value !== 'string') fail('ニックネームを入力してください。')
  const name = value.trim().normalize('NFC')
  if (!name || [...name].length > 20 || /[\p{Cc}\p{Cf}]/u.test(name)) fail('ニックネームは1〜20文字で入力してください。')
  return name
}
function makePlayer(name: string): Player {
  return {
    id: crypto.randomUUID(), token: crypto.randomUUID(), name, ready: false, declaration: null,
    total: 0, role: null, history: [], ballot: null, confirmed: false,
  }
}
function credentials(room: Room, player: Player): Session {
  return { code: room.code, token: player.token, mode: 'player' }
}
function personal(room: Room, player: Player): PrivateView {
  return {
    gameNumber: room.gameNumber ?? 1, round: room.round,
    id: player.id, role: player.role, ballot: player.ballot, confirmed: player.confirmed,
  }
}
function publicPlayer(player: Player, online: boolean): PlayerView {
  const { id, name, ready, declaration, total } = player
  return { id, name, ready, declaration, total, online }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')
    // A TLS-terminating preview proxy can forward the request over HTTP.
    if (origin !== null && origin !== url.origin && origin !== env.BROWSER_ORIGIN) {
      return Response.json({ ok: false, error: 'このURLからはゲームサーバーに接続できません。' }, { status: 403 })
    }
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const body = await request.text()
      if (body.length > 1024) return new Response(null, { status: 413 })
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => alphabet[byte % alphabet.length]).join('')
        const reply = await env.ROOMS.getByName(code).fetch(`https://room.internal/create/${code}`, { method: 'POST', body })
        if (reply.status !== 409) return reply
      }
      return Response.json({ ok: false, error: 'ルームを作成できません。再度お試しください。' }, { status: 503 })
    }
    const code = /^\/api\/rooms\/([^/]+)\/socket$/.exec(url.pathname)?.[1]
    if (code && codePattern.test(code) && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      return env.ROOMS.getByName(code).fetch(new Request('https://room.internal/socket', request))
    }
    return new Response('Not found', { status: 404 })
  },
}

export class GameRoom extends DurableObject<Env> {
  private async read() {
    const stored = await this.ctx.storage.get<Room | ScheduledRoom | LegacyRoom>('room')
    if (!stored) return
    const room = currentRoom(stored)
    if (room.phase === 'lobby') room.settings = this.env.TEST_MODE === '1' ? testSettings : defaults
    if (room !== stored) await this.ctx.storage.put('room', room)
    return room
  }

  private async persist(room: Room) {
    // The SQLite-backed storage transaction commits both state and its next wake-up.
    await this.ctx.storage.transaction(async transaction => {
      await transaction.put('room', room)
      const alarm = room.deadline ?? room.expires
      if (alarm === null) await transaction.deleteAlarm()
      else await transaction.setAlarm(alarm)
    })
  }

  private identity(socket: WebSocket) {
    return socket.deserializeAttachment() as Identity | null
  }

  private online(except?: WebSocket) {
    const ids = new Set<string>()
    for (const socket of this.ctx.getWebSockets()) {
      if (socket === except || socket.readyState !== WebSocket.OPEN) continue
      const identity = this.identity(socket)
      if (identity?.mode === 'player') ids.add(identity.id)
    }
    return ids
  }

  private view(room: Room): GameView {
    const online = this.online()
    return {
      code: room.code, ownerId: room.ownerId, phase: room.phase, gameNumber: room.gameNumber ?? 1, round: room.round, deadline: room.deadline,
      now: Date.now(), settings: room.settings, players: room.players.map(player => publicPlayer(player, online.has(player.id))),
      completed: room.phase === 'vote' ? room.players.filter(player => player.ballot).length : null,
      result: room.result,
      endedEarly: room.endedEarly ?? false,
      prompt: room.prompt,
    }
  }

  private send(socket: WebSocket, response: WireResponse) {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(response))
  }
  private publish(room: Room) {
    const state = this.view(room)
    for (const socket of this.ctx.getWebSockets()) {
      const identity = this.identity(socket)
      if (!identity) continue
      this.send(socket, { event: 'state', data: state })
      if (identity.mode !== 'player') continue
      const player = room.players.find(member => member.id === identity.id)
      if (player) this.send(socket, { event: 'personal', data: personal(room, player) })
    }
  }

  private transition(room: Room, trigger: Parameters<typeof nextPhase>[1], now: number) {
    const shouldScore = room.phase === 'vote' && trigger !== 'end'
    const next = nextPhase(room.phase, trigger, room.round, room.settings.rounds)
    if (!next) return
    if (trigger === 'rematch') {
      room.gameNumber = (room.gameNumber ?? 1) + 1
      room.settings = this.env.TEST_MODE === '1' ? testSettings : defaults
      room.round = 0
      room.endedEarly = false
      for (const player of room.players) {
        player.total = 0
        player.history = []
      }
    }
    room.phase = next
    room.expires = next === 'final' ? now + day : null
    room.deadline = next === 'final' || next === 'lobby' ? null : now + room.settings[next] * 1000
    if (trigger === 'end') {
      room.endedEarly = true
      if (!room.result) {
        for (const player of room.players) {
          player.role = null
          player.ballot = null
          player.declaration = null
          player.confirmed = false
        }
      }
    }
    if (next === 'role') {
      room.round++
      room.prompt = redBlue
      room.result = null
      const roles = assignRoles(room.players.map(player => player.history), random)
      room.players.forEach((player, index) => {
        player.role = roles[index]
        player.history.push(roles[index].kind)
        player.ballot = null
        player.declaration = null
        player.confirmed = false
      })
    }
    if (shouldScore) {
      const online = this.online()
      room.result = score(room.players.map(player => ({
        ...publicPlayer(player, online.has(player.id)), role: player.role!, ballot: player.ballot,
      })))
      for (const entry of room.result.entries) room.players.find(player => player.id === entry.id)!.total = entry.total
    }
  }

  // The persisted phase and deadline guard retries and late commands. Advance in
  // chronological order so a delayed alarm cannot extend the overall session.
  private catchUp(room: Room, now: number) {
    let changed = false
    while (room.deadline !== null && room.deadline <= now) {
      this.transition(room, 'timeout', room.deadline)
      changed = true
    }
    return changed
  }

  async fetch(request: Request) {
    const path = new URL(request.url).pathname
    if (path.startsWith('/create/') && request.method === 'POST') {
      let name: string
      try { name = nickname(record(await request.json()).name) }
      catch (error) { return Response.json({ ok: false, error: (error as Error).message }, { status: 400 }) }
      return this.ctx.blockConcurrencyWhile(async () => {
        if (await this.read()) return new Response(null, { status: 409 })
        const player = makePlayer(name)
        const room: Room = {
          code: path.slice('/create/'.length), ownerId: player.id, settings: this.env.TEST_MODE === '1' ? testSettings : defaults,
          phase: 'lobby', round: 0, deadline: null, expires: Date.now() + day, players: [player], result: null, prompt: null,
        }
        await this.persist(room)
        return Response.json({ ok: true, data: credentials(room, player) })
      })
    }
    if (path !== '/socket' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response(null, { status: 404 })
    const pair = new WebSocketPair()
    this.ctx.acceptWebSocket(pair[1])
    return new Response(null, { status: 101, webSocket: pair[0] })
  }

  private command(room: Room, socket: WebSocket, event: unknown, raw: unknown, now: number): Change {
    const identity = this.identity(socket)
    const input = raw === undefined ? {} : record(raw)
    if (event === 'join' || event === 'resume' || event === 'watch') {
      if (identity) fail('すでにルームに入っています。')
      if (event === 'watch') return { identity: { mode: 'watch' }, publish: true }
      if (event === 'resume') {
        const player = room.players.find(member => member.token === input.token)
        if (!player) fail('再接続できません。')
        return { identity: { mode: 'player', id: player.id }, session: credentials(room, player), publish: true }
      }
      if (room.phase !== 'lobby') fail('ゲームはすでに開始されています。')
      const name = nickname(input.name)
      if (room.players.length >= 50) fail('ルームは満員です。')
      if (room.players.some(player => player.name === name)) fail('このニックネームは使用されています。')
      const player = makePlayer(name)
      room.players.push(player)
      return { identity: { mode: 'player', id: player.id }, session: credentials(room, player), publish: true }
    }
    if (identity?.mode !== 'player') fail('プレイヤー権限が必要です。')
    const player = room.players.find(member => member.id === identity.id)
    if (!player) fail('プレイヤーが見つかりません。')
    const gameNumber = room.gameNumber ?? 1
    // Accept first-game commands from clients already open before this update.
    const expectedGame = input.gameNumber === undefined ? 1 : input.gameNumber
    if (event === 'end' || event === 'rematch') {
      if (room.ownerId !== player.id) fail('作成者だけが操作できます。')
      if (expectedGame !== gameNumber) fail('現在のゲームでは操作できません。')
      if (event === 'rematch') {
        if (room.phase !== 'final') fail('「もう一度遊ぶ」は結果画面から利用できます。')
        if (room.players.length < 5) fail('開始には5人以上必要です。')
        const online = this.online()
        if (!room.players.every(member => online.has(member.id))) fail('全員が再接続するまでお待ちください。')
        this.transition(room, 'rematch', now)
        return { publish: true }
      }
      if (room.phase === 'final') fail('ゲームはすでに終了しています。')
      this.transition(room, 'end', now)
      return { publish: true }
    }
    if (event === 'ready' || event === 'start') {
      if (room.phase !== 'lobby') fail('ロビーでのみ操作できます。')
      if (event === 'ready') {
        if (typeof input.ready !== 'boolean') fail('準備状態が無効です。')
        player.ready = input.ready
      } else {
        if (room.ownerId !== player.id) fail('作成者だけが操作できます。')
        if (room.players.length < 5) fail('開始には5人以上必要です。')
        const online = this.online()
        if (!room.players.every(member => online.has(member.id) && member.ready)) fail('全員の接続と準備完了を待ってください。')
        this.transition(room, 'start', now)
      }
      return { publish: true }
    }
    if (expectedGame !== gameNumber || input.round !== room.round) fail('現在のラウンドでは操作できません。')
    if (event === 'confirmRole' && room.phase === 'role') {
      player.confirmed = true
      if (room.players.every(member => member.confirmed)) {
        this.transition(room, 'complete', now)
        return { publish: true }
      }
      return {}
    }
    if ((event === 'declare' && room.phase === 'declare') || (event === 'vote' && room.phase === 'vote')) {
      if (input.choice !== 'A' && input.choice !== 'B') fail('表示された選択肢を選んでください。')
      if (event === 'declare') player.declaration = input.choice
      else {
        if (player.ballot) fail('投票はすでに確定しています。')
        player.ballot = input.choice
        if (room.players.every(member => member.ballot)) this.transition(room, 'complete', now)
      }
      return { publish: true }
    }
    fail('現在のフェーズでは操作できません。')
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string' || message.length > 4096) { socket.close(1009, 'Invalid message'); return }
    let request: Record<string, unknown>
    try { request = record(JSON.parse(message)) } catch { socket.close(1007, 'Invalid JSON'); return }
    const { id, event, input } = request
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) { socket.close(1008, 'Invalid request ID'); return }
    await this.ctx.blockConcurrencyWhile(async () => {
      const room = await this.read()
      const now = Date.now()
      if (!room || (room.expires !== null && now >= room.expires)) {
        this.send(socket, { id, ok: false, error: 'ルームが見つかりません。' })
        return
      }
      if (this.catchUp(room, now)) {
        await this.persist(room)
        this.publish(room)
      }
      let change: Change
      try { change = this.command(room, socket, event, input, now) }
      catch (error) {
        this.send(socket, { id, ok: false, error: (error as Error).message })
        return
      }
      if (event !== 'watch' && event !== 'resume') await this.persist(room)
      if (change.identity?.mode === 'player') {
        const newId = change.identity.id
        for (const previous of this.ctx.getWebSockets()) {
          const old = this.identity(previous)
          if (previous === socket || old?.mode !== 'player' || old.id !== newId) continue
          previous.serializeAttachment(null)
          this.send(previous, { event: 'replaced' })
          previous.close(1000, 'Session moved')
        }
      }
      if (change.identity) socket.serializeAttachment(change.identity)
      this.send(socket, { id, ok: true, data: change.session })
      if (change.publish) this.publish(room)
      else {
        const identity = this.identity(socket)
        const player = identity?.mode === 'player' && room.players.find(member => member.id === identity.id)
        if (player) this.send(socket, { event: 'personal', data: personal(room, player) })
      }
    })
  }

  async webSocketClose(socket: WebSocket) {
    if (socket.readyState === WebSocket.CLOSING) socket.close(1000, 'Disconnected')
    await this.ctx.blockConcurrencyWhile(async () => {
      const identity = this.identity(socket)
      socket.serializeAttachment(null)
      const room = await this.read()
      if (!room || identity?.mode !== 'player') return
      if (room.phase === 'lobby' && !this.online(socket).has(identity.id)) {
        const player = room.players.find(member => member.id === identity.id)
        if (player) player.ready = false
        await this.persist(room)
      }
      this.publish(room)
    })
  }
  async webSocketError(socket: WebSocket) { await this.webSocketClose(socket) }

  async alarm() {
    await this.ctx.blockConcurrencyWhile(async () => {
      const room = await this.read()
      if (!room) return
      const now = Date.now()
      const changed = this.catchUp(room, now)
      if (room.expires !== null && now >= room.expires) {
        await this.ctx.storage.deleteAll()
        for (const socket of this.ctx.getWebSockets()) socket.close(1000, 'Room expired')
        return
      }
      await this.persist(room)
      if (changed) this.publish(room)
    })
  }
}

import type { Ack, ClientEvents, ServerEvents, Session, WireResponse } from '../shared/protocol.js'

type LinkEvents = ServerEvents & { connect: () => void; disconnect: () => void }
type Listener = (...args: unknown[]) => void
type Reply = Extract<WireResponse, { id: number }>
const unavailable = { ok: false, error: 'サーバーに接続できません。' } as const

export class GameConnection {
  connected = false
  private active = false
  private socket: WebSocket | null = null
  private opening: Promise<WebSocket> | null = null
  private sequence = 0
  private retry: ReturnType<typeof setTimeout> | undefined
  private readonly listeners = new Map<keyof LinkEvents, Set<Listener>>()
  private readonly pending = new Map<number, (reply: Reply | typeof unavailable) => void>()

  on<K extends keyof LinkEvents>(event: K, listener: LinkEvents[K]) {
    const listeners = this.listeners.get(event) ?? new Set()
    listeners.add(listener as Listener)
    this.listeners.set(event, listeners)
    return this
  }
  off<K extends keyof LinkEvents>(event: K, listener: LinkEvents[K]) {
    this.listeners.get(event)?.delete(listener as Listener)
    return this
  }
  private dispatch(event: keyof LinkEvents, data?: unknown) {
    for (const listener of this.listeners.get(event) ?? []) listener(data)
  }

  connect() {
    this.active = true
    if (this.connected) return
    this.connected = true
    this.dispatch('connect')
  }
  disconnect() {
    this.active = false
    clearTimeout(this.retry)
    const socket = this.socket
    this.socket = null
    this.opening = null
    socket?.close()
    this.lost()
  }
  private lost() {
    for (const resolve of this.pending.values()) resolve(unavailable)
    this.pending.clear()
    if (!this.connected) return
    this.connected = false
    this.dispatch('disconnect')
    if (this.active) this.retry = setTimeout(() => this.connect(), 650)
  }

  emit<K extends keyof ClientEvents>(event: K, ...args: Parameters<ClientEvents[K]>) {
    const ack = args.at(-1) as Ack<Session | undefined>
    const input = args.length === 2 ? args[0] : undefined
    void this.send(event, input).then(reply => {
      if (reply.ok) ack({ ok: true, data: reply.data })
      else ack(reply)
    }).catch(() => ack(unavailable))
  }

  private open(code: string) {
    if (this.opening) return this.opening
    const url = new URL(`/api/rooms/${encodeURIComponent(code)}/socket`, location.origin)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(url)
    this.socket = socket
    this.opening = new Promise<WebSocket>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(socket), { once: true })
      socket.addEventListener('close', () => {
        reject(new Error('WebSocket closed'))
        if (socket !== this.socket) return
        this.socket = null
        this.opening = null
        this.lost()
      }, { once: true })
    })
    socket.addEventListener('message', message => {
      if (socket !== this.socket) return
      const frame = JSON.parse(message.data) as WireResponse
      if ('id' in frame) {
        this.pending.get(frame.id)?.(frame)
        this.pending.delete(frame.id)
      } else {
        this.dispatch(frame.event, 'data' in frame ? frame.data : undefined)
      }
    })
    return this.opening
  }

  private async send(event: keyof ClientEvents, input: unknown): Promise<{ ok: true; data?: Session } | typeof unavailable | { ok: false; error: string }> {
    if (event === 'create') {
      const response = await fetch('/api/rooms', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      })
      const result = await response.json() as { ok: true; data: Session } | { ok: false; error: string }
      if (!result.ok) return result
      return this.send('resume', result.data)
    }
    const code = (input as { code?: string } | undefined)?.code
    if (code && this.socket && !this.socket.url.endsWith(`/${encodeURIComponent(code)}/socket`)) {
      const old = this.socket
      this.socket = null
      this.opening = null
      old.close()
    }
    const socket = code ? await this.open(code) : this.socket
    if (socket?.readyState !== WebSocket.OPEN) return unavailable
    const id = ++this.sequence
    return new Promise(resolve => {
      this.pending.set(id, resolve)
      socket.send(JSON.stringify({ id, event, input }))
    })
  }
}

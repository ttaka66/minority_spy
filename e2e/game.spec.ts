import { randomBytes } from 'node:crypto'
import { get } from 'node:http'
import { devices, expect, test, type Page } from '@playwright/test'
import type { GameView, Session, WireResponse } from '../shared/protocol.js'

test('a configured HTTPS preview origin can create a room and upgrade through an HTTP proxy', async ({ request, baseURL }) => {
  const origin = 'https://preview.example.test'
  const data = { name: 'Preview player' }
  const rejected = await request.post('/api/rooms', { data, headers: { Origin: 'https://untrusted.example.test' } })
  expect(rejected.status()).toBe(403)

  const created = await request.post('/api/rooms', { data, headers: { Origin: origin } })
  expect(created.ok()).toBe(true)
  const { data: session } = await created.json() as { data: Session }
  const upgraded = await new Promise<number | undefined>((resolve, reject) => {
    const upgrade = get(new URL(`/api/rooms/${session.code}/socket`, baseURL), {
      headers: {
        Origin: origin,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
      },
    })
    upgrade.on('upgrade', (response, socket) => {
      socket.destroy()
      resolve(response.statusCode)
    })
    upgrade.on('response', response => {
      response.resume()
      resolve(response.statusCode)
    })
    upgrade.on('error', reject)
  })
  expect(upgraded).toBe(101)
})

function capture(page: Page) {
  const messages: WireResponse[] = []
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    messages.push(JSON.parse(payload.toString()) as WireResponse)
  }))
  return messages
}
function assertPublic(messages: WireResponse[]) {
  for (const frame of messages) {
    if (!('event' in frame) || frame.event !== 'state') continue
    for (const player of frame.data.players) {
      expect(Object.keys(player).sort()).toEqual(['declaration', 'id', 'name', 'online', 'ready', 'total'])
    }
    expect(frame.data).not.toHaveProperty('prompts')
    if (['lobby', 'role', 'declare', 'vote'].includes(frame.data.phase)) expect(frame.data.result).toBeNull()
  }
}

test('five players can replay in their room and the spectator follows the new game', async ({ browser }) => {
  const contexts = await Promise.all(Array.from({ length: 6 }, () => browser.newContext({
    ...devices['Pixel 7'],
  })))
  try {
    const [creator, ...other] = await Promise.all(contexts.map(context => context.newPage()))
    const spectator = other.pop()!
    const players = [creator, ...other]
    const streams = players.map(capture)
    const observing = capture(spectator)
    await creator.goto('/')
    await expect(creator.getByText('1ゲーム 約5分')).toBeVisible()
    await creator.getByLabel('ニックネーム').fill('Agent 1')
    await creator.getByRole('button', { name: 'ルームを作成' }).click()
    await expect(creator.getByRole('heading', { name: 'ロビー' })).toBeVisible()
    await expect(creator.getByAltText('ルーム参加用QRコード')).toBeVisible()
    await expect(creator.getByLabel('ラウンド数')).toHaveCount(0)
    const code = await creator.locator('.room-code').innerText()
    // Use real invitation URLs to enter separate storage and connection contexts.
    for (const [index, page] of other.entries()) {
      await page.goto(`/?room=${code}`)
      await page.getByLabel('ニックネーム').fill(`Agent ${index + 2}`)
      await page.getByRole('button', { name: 'ルームに参加' }).click()
      await expect(page.getByRole('heading', { name: 'ロビー' })).toBeVisible()
    }
    await spectator.goto(`/watch?room=${code}`)
    await expect(spectator.getByRole('heading', { name: 'ロビー' })).toBeVisible()
    await expect(spectator.getByText('指定された選択肢が少数派になると、票数差 × 10ポイント。自分の投票先は自由。')).toBeVisible()
    await expect(spectator.getByRole('button', { name: '強制終了' })).toHaveCount(0)
    await expect(other[0].getByRole('button', { name: '強制終了' })).toHaveCount(0)
    await creator.getByRole('button', { name: '強制終了', exact: true }).click()
    const confirmation = creator.getByRole('dialog', { name: 'ゲームを強制終了しますか？' })
    await expect(confirmation).toBeVisible()
    await confirmation.getByRole('button', { name: 'キャンセル' }).click()
    await expect(confirmation).toBeHidden()
    await expect(creator.getByRole('heading', { name: 'ロビー' })).toBeVisible()
    await expect(spectator.getByRole('button', { name: 'ゲーム開始' })).toHaveCount(0)
    await expect(creator.getByRole('button', { name: 'ゲーム開始' })).toBeDisabled()
    await Promise.all(players.map(page => page.getByRole('button', { name: '準備完了', exact: true }).click()))
    await creator.getByRole('button', { name: 'ゲーム開始' }).click()

    expect(observing.filter(frame => 'event' in frame && frame.event === 'state' && frame.data.phase === 'lobby')
      .every(frame => 'event' in frame && frame.event === 'state' && frame.data.prompt === null)).toBe(true)
    await expect(spectator.getByRole('heading', { name: '役職確認', exact: true })).toBeVisible()
    await expect(spectator.getByRole('heading', { name: 'RED / BLUE' })).toBeVisible()
    await Promise.all(players.map(page => page.getByRole('button', { name: '役職を確認した' }).click()))
    await expect(spectator.getByRole('heading', { name: '宣言・交渉' })).toBeVisible()
    await Promise.all(players.map(page => page.getByRole('button', { name: 'RED', exact: true }).click()))
    await expect(spectator.locator('.declarations .red')).toContainText('Agent 1')
    await creator.reload()
    await expect(creator.getByRole('button', { name: 'RED', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(spectator.getByRole('heading', { name: '秘密投票' })).toBeVisible()
    await expect(spectator.getByRole('button', { name: 'RED', exact: true })).toHaveCount(0)
    const citizenIndex = streams.findIndex(stream => stream.some(frame =>
      'event' in frame && frame.event === 'personal' && frame.data.role?.kind === 'citizen'))
    expect(citizenIndex).toBeGreaterThanOrEqual(0)
    await Promise.all(players.map(async (page, index) => {
      await page.getByRole('button', { name: index === citizenIndex ? 'BLUE' : 'RED', exact: true }).click()
      await page.getByRole('button', { name: '投票を確定' }).click()
    }))
    await expect(spectator.getByRole('heading', { level: 1, name: 'ゲーム結果' })).toBeVisible()
    await expect(creator.getByRole('heading', { level: 1, name: 'ゲーム結果' })).toBeVisible()
    const citizen = spectator.getByRole('row').filter({ hasText: `Agent ${citizenIndex + 1}` })
    await expect(citizen.getByRole('cell').nth(2)).toHaveText('RED')
    await expect(citizen.getByRole('cell').nth(3)).toContainText('BLUE')
    await expect(citizen.getByRole('cell').nth(3)).toContainText('変更')
    await expect(citizen.getByRole('cell').nth(4)).toHaveText('+45')
    await expect(spectator.getByRole('row').filter({ hasText: '逆張り屋' }).getByRole('cell').nth(4)).toHaveText('+45')
    await expect(spectator.locator('.scores .blue')).toContainText('1 票')
    const final = observing.findLast(frame => 'event' in frame && frame.event === 'state' && frame.data.phase === 'final')
    expect(final && 'event' in final && final.event === 'state' ? final.data : null)
      .toMatchObject({ phase: 'final', round: 1, deadline: null, settings: { rounds: 1 }, result: { counts: { A: 4, B: 1 } } })
    await expect(spectator.getByLabel('残り時間')).toHaveCount(0)
    await spectator.reload()
    await expect(spectator.getByRole('heading', { name: '投票結果' })).toBeVisible()
    await expect(citizen.getByRole('cell').nth(4)).toHaveText('+45')
    await expect(spectator.locator('.ranking ol li')).toHaveCount(5)
    await expect(spectator.locator('.podium')).toBeVisible()

    await expect(spectator.getByRole('button', { name: 'もう一度遊ぶ' })).toHaveCount(0)
    await expect(other[0].getByRole('button', { name: 'もう一度遊ぶ' })).toHaveCount(0)
    await other[0].reload()
    await expect(other[0].getByRole('heading', { name: 'ゲーム結果' })).toBeVisible()
    await creator.getByRole('button', { name: 'もう一度遊ぶ' }).click()
    await expect(spectator.getByRole('heading', { name: '役職確認', exact: true })).toBeVisible()
    await expect(spectator.getByRole('heading', { name: '投票結果' })).toHaveCount(0)
    const replay = observing.findLast(frame => 'event' in frame && frame.event === 'state' && frame.data.gameNumber === 2)
    const replayState = replay && 'event' in replay && replay.event === 'state' ? replay.data : undefined
    expect(replayState).toMatchObject({ code, gameNumber: 2, round: 1, phase: 'role', result: null, endedEarly: false })
    expect(replayState!.players.map(player => player.id)).toEqual(
      final && 'event' in final && final.event === 'state' ? final.data.players.map(player => player.id) : [],
    )
    expect(replayState!.players.every(player => player.total === 0 && player.declaration === null)).toBe(true)
    await Promise.all(players.map(async page => {
      await expect(page.locator('.role-card')).toContainText('0 PT')
      await page.getByRole('button', { name: '役職を確認した' }).click()
    }))
    await expect(spectator.getByRole('heading', { name: '宣言・交渉' })).toBeVisible()
    expect(observing.some(frame => 'event' in frame && frame.event === 'personal')).toBe(false)
    assertPublic(observing)
    for (const stream of streams) {
      assertPublic(stream)
      const ids = new Set(stream.flatMap(frame => 'event' in frame && frame.event === 'personal' ? [frame.data.id] : []))
      expect(ids.size).toBe(1)
      expect(stream.some(frame => 'event' in frame && frame.event === 'personal' &&
        frame.data.gameNumber === 2 && frame.data.role && frame.data.ballot === null && !frame.data.confirmed)).toBe(true)
    }
  } finally {
    await Promise.all(contexts.map(context => context.close()))
  }
})

type Reply = Extract<WireResponse, { id: number }>
class Peer {
  private sequence = 0
  readonly frames: WireResponse[] = []
  constructor(readonly socket: WebSocket) {
    socket.addEventListener('message', event => this.frames.push(JSON.parse(event.data) as WireResponse))
  }
  async send(event: string, input?: unknown) {
    const id = ++this.sequence
    this.socket.send(JSON.stringify({ id, event, input }))
    const result = () => this.frames.find((frame): frame is Reply => 'id' in frame && frame.id === id)
    await expect.poll(result).toBeTruthy()
    return result()!
  }
  get state(): GameView | undefined {
    const frame = this.frames.findLast(frame => 'event' in frame && frame.event === 'state')
    return frame && 'event' in frame && frame.event === 'state' ? frame.data : undefined
  }
  close() { this.socket.close() }
}

async function peer(origin: string, code: string) {
  const socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/api/rooms/${code}/socket`)
  const client = new Peer(socket)
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  return client
}

test('raw protocol rejects unauthorized, duplicate and late actions and alarms advance with zero connections', async ({ request, baseURL }) => {
  const result = await request.post('/api/rooms', { data: { name: 'Owner' } })
  const { data } = await result.json() as { data: Session }
  const { code, token } = data
  const clients = await Promise.all(Array.from({ length: 6 }, () => peer(baseURL!, code)))
  const [owner, member, observer, ...rest] = clients
  const players = [owner, member, ...rest]
  try {
    expect((await owner.send('resume', { token: 'invalid' })).ok).toBe(false)
    expect((await owner.send('resume', { token })).ok).toBe(true)
    await Promise.all([member, ...rest].map(async (player, index) => {
      expect((await player.send('join', { name: `Member ${index}` })).ok).toBe(true)
    }))
    expect((await observer.send('watch')).ok).toBe(true)
    expect((await observer.send('ready', { ready: true })).ok).toBe(false)
    expect((await member.send('configure', { rounds: 1 })).ok).toBe(false)
    expect((await owner.send('configure', { rounds: 2 })).ok).toBe(false)
    expect((await member.send('start')).ok).toBe(false)
    expect((await owner.send('start')).ok).toBe(false)
    await Promise.all(players.map(async player => expect((await player.send('ready', { ready: true })).ok).toBe(true)))
    expect((await owner.send('start')).ok).toBe(true)
    expect((await owner.send('vote', { round: 1, choice: 'B' })).ok).toBe(false)
    const late = await peer(baseURL!, code)
    clients.push(late)
    expect((await late.send('join', { name: 'Late' })).ok).toBe(false)
    expect((await observer.send('confirmRole', { round: 1 })).ok).toBe(false)
    // No role confirmations. A persisted alarm must open negotiations.
    await expect.poll(() => observer.state?.phase, { timeout: 6500 }).toBe('declare')
    expect((await member.send('declare', { round: 1, choice: 'PURPLE' })).ok).toBe(false)
    await expect.poll(() => observer.state?.phase, { timeout: 5500 }).toBe('vote')
    expect((await member.send('vote', { round: 0, choice: 'A' })).ok).toBe(false)
    expect((await member.send('vote', { round: 1, choice: 'A' })).ok).toBe(true)
    expect((await member.send('vote', { round: 1, choice: 'B' })).ok).toBe(false)
    expect((await observer.send('vote', { round: 1, choice: 'B' })).ok).toBe(false)
    assertPublic(observer.frames)
    expect(observer.frames.some(frame => 'event' in frame && frame.event === 'personal')).toBe(false)
    const deadline = observer.state!.deadline!
    clients.forEach(client => client.close())
    await new Promise(resolve => setTimeout(resolve, Math.max(0, deadline + 2400 - Date.now())))
    const resumed = await peer(baseURL!, code)
    clients.push(resumed)
    expect((await resumed.send('resume', { token })).ok).toBe(true)
    await expect.poll(() => resumed.state?.phase).toBe('final')
    expect(resumed.state!.result!.counts).toEqual({ A: 1, B: 0 })
    expect(resumed.state!.result!.entries.filter(entry => entry.ballot === null).every(entry => entry.points === 0)).toBe(true)
    expect((await resumed.send('vote', { round: 1, choice: 'B' })).ok).toBe(false)
    expect((await resumed.send('rematch', { gameNumber: 1 })).ok).toBe(false)
  } finally {
    clients.forEach(client => client.close())
  }
})

test('only the creator can confirm an early finish and the incomplete round stays private', async ({ page, baseURL }) => {
  await page.goto('/')
  await page.getByLabel('ニックネーム').fill('Owner')
  await page.getByRole('button', { name: 'ルームを作成' }).click()
  const code = await page.locator('.room-code').innerText()
  const clients = await Promise.all(Array.from({ length: 5 }, () => peer(baseURL!, code)))
  const [observer, ...members] = clients
  try {
    expect((await observer.send('watch')).ok).toBe(true)
    await Promise.all(members.map(async (member, index) => {
      expect((await member.send('join', { name: `Member ${index}` })).ok).toBe(true)
      expect((await member.send('ready', { ready: true })).ok).toBe(true)
    }))
    await page.getByRole('button', { name: '準備完了', exact: true }).click()
    await page.getByRole('button', { name: 'ゲーム開始' }).click()

    await expect.poll(() => observer.state?.round).toBe(1)
    await Promise.all([
      page.getByRole('button', { name: '役職を確認した' }).click(),
      ...members.map(async member => expect((await member.send('confirmRole', { round: 1 })).ok).toBe(true)),
    ])
    await expect.poll(() => observer.state?.phase, { timeout: 6000 }).toBe('vote')
    expect((await members[0].send('vote', { round: 1, choice: 'B' })).ok).toBe(true)
    expect((await members[0].send('end')).ok).toBe(false)
    expect((await observer.send('end')).ok).toBe(false)
    expect(observer.state?.phase).toBe('vote')

    await page.getByRole('button', { name: '強制終了', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: '強制終了する' }).click()
    await expect(page.getByRole('status')).toContainText('ゲームを強制終了しました')
    await expect.poll(() => observer.state?.phase).toBe('final')
    expect(observer.state).toMatchObject({ result: null, deadline: null, endedEarly: true })
    expect(observer.state!.players.every(player => player.total === 0)).toBe(true)

    await page.reload()
    await expect(page.getByRole('heading', { level: 1, name: 'ゲーム結果' })).toBeVisible()
    await expect(page.getByRole('status')).toContainText('ゲームを強制終了しました')
    expect((await members[0].send('rematch', { gameNumber: 1 })).ok).toBe(false)
    expect((await observer.send('rematch', { gameNumber: 1 })).ok).toBe(false)
    await page.getByRole('button', { name: 'もう一度遊ぶ' }).click()
    await expect.poll(() => observer.state?.gameNumber).toBe(2)
    expect((await members[0].send('confirmRole', { gameNumber: 1, round: 1 })).ok).toBe(false)
    expect((await members[0].send('confirmRole', { gameNumber: 2, round: 1 })).ok).toBe(true)
  } finally {
    clients.forEach(client => client.close())
  }
})

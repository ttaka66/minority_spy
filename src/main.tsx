import { StrictMode, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { GameConnection } from './connection.js'
import QRCode from 'qrcode'
import { choices, defaults, type Ack, type Choice, type GameView, type Phase, type PrivateView, type Role, type Session, type Settings } from '../shared/protocol.js'
import type { Prompt } from '../shared/prompts.js'
import { rank, rewards } from '../shared/rules.js'
import './style.css'

const socket = new GameConnection()
const url = new URL(location.href)
const watching = url.pathname === '/watch'
const invited = url.searchParams.get('room')?.toUpperCase() ?? ''
const storageKey = 'minority-spy-session'
const phaseName: Record<Phase, string> = { lobby: 'ロビー', role: '役職確認', declare: '宣言・交渉', vote: '秘密投票', result: 'ラウンド結果', final: 'ゲーム結果' }
const roleNames = { citizen: '一般参加者', contrarian: '逆張り屋', spy: 'スパイ', gambler: 'ギャンブラー', balancer: 'バランサー' }
const timedPhases = ['role', 'declare', 'vote'] as const
const phases = [...timedPhases, 'result'] as const

const choiceStyle: Record<Choice, string> = { A: 'red', B: 'blue' }
const choiceIndex: Record<Choice, 0 | 1> = { A: 0, B: 1 }

function choiceName(prompt: Prompt, choice: Choice) {
  return prompt.options[choiceIndex[choice]]
}

function ChoiceLabel({ prompt, choice }: { prompt: Prompt; choice: Choice }) {
  return <span className="choice-label"><span aria-hidden="true">{prompt.emoji[choiceIndex[choice]]}</span>{choiceName(prompt, choice)}</span>
}

function objective(role: Role, prompt?: Prompt) {
  const pair = prompt ? `「${prompt.options[0]}」と「${prompt.options[1]}」` : '2つの選択肢'
  switch (role.kind) {
    case 'citizen': return `${pair}のうち、少数派になった方に投票すると、票数差 × ${rewards.citizen}ポイント。`
    case 'contrarian': return `${pair}のうち、多数派になった方に投票すると、票数差 × ${rewards.contrarian}ポイント。`
    case 'spy': return `${prompt ? `「${choiceName(prompt, role.target)}」` : '指定された選択肢'}が少数派になると、票数差 × ${rewards.spy}ポイント。自分の投票先は自由。`
    case 'gambler': return `${pair}のどちらかに、自分だけが投票すると${rewards.gambler}ポイント。`
    case 'balancer': return `${pair}の票数差が1票以内なら${rewards.balancer}ポイント。`
  }
}

function duration(seconds: number) {
  return seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60}分` : `${seconds}秒`
}

function Rules({ settings }: { settings: Settings }) {
  return <>
    <p>RED か BLUE を公開宣言し、交渉のあと秘密投票します。役職ごとの勝利条件を満たすと得点を獲得します。</p>
    <p>全{settings.rounds}ラウンド ／ {timedPhases.map(phase => `${phaseName[phase]} ${duration(settings[phase])}`).join(' ／ ')}</p>
    <dl>{(Object.keys(roleNames) as Role['kind'][]).map(kind => <div key={kind}>
      <dt>{roleNames[kind]}</dt>
      <dd>{objective(kind === 'spy' ? { kind, target: 'A' } : { kind })}</dd>
    </div>)}</dl>
    <p>5人の場合は各役職を1人ずつ配ります。同数または片方が0票の場合、少数派は存在しません。未投票は0ポイントです。</p>
  </>
}

function EndGame({ enabled, onConfirm }: { enabled: boolean; onConfirm: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  return <>
    <button className="text-button danger-text" disabled={!enabled} onClick={() => dialog.current?.showModal()}>強制終了</button>
    <dialog className="panel end-dialog" ref={dialog} aria-labelledby="end-title" aria-describedby="end-description">
      <h2 id="end-title">ゲームを強制終了しますか？</h2>
      <p id="end-description">全員のゲームが終了します。集計済みの得点で最終順位を表示し、集計前のラウンドは取り消します。</p>
      <form method="dialog" className="actions">
        <button className="secondary" autoFocus>キャンセル</button>
        <button type="button" className="danger-button" onClick={() => { dialog.current?.close(); onConfirm() }}>強制終了する</button>
      </form>
    </dialog>
  </>
}

function restore(): Session | null {
  if (watching) return null
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as Session | null
    return value?.mode === 'player' && (!invited || invited === value.code) ? value : null
  } catch { return null }
}
let session = restore()
function save(value: Session | null) {
  session = value
  if (value) sessionStorage.setItem(storageKey, JSON.stringify(value))
  else sessionStorage.removeItem(storageKey)
}

function Icon({ children }: { children: ReactNode }) {
  return <span className="icon" aria-hidden="true">{children}</span>
}
function Radar() {
  return <div className="radar" aria-hidden="true">
    <div className="radar-grid" />
    <div className="radar-outer" />
    <div className="radar-inner">
      <div className="radar-axis" /><div className="radar-rings" /><div className="radar-sweep" />
      <i className="blip red-blip" /><i className="blip blue-blip" />
      <span className="radar-center">+</span>
    </div>
    <span className="radar-label red-label">RED</span><span className="radar-label blue-label">BLUE</span>
    <div className="radar-scale">270° <span>180°</span> 090°</div>
  </div>
}

function Home({ connected, send, error }: {
  connected: boolean; send: (mode: 'create' | 'join' | 'watch', name: string, code: string) => void; error: string
}) {
  const [mode, setMode] = useState<'create' | 'join' | 'watch'>(watching ? 'watch' : invited ? 'join' : 'create')
  const [code, setCode] = useState(invited)
  const [name, setName] = useState('')
  const [rules, setRules] = useState(false)
  return <main className="shell">
    <header className="top"><a className="wordmark" href="/"><Icon>◎</Icon> MINORITY<span> SPY</span></a>
      <button className="text-button" onClick={() => setRules(value => !value)} aria-expanded={rules}>ゲームルール <span>↗</span></button>
    </header>
    {rules && <section className="panel rules">
      <h2>ゲームルール</h2>
      <Rules settings={defaults} />
    </section>}
    <section className="hero">
      <div className="hero-copy">
        <div className="signal"><span /> LIVE PARTY GAME</div>
        <h1>MINORITY<br /><em>SPY<span>.</span></em></h1>
        <h2>信じるか、裏切るか。</h2>
        <p>RED か BLUE か。秘密の役職を手に、宣言と投票で仕掛けるリアルタイム心理戦。</p>
        <div className="spec"><span><Icon>♙</Icon> 5–50 人</span><span><Icon>◷</Icon> 1ゲーム 約{Math.ceil(timedPhases.reduce((total, phase) => total + defaults[phase], 0) / 60)}分</span><span><Icon>◇</Icon> 1ラウンド</span></div>
      </div>
      <Radar />
    </section>
    <div className="content-grid">
      <section className="panel entry-panel">
        <div className="tabbar" aria-label="入室方法">
          {([['create', 'ルーム作成'], ['join', 'ルーム参加'], ['watch', '観戦']] as const).map(([value, label]) =>
            <button key={value} className={mode === value ? 'active' : ''} aria-pressed={mode === value} onClick={() => setMode(value)}>{label}</button>
          )}
        </div>
        <form onSubmit={(event: FormEvent) => { event.preventDefault(); send(mode, name, code) }}>
          {mode !== 'create' && <label>ルームコード<input required value={code} maxLength={6} minLength={6} autoCapitalize="characters" spellCheck={false} onChange={event => setCode(event.target.value.toUpperCase())} placeholder="例 ABC234" /></label>}
          {mode !== 'watch' && <label>ニックネーム<input required value={name} maxLength={40} autoComplete="off" onChange={event => setName(event.target.value)} placeholder="ゲーム内で使う名前" /></label>}
          <button className="primary" disabled={!connected}>{mode === 'create' ? 'ルームを作成' : mode === 'join' ? 'ルームに参加' : '観戦する'} <span aria-hidden="true">→</span></button>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      </section>
      <section className="panel brief">
        <h2>ゲームの流れ</h2>
        <ol>
          <li><Icon>◇</Icon><div><strong>秘密の役職を確認</strong><p>自分だけの勝利条件を受け取る。</p></div></li>
          <li><Icon>⇄</Icon><div><strong>宣言して交渉</strong><p>選択肢を宣言し、相手の意図を読む。</p></div></li>
          <li><Icon>⊙</Icon><div><strong>秘密投票で決着</strong><p>宣言を守るか、色を変えるか。</p></div></li>
        </ol>
      </section>
    </div>
    <footer><span>MINORITY SPY</span><span><i /> {connected ? 'サーバーに接続済み' : 'サーバーに接続中'}</span></footer>
  </main>
}

function useClock(game: GameView | null) {
  const [offset, setOffset] = useState(0)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (game) setOffset(game.now - Date.now())
  }, [game])
  useEffect(() => {
    const update = () => setNow(Date.now())
    const timer = setInterval(update, 150)
    document.addEventListener('visibilitychange', update)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', update) }
  }, [])
  return game?.deadline ? Math.max(0, Math.ceil((game.deadline - now - offset) / 1000)) : null
}

function inviteLink(game: GameView, watch = false) {
  const target = new URL(watch ? '/watch' : '/', location.origin)
  target.searchParams.set('room', game.code)
  return target.href
}

function Lobby({ game, mine, owner, enabled, action }: {
  game: GameView; mine: PrivateView | null; owner: boolean; enabled: boolean; action: (handle: (ack: Ack) => void) => void
}) {
  const [qr, setQr] = useState('')
  const [copied, setCopied] = useState(false)
  const link = inviteLink(game)
  useEffect(() => {
    let active = true
    QRCode.toDataURL(link, { width: 232, margin: 2 }).then(data => { if (active) setQr(data) }).catch(() => {})
    return () => { active = false }
  }, [link])
  const ready = game.players.filter(player => player.ready && player.online).length
  const me = game.players.find(player => player.id === mine?.id)
  const canStart = game.players.length >= 5 && ready === game.players.length
  return <div className="content-grid">
    <section className="panel lobby-main">
      <div className="section-heading"><h2>参加者</h2><strong>{ready} / {game.players.length} 準備完了</strong></div>
      <ul className="people">{game.players.map(player => <li key={player.id}>
        <span>{player.name}{player.id === mine?.id && '（あなた）'}{player.id === game.ownerId && <small> 作成者</small>}</span>
        <span className={player.online && player.ready ? 'positive' : 'muted'}>{!player.online ? '切断中' : player.ready ? '準備完了' : '準備中'}</span>
      </li>)}</ul>
      {me && <div className="actions">
        <button className={me.ready ? 'secondary' : 'primary'} disabled={!enabled} onClick={() => action(ack => socket.emit('ready', { ready: !me.ready }, ack))}>{me.ready ? '準備を取り消す' : '準備完了'}</button>
        {owner && <button className="primary" disabled={!enabled || !canStart} onClick={() => action(ack => socket.emit('start', ack))}>ゲーム開始</button>}
      </div>}
      <p className="muted">5人以上で、全員の接続と準備が揃うと開始できます。</p>
    </section>
    {mine ? <section className="panel invite">
      <h2>プレイヤーを招待</h2><div className="room-code">{game.code}</div>
      {qr && <img src={qr} width={156} height={156} alt="ルーム参加用QRコード" />}
      <a className="muted invite-url" href={link}>{link}</a>
      <div className="actions">
        <button className="secondary" onClick={() => { void navigator.clipboard?.writeText(link).then(() => setCopied(true)).catch(() => {}) }}>{copied ? 'コピー済み' : '参加リンクをコピー'}</button>
        <a className="secondary" href={inviteLink(game, true)} target="_blank" rel="noreferrer">観戦画面 ↗</a>
      </div>
    </section> : null}
  </div>
}

function Declarations({ game, prompt }: { game: GameView; prompt: Prompt }) {
  return <section className="panel declarations"><div className="section-heading"><h2>公開宣言</h2><span className="muted">未宣言 {game.players.filter(player => !player.declaration).length} 人</span></div>
    <div className="colors">{choices.map(choice => {
      const people = game.players.filter(player => player.declaration === choice)
      return <div className={`color-block ${choiceStyle[choice]}`} key={choice}><strong><ChoiceLabel prompt={prompt} choice={choice} /></strong><b>{people.length}</b><ul>{people.map(player => <li key={player.id}>{player.name}</li>)}</ul></div>
    })}</div>
  </section>
}

function Ranking({ game, final }: { game: GameView; final?: boolean }) {
  const ranked = rank(game.players)
  return <section className="panel ranking reveal">
    <h2>{final ? '最終ランキング' : '累計ランキング'}</h2>
    {final && <div className="podium">{ranked.filter(player => player.place <= 3).map(player =>
      <div key={player.id}><strong>{player.place}位</strong><h3>{player.name}</h3><span>{player.total} PT</span></div>
    )}</div>}
    <ol className="people">{ranked.map(player => <li key={player.id}><span><b>{player.place}位</b> {player.name}</span><strong>{player.total} PT</strong></li>)}</ol>
  </section>
}

function Results({ game, prompt }: { game: GameView; prompt: Prompt }) {
  const result = game.result
  if (!result) return null
  const hasCumulativeScore = game.settings.rounds > 1
  return <section className="panel reveal">
    <h2>投票結果</h2>
    <div className="colors scores">{choices.map(choice =>
      <div key={choice} className={`color-block ${choiceStyle[choice]}`}><strong><ChoiceLabel prompt={prompt} choice={choice} /></strong><b>{result.counts[choice]} 票</b></div>
    )}</div>
    <p>少数派 <strong>{result.minority ? choiceName(prompt, result.minority) : 'なし'}</strong> ／ 多数派 <strong>{result.majority ? choiceName(prompt, result.majority) : 'なし'}</strong> ／ 未投票 {result.entries.filter(entry => !entry.ballot).length} 人</p>
    <div className="table-scroll"><table><thead><tr><th>参加者</th><th>役職</th><th>宣言</th><th>最終票</th><th>得点</th>{hasCumulativeScore && <th>累計</th>}</tr></thead><tbody>
      {result.entries.map(entry => <tr key={entry.id}>
        <td>{entry.name}</td>
        <td>{roleNames[entry.role.kind]}{entry.role.kind === 'spy' && `（${choiceName(prompt, entry.role.target)}）`}</td>
        <td>{entry.declaration ? choiceName(prompt, entry.declaration) : '未宣言'}</td>
        <td>{entry.ballot ? choiceName(prompt, entry.ballot) : '未投票'}{entry.declaration && entry.ballot && entry.declaration !== entry.ballot && <small> 変更</small>}</td>
        <td>+{entry.points}</td>{hasCumulativeScore && <td>{entry.total}</td>}
      </tr>)}
    </tbody></table></div>
  </section>
}

function Play({ game, mine, prompt, enabled, action }: {
  game: GameView; mine: PrivateView | null; prompt: Prompt; enabled: boolean; action: (handle: (ack: Ack) => void) => void
}) {
  const [pick, setPick] = useState<Choice | null>(null)
  const me = game.players.find(player => player.id === mine?.id)
  const round = { gameNumber: game.gameNumber, round: game.round }
  return <div className="content-grid">
    {mine?.role && <section className="panel role-card">
      <span className="signal"><span /> あなたの秘密の役職</span>
      <div className="section-heading"><h2>{roleNames[mine.role.kind]}</h2><strong>{me?.total ?? 0} PT</strong></div>
      <p>{objective(mine.role, prompt)}</p>
      {game.phase === 'role' && <button className="primary" disabled={!enabled || mine.confirmed} onClick={() => action(ack => socket.emit('confirmRole', round, ack))}>{mine.confirmed ? '確認済み' : '役職を確認した'}</button>}
      {(game.phase === 'declare' || game.phase === 'vote') && <>
        <h3>{game.phase === 'declare' ? '投票予定を公開する' : '最終投票を選ぶ'}</h3>
        <div className="colors choice-grid">{choices.map(choice =>
          <button key={choice} aria-label={choiceName(prompt, choice)} className={`choice ${choiceStyle[choice]}`} aria-pressed={(game.phase === 'declare' ? me?.declaration : mine.ballot ?? pick) === choice} disabled={!enabled || Boolean(mine.ballot)} onClick={() => {
            if (game.phase === 'declare') action(ack => socket.emit('declare', { ...round, choice }, ack))
            else setPick(choice)
          }}><ChoiceLabel prompt={prompt} choice={choice} /></button>
        )}</div>
        {game.phase === 'vote' && <button className="primary" disabled={!enabled || !pick || Boolean(mine.ballot)} onClick={() => {
          if (pick) action(ack => socket.emit('vote', { ...round, choice: pick }, ack))
        }}>{mine.ballot ? `${choiceName(prompt, mine.ballot)} に投票済み` : '投票を確定'}</button>}
      </>}
    </section>}
    {game.phase === 'declare' && <Declarations game={game} prompt={prompt} />}
    {game.phase === 'vote' && <section className="panel"><h2>投票完了</h2><div className="big-number">{game.completed} <span>/ {game.players.length} 人</span></div></section>}
    {!mine && game.phase === 'role' && <section className="panel"><h2>役職確認中</h2><p className="muted">プレイヤーが自分の勝利条件を確認しています。</p></section>}
  </div>
}

function App() {
  const [game, setGame] = useState<GameView | null>(null)
  const [mine, setMine] = useState<PrivateView | null>(null)
  const [connected, setConnected] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [spectator, setSpectator] = useState(watching ? invited : '')
  const showingResults = useRef(false)
  const remaining = useClock(game)

  useEffect(() => {
    let watchCode = watching ? invited : ''
    function onConnect() {
      if (session) socket.emit('resume', session, reply => {
        if (!reply.ok) {
          if (reply.error === 'ルームが見つかりません。' || reply.error === '再接続できません。') {
            save(null)
            setMine(null)
            if (showingResults.current) return
            setGame(null)
            setConnected(true)
          }
          setError(reply.error)
        } else setError('')
      })
      else if (watchCode) socket.emit('watch', { code: watchCode }, reply => {
        if (!reply.ok && reply.error === 'ルームが見つかりません。') {
          watchCode = ''
          if (showingResults.current) return
          setSpectator('')
          setError(reply.error)
          setConnected(true)
        }
      })
      else setConnected(true)
    }
    function onDisconnect() { setConnected(false); setBusy(false) }
    function onState(value: GameView) {
      if (showingResults.current && value.phase !== 'final') setError('')
      showingResults.current = value.phase === 'final'
      setGame(value)
      setConnected(true)
      if (watching) watchCode = value.code
    }
    function onReplaced() {
      save(null)
      setMine(null)
      if (showingResults.current) return
      setGame(null)
      setError('別のタブでプレイヤーとして接続しました。')
    }
    socket.on('connect', onConnect).on('disconnect', onDisconnect).on('state', onState).on('personal', setMine).on('replaced', onReplaced)
    socket.connect()
    return () => {
      socket.off('connect', onConnect).off('disconnect', onDisconnect).off('state', onState).off('personal', setMine).off('replaced', onReplaced)
      socket.disconnect()
    }
  }, [])

  function request<T>(send: (ack: Ack<T>) => void, success?: (data: T) => void) {
    if (!socket.connected || busy) return
    setError('')
    setBusy(true)
    const timeout = setTimeout(() => {
      setBusy(false)
      setError('応答がありません。接続を確認してください。')
    }, 5000)
    send(reply => {
      clearTimeout(timeout)
      setBusy(false)
      if (reply.ok) success?.(reply.data)
      else setError(reply.error)
    })
  }
  const enabled = connected && !busy
  if (!game) return <Home connected={enabled} error={error} send={(mode, name, code) => {
    if (mode === 'watch') {
      if (!watching) { location.assign(`/watch?room=${encodeURIComponent(code)}`); return }
      request(ack => socket.emit('watch', { code }, ack), () => setSpectator(code))
    } else {
      request<Session>(ack => {
        if (mode === 'create') socket.emit('create', { name }, ack)
        else socket.emit('join', { code, name }, ack)
      }, value => {
        save(value)
        history.replaceState(null, '', `/?room=${value.code}`)
      })
    }
  }} />

  const { prompt } = game
  const isOwner = mine?.id === game.ownerId
  const currentPlayer = mine?.gameNumber === game.gameNumber && mine.round === game.round ? mine : null
  const allPlayersOnline = game.players.every(player => player.online)
  return <main className={`shell game-shell ${spectator ? 'spectator' : ''}`}>
    <header className="top"><a className="wordmark" href="/"><Icon>◎</Icon> MINORITY<span> SPY</span></a>
      {game.phase !== 'final' && isOwner && <EndGame enabled={enabled} onConfirm={() => request(ack => socket.emit('end', { gameNumber: game.gameNumber }, ack))} />}
      <span className="connection"><i className={connected ? '' : 'offline'} /> {connected || game.phase === 'final' ? (spectator ? '観戦モード' : `ROOM ${game.code}`) : '再接続中'}</span>
    </header>
    <div className="game-heading">
      <div><div className="signal"><span />{game.settings.rounds === 1 || game.phase === 'lobby' ? `ROOM ${game.code}` : `ROUND ${String(game.round).padStart(2, '0')} / ${String(game.settings.rounds).padStart(2, '0')}`}</div><h1>{phaseName[game.phase]}</h1></div>
      {remaining !== null && <div className="clock" aria-label="残り時間"><span>残り時間</span><strong>{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}</strong></div>}
    </div>
    {prompt && game.phase !== 'final' && <section className="panel round-prompt" aria-label="今回のお題">
      <h2>{prompt.question}</h2>
      {(game.phase === 'role' || (spectator && game.phase === 'vote')) && <div className="colors choice-grid">{choices.map(choice =>
        <div className={`color-block ${choiceStyle[choice]}`} key={choice}><ChoiceLabel prompt={prompt} choice={choice} /></div>
      )}</div>}
    </section>}
    {remaining !== null && <div className="timeline">{phases.map(phase => <span key={phase} className={game.phase === phase ? 'current' : ''}>{phaseName[phase]}</span>)}</div>}
    {error && <p className="error" role="alert">{error}</p>}
    {spectator && <details key={game.phase === 'lobby' ? 'lobby-rules' : 'spectator-rules'} className="panel rules spectator-rules" open={game.phase === 'lobby'}>
      <summary>ゲームルール</summary>
      <Rules settings={game.settings} />
    </details>}
    {game.phase === 'lobby' && <Lobby game={game} mine={mine} owner={isOwner} enabled={enabled} action={request} />}
    {prompt && timedPhases.some(phase => phase === game.phase) && <Play key={`${game.gameNumber}-${game.round}-${game.phase}`} game={game} prompt={prompt} mine={currentPlayer} enabled={enabled} action={request} />}
    {prompt && game.phase === 'result' && <div className="content-grid results"><Results game={game} prompt={prompt} /><Ranking game={game} /></div>}
    {game.phase === 'final' && <>
      {game.endedEarly && <p className="end-notice" role="status">ルーム作成者がゲームを強制終了しました。集計済みの得点を表示しています。</p>}
      <div className={prompt && game.result ? 'content-grid results' : undefined}>
        {prompt && game.result && <Results game={game} prompt={prompt} />}
        <Ranking game={game} final />
      </div>
      <div className="actions">
        {isOwner && <button className="primary" disabled={!enabled || !allPlayersOnline || game.players.length < 5}
          onClick={() => request(ack => socket.emit('rematch', { gameNumber: game.gameNumber }, ack))}>もう一度遊ぶ</button>}
        <a className="secondary" href="/" onClick={() => save(null)}>トップに戻る</a>
      </div>
      {isOwner && game.players.length >= 5 && !allPlayersOnline && <p className="muted">全員が再接続すると、もう一度遊べます。</p>}
    </>}
  </main>
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)

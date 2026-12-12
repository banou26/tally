import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { embed, fromRoute, parents, route, targetOf, twitchLink } from './routes'
import type { Target } from './routes'
import origins from './origins.json'
import { useAccount } from './account'
import { Broadcasts, Directory } from './browse'
import { Chat } from './chat/panel'
import { defaults } from './chat/preferences'
import type { Recording, Channel } from './twitch'
import { ClipOptions, LiveRewind, recordingPosition } from './media'
import { Together } from './together'
import { Rail } from './rail'
import { Featured } from './featured'
import { Search, ShieldCheck, TvMinimal, PanelRightClose, PanelRightOpen } from 'lucide-preact'
import './style.css'

const Logo = () => <a class="brand" href="#/" aria-label="Tally home">
  <svg width="30" height="28" viewBox="0 0 30 28" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round">
    <path d="M5 4v20M12 4v20M19 4v20M26 4v20" />
    <path stroke="var(--accent)" d="M2 21 28 7" />
  </svg>Tally
</a>

const Privacy = () => <main class="privacy">
  <h1>Privacy</h1>
  <p>Tally runs in your browser. These services see your IP address and the requests you make. Twitch controls its embedded player, cookies and media delivery.</p>
  <dl>{Object.entries(origins).map(([purpose, hosts]) => <div key={purpose}>
    <dt>{purpose}</dt><dd>{hosts.join(', ')}</dd>
  </div>)}</dl>
  <p>The FKN extension opens Twitch in your browser. Twitch handles sign-in and keeps your session. Tally checks whether you’re signed in and asks permission to read the channel and video cards you open.</p>
  <p>This tab remembers whether to reconnect after a reload. Disconnect clears that choice and your lists in Tally. You stay signed in to Twitch.</p>
  <p>Live rewind uses the FKN extension to control the video already buffered in your player. Tally doesn’t record the stream.</p>
  <p>Copy and open Twitch chat puts your draft on the clipboard. Only Twitch sends the message when you choose Send. Chat history, including any removed text you choose to keep, closes with the channel.</p>
  <p>Watch Together shares your selected Twitch link with the room through FKN. Social shares a link only when you choose to share. Anyone with a room invite can join.</p>
  <a href="#/">Back to Tally</a>
</main>

const WatchLink = ({ target, small = false }: { target: Target, small?: boolean }) => {
  const dialog = useRef<HTMLDialogElement>(null)
  if (window === window.top) return <a href={twitchLink(target)} target="_blank" rel="noreferrer">
    {small ? 'Open on Twitch' : 'Twitch ↗'}
  </a>
  return <>
    <button onClick={() => dialog.current?.showModal()}>Twitch link</button>
    <dialog ref={dialog}>
      <form method="dialog">
        <label>Watch URL<input readOnly value={twitchLink(target)} onFocus={event => event.currentTarget.select()} /></label>
        <button>Close</button>
      </form>
    </dialog>
  </>
}

const Player = ({ target, mount }: { target: Target, mount: (element: HTMLIFrameElement | null) => void }) => {
  const box = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState<boolean>()
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWide((entry?.contentRect.width ?? 0) >= 400))
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [])
  return <div class="player" ref={box}>
    {/* Reusing a frame across sources adds a second history entry for each selection. */}
    {wide ? <iframe ref={mount} key={route(target)} title="Twitch player" allow="autoplay; fullscreen; picture-in-picture" allowFullScreen
      src={embed(target, parents())} /> : wide === false &&
      <WatchLink target={target} small />}
  </div>
}

const App = () => {
  const [player, setPlayer] = useState<HTMLIFrameElement | null>(null)
  const [recording, setRecording] = useState<Recording>()
  const archive = recording?.target
  const [showChat, setShowChat] = useState(true)
  const [prefs, setPrefs] = useState(defaults)
  const [lists, setLists] = useState<Partial<Record<'live' | 'following', Channel[]>>>({})
  const { session, controls, chatSignIn, disconnect } = useAccount(() => setLists({}))
  const [hash, setHash] = useState(location.hash)
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const target = fromRoute(hash)
  const watchClass = ['watch', prefs.left && 'left', prefs.theater && 'theater', !showChat && 'hide-chat'].filter(Boolean).join(' ')
  const following = hash === '#/following'
  const home = !hash || hash === '#/' || following
  useEffect(() => {
    const change = () => {
      setRecording(undefined)
      setHash(location.hash)
      setInput('')
      setError('')
    }
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  useEffect(() => { document.title = target ? target.id + ' · Tally' : 'Tally' }, [hash])
  const open = () => {
    const next = targetOf(input)
    if (next) {
      location.hash = route(next)
      setInput('')
      setError('')
    } else setError('Enter a channel name or Twitch link.')
  }
  const form = <form class="open" onSubmit={event => { event.preventDefault(); open() }}>
    <input aria-label="Channel or Twitch link" autoCapitalize="off" spellcheck={false} autoComplete="off"
      value={input} onInput={event => { setInput(event.currentTarget.value); setError('') }}
      placeholder="Channel name or Twitch link" />
    <button aria-label="Open" title="Open channel or link"><Search size={20} /></button>
  </form>
  return <>
    <header>
      <div class="navigation"><Logo /><a href="#/" aria-current={home ? 'page' : undefined}>Browse</a></div>
      {form}
      <nav>
        <a href="#/privacy" aria-label="Privacy" title="Privacy"><ShieldCheck size={19} /></a>
        <Together target={archive ?? target} />
        {controls}
      </nav>
    </header>
    <div class="layout">
      {hash !== '#/privacy' && !(target && prefs.theater) && <Rail session={session} current={target} lists={lists} />}
      <div class="content">
        {home && (session ? <Directory key={following ? 'following' : 'browse'} session={session} expire={disconnect} following={following}
          remember={(list, rows) => setLists(old => ({ ...old, [list]: rows }))} /> : <Featured />)}
        {target && <main class={watchClass}>
          <article>
            <Player target={archive ?? target} mount={setPlayer} />
            <div class="toolbar">
              <span class="channel-icon"><TvMinimal size={23} /></span>
              <h1>{target.kind === 'video' ? 'Video ' : target.kind === 'clip' ? 'Clip ' : ''}{target.id}</h1>
              {archive && <button class="primary" onClick={() => setRecording(undefined)}>Return to live</button>}
              {player && target.kind === 'live' && !archive && <LiveRewind key={target.id} iframe={player} />}
              {session && target.kind === 'clip' && <ClipOptions key={target.id} id={target.id} session={session} />}
              {target.kind === 'live' && <button class="chat-visibility" title={showChat ? 'Hide chat' : 'Show chat'}
                aria-label={showChat ? 'Hide chat' : 'Show chat'} onClick={() => setShowChat(!showChat)}>
                {showChat ? <PanelRightClose size={18} /> : <PanelRightOpen size={18} />}
              </button>}
              <div class="external"><WatchLink target={archive ?? target} /></div>
            </div>
            {recording && <div class="recording">
              <p>Recording · {recording.title || recording.target.id}</p>
              <div class="tabs">{[30, 300].map(back => {
                const position = recordingPosition(recording, back)
                return position && <button key={back} onClick={() => setRecording({ ...recording, target: position })}>
                  {back === 30 ? 'Last 30 seconds' : 'Last 5 minutes'}
                </button>
              })}</div>
            </div>}
            {session && target.kind === 'live' && <Broadcasts key={target.id} select={setRecording}
              session={session} expire={disconnect} login={target.id} />}
          </article>
          {target.kind === 'live' && <Chat key={target.id} login={target.id} session={session} signIn={chatSignIn}
            prefs={prefs} change={setPrefs} />}
        </main>}
        {hash === '#/privacy' && <Privacy />}
        {!home && !target && hash !== '#/privacy' && <main class="home">
          <h1>Link unavailable</h1>
          <a href="#/">Open a channel</a>
        </main>}
      </div>
    </div>
    {error && <div role="alert">{error}</div>}
  </>
}

render(<App />, document.getElementById('app')!)

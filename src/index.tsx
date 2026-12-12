import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { embed, fromRoute, parents, route, targetOf, twitchLink } from './routes'
import type { Target } from './routes'
import origins from './origins.json'
import { Account } from './account'
import type { Session } from './auth'
import { Broadcasts, Directory } from './browse'
import { Chat } from './chat/panel'
import { defaults } from './chat/preferences'
import { SaveClip } from './media'
import { Together } from './together'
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
  <p>Sign-in and chat stay in memory. Twitch receives messages you send. Chat history closes with the channel. If you choose to show removed text, it lasts only in the open chat.</p>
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

const Player = ({ target }: { target: Target }) => {
  const box = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState<boolean>()
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWide((entry?.contentRect.width ?? 0) >= 400))
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [])
  return <div class="player" ref={box}>
    {/* Reusing a frame across sources adds a second history entry for each selection. */}
    {wide ? <iframe key={route(target)} title="Twitch player" allow="autoplay; fullscreen; picture-in-picture" allowFullScreen
      src={embed(target, parents())} /> : wide === false &&
      <WatchLink target={target} small />}
  </div>
}

const App = () => {
  const [archive, setArchive] = useState<Target>()
  const [prefs, setPrefs] = useState(defaults)
  const [session, setSession] = useState<Session>()
  const expire = () => setSession(undefined)
  const [hash, setHash] = useState(location.hash)
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const target = fromRoute(hash)
  const home = !hash || hash === '#/'
  useEffect(() => {
    const change = () => {
      setArchive(undefined)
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
    <button class="primary">Open</button>
  </form>
  return <>
    <header>
      <Logo />
      {!home && form}
      <nav><a href="#/privacy">Privacy</a><Together target={archive ?? target} /><Account session={session} onChange={setSession} /></nav>
    </header>
    {home ? <><main class={session ? "quick" : "home"}>
      {!session && <h1>What’s on Twitch?</h1>}
      {form}
      {!session && <p>Try <a href="#/live/twitchdev">TwitchDev</a></p>}
    </main>{session && <Directory session={session} expire={expire} />}</> : target ? <main class={'watch' + (prefs.left ? ' left' : '') + (prefs.theater ? ' theater' : '')}>
      <article>
        <Player target={archive ?? target} />
        <div class="toolbar">
          <h1>{target.kind === 'video' ? 'Video ' : target.kind === 'clip' ? 'Clip ' : ''}{target.id}</h1>
          {archive && <button class="primary" onClick={() => setArchive(undefined)}>Return to live</button>}
          {session && target.kind === 'clip' && <SaveClip key={target.id} id={target.id} session={session} expire={expire} />}
          <div class="external"><WatchLink target={archive ?? target} /></div>
        </div>
        {session && target.kind === 'live' && <Broadcasts rewind={setArchive} session={session} expire={expire} login={target.id} />}
      </article>
      {target.kind === 'live' && <Chat key={target.id} login={target.id} session={session} prefs={prefs} change={setPrefs} />}
    </main> : hash === '#/privacy' ? <Privacy /> : <main class="home"><h1>Link unavailable</h1><a href="#/">Open a channel</a></main>}
    {error && <div role="alert">{error}</div>}
  </>
}

render(<App />, document.getElementById('app')!)

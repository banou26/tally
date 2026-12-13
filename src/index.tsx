import { render } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { fromRoute, route, targetOf, twitchLink } from './routes'
import type { Target } from './routes'
import origins from './origins.json'
import { useAccount } from './account'
import { Broadcasts, Directory } from './browse'
import { Chat } from './chat/panel'
import { defaults } from './chat/preferences'
import type { Recording, Channel } from './twitch'
import { recordingPosition } from './media'
import { Player } from './player/player'
import { playerAudio } from './player/audio'
import { ambientDefaults } from './player/ambient'
import type { DirectVideo } from './player/player'
import { sourceLink } from './player/source'
import { Together } from './together'
import { watchParty } from './party'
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
  <p>Tally runs in your browser. These services see your IP address and the requests you make. Twitch controls sign-in and the media it makes available.</p>
  <dl>{Object.entries(origins).map(([purpose, hosts]) => <div key={purpose}>
    <dt>{purpose}</dt><dd>{hosts.join(', ')}</dd>
  </div>)}</dl>
  <p>The FKN extension opens Twitch in your browser. Twitch handles sign-in and keeps your session. Tally checks whether you’re signed in and asks permission to read the channel and video cards you open.</p>
  <p>This tab remembers whether to reconnect after a reload. Disconnect clears that choice and your lists in Tally. You stay signed in to Twitch.</p>
  <p>Tally requests public playback data, live playlists and video segments through FKN. Twitch serves the stream from hosts under ttvnw.net. Playback links stay out of the address bar and room messages.</p>
  <p>Copy and open Twitch chat puts your draft on the clipboard. Only Twitch sends the message when you choose Send. Chat history, including any removed text you choose to keep, closes with the channel.</p>
  <p>Watch Together shares the leader’s Twitch link, position, speed and pause state with the room through FKN. Live streams use broadcast timestamps when available. Entered media links and their timing stay private. Social shares a link only when you choose to share. Anyone with a room invite can join.</p>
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

const App = () => {
  const [direct, setDirect] = useState<DirectVideo>()
  const [recording, setRecording] = useState<Recording>()
  const archive = recording?.target
  // A recording with live chat keeps the channel hash. Selecting it again sends no hashchange.
  const returnLive = () => setRecording(undefined)
  const select = (next: string) => {
    if (location.hash === next) returnLive()
    else location.hash = next
  }
  const [watch] = useState(() => watchParty(select))
  const [audio] = useState(playerAudio)
  const [ambient, setAmbient] = useState(ambientDefaults)
  const [showChat, setShowChat] = useState(true)
  const [prefs, setPrefs] = useState(defaults)
  const [lists, setLists] = useState<Partial<Record<'live' | 'following', Channel[]>>>({})
  const { session, controls, chatSignIn, disconnect } = useAccount(() => setLists({}))
  const [hash, setHash] = useState(location.hash)
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const target = fromRoute(hash)
  const selected = direct ?? archive ?? target
  const playerKey = selected && (selected.kind === 'direct' ? selected.sequence : selected.kind + '/' + selected.id)
  const mediaTitle = direct?.source.type === 'hls' ? 'HLS stream' : 'MP4 video'
  const watchClass = ['watch', prefs.left && 'left', prefs.theater && 'theater', !showChat && 'hide-chat'].filter(Boolean).join(' ')
  const following = hash === '#/following'
  const home = !direct && (!hash || hash === '#/' || following)
  useEffect(() => {
    const change = () => {
      setDirect(undefined)
      setRecording(undefined)
      setHash(location.hash)
      setInput('')
      setError('')
    }
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  useLayoutEffect(() => {
    document.title = direct ? mediaTitle + ' · Tally' : target ? target.id + ' · Tally' : 'Tally'
  }, [hash, direct])
  // A manual theater toggle lasts for this selection, including seeks and reconnects.
  useLayoutEffect(() => {
    if (playerKey) setPrefs(old => old.theater === old.autoTheater ? old : { ...old, theater: old.autoTheater })
  }, [playerKey])
  const open = () => {
    const next = targetOf(input)
    if (next) select(route(next))
    else {
      const source = sourceLink(input.trim())
      if (!source) return setError('Enter a channel, Twitch link, or HTTPS media link.')
      // A return from private playback can restore the last channel, never the direct URL.
      if (location.hash) history.pushState(null, '', location.pathname + location.search)
      setHash('')
      setRecording(undefined)
      setDirect(old => ({ kind: 'direct', source, sequence: (old?.sequence ?? 0) + 1 }))
    }
    setInput('')
    setError('')
  }
  const form = <form class="open" onSubmit={event => { event.preventDefault(); open() }}>
    <input aria-label="Channel or Twitch link" aria-description="Also accepts direct HTTPS links to HLS and MP4."
      autoCapitalize="off" spellcheck={false} autoComplete="off"
      value={input} onInput={event => { setInput(event.currentTarget.value); setError('') }}
      placeholder="Channel or Twitch link" />
    <button aria-label="Open" title="Open channel or link"><Search size={20} /></button>
  </form>
  return <>
    <header>
      <div class="navigation"><Logo /><a href="#/" aria-current={home ? 'page' : undefined}>Browse</a></div>
      {form}
      <nav>
        <a href="#/privacy" aria-label="Privacy" title="Privacy"><ShieldCheck size={19} /></a>
        <Together target={archive ?? target} watch={watch} />
        {controls}
      </nav>
    </header>
    <div class="layout">
      {hash !== '#/privacy' && !(selected && prefs.theater) && <Rail session={session} current={target} lists={lists}
        reselect={archive ? returnLive : undefined} />}
      <div class="content">
        {home && (session ? <Directory key={following ? 'following' : 'browse'} session={session} expire={disconnect} following={following}
          remember={(list, rows) => setLists(old => ({ ...old, [list]: rows }))} /> : <Featured />)}
        {selected && <main class={watchClass}>
          <article>
            <Player target={selected} key={playerKey} party={watch.party} audio={audio}
              ambient={ambient} onAmbient={setAmbient}
              prefs={prefs} change={patch => setPrefs(old => ({ ...old, ...patch }))}
              watchLink={selected.kind !== 'direct' && <WatchLink target={selected} small />} />
            <div class="toolbar">
              <span class="channel-icon"><TvMinimal size={23} /></span>
              <h1>{target ? (target.kind === 'video' ? 'Video ' : target.kind === 'clip' ? 'Clip ' : '') + target.id : mediaTitle}</h1>
              {archive && <button class="primary" onClick={returnLive}>Return to live</button>}
              {target?.kind === 'live' && <button class="chat-visibility" title={showChat ? 'Hide chat' : 'Show chat'}
                aria-label={showChat ? 'Hide chat' : 'Show chat'} onClick={() => setShowChat(!showChat)}>
                {showChat ? <PanelRightClose size={18} /> : <PanelRightOpen size={18} />}
              </button>}
              {selected.kind !== 'direct' && <div class="external"><WatchLink target={selected} /></div>}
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
            {session && target?.kind === 'live' && <Broadcasts key={target.id} select={setRecording}
              session={session} expire={disconnect} login={target.id} />}
          </article>
          {target?.kind === 'live' && <Chat key={target.id} login={target.id} session={session} signIn={chatSignIn}
            prefs={prefs} change={setPrefs} />}
        </main>}
        {hash === '#/privacy' && <Privacy />}
        {!home && !selected && hash !== '#/privacy' && <main class="home">
          <h1>Link unavailable</h1>
          <a href="#/">Open a channel</a>
        </main>}
      </div>
    </div>
    {error && <div role="alert">{error}</div>}
  </>
}

render(<App />, document.getElementById('app')!)

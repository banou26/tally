import { useEffect, useState } from 'preact/hooks'
import type { Session } from './auth'
import type { Channel, Library, Listing, Recording } from './twitch'
import { channels, recordings } from './twitch'
import { route } from './routes'
import type { Target } from './routes'

type Access = { session: Session, expire: () => void }

const useRequest = <T,>(key: string, access: Access, request: (signal: AbortSignal) => Promise<T>) => {
  const [result, setResult] = useState<{ key: string, value?: T, error?: string }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setResult(undefined)
    request(signal).then(value => {
      if (!signal.aborted) setResult({ key, value })
    }).catch(error => {
      if (signal.aborted || access.session.signal.aborted) return
      if (error?.status === 401) access.expire()
      else setResult({ key, error: error?.status === 403 ? 'Twitch access declined.' : 'Couldn’t load this list.' })
    })
    return () => controller.abort()
  }, [key, access.session, attempt])
  const current = result?.key === key ? result : undefined
  const state = !current ? <p role="status">Loading…</p> : current.error ?
    <p>{current.error} <button onClick={() => setAttempt(n => n + 1)}>Retry</button></p> : null
  return { value: current?.value, state }
}

const Tile = ({ target, image, title, detail }: { target: Target, image: string, title: string, detail: string }) =>
  <a class="tile" href={route(target)}>
    {image && <img src={image} alt="" loading="lazy" referrerPolicy="no-referrer" />}
    <strong>{title || target.id}</strong><span>{detail}</span>
  </a>

type DirectoryProps = Access & {
  following: boolean
  remember: (list: 'live' | 'following', rows: Channel[]) => void
}

/** Keep channel searches in memory and let the rail reuse only the lists the viewer opened. */
export const Directory = (access: DirectoryProps) => {
  const [query, setQuery] = useState('')
  const { session, following } = access
  const view: Listing = query ? { kind: 'search', query } : { kind: following ? 'following' : 'live' }
  const { value, state } = useRequest(view.kind + ':' + query, access, async signal => {
    const rows = await channels(session, view, signal)
    if (!signal.aborted && !session.signal.aborted && view.kind !== 'search') access.remember(view.kind, rows)
    return rows
  })
  return <main class="directory">
    <h1>{following && !query ? 'Following' : 'Browse'}</h1>
    <div class="tabs">
      {['Live', 'Following'].map(name => <button key={name} aria-pressed={view.kind === name.toLowerCase()} onClick={() => {
        setQuery('')
        location.hash = name === 'Following' ? '#/following' : '#/'
      }}>{name}</button>)}
      <form onSubmit={event => {
        event.preventDefault()
        setQuery(String(new FormData(event.currentTarget).get('q') ?? '').trim())
      }}><input name="q" required placeholder="Find channels" aria-label="Find channels" maxLength={100} /><button>Search</button></form>
    </div>
    {state}
    {value?.length === 0 && <p>No channels found.</p>}
    <div class="tiles">{value?.map(row =>
      <Tile key={row.login} target={{ kind: 'live', id: row.login }} title={row.name} image={row.thumbnail}
        detail={[row.viewers || (row.live ? 'Live' : row.login), row.game, row.title].filter(Boolean).join(' · ')} />)}
    </div>
  </main>
}

type LibraryProps = Access & { login: string, select: (recording: Recording) => void }

const RecordingList = (access: LibraryProps & { kind: Library['kind'] }) => {
  const { kind, login, session } = access
  const { value, state } = useRequest(kind + ':' + login, access, signal => recordings(session, { kind, login }, signal))
  return <>
    {state}
    {value?.length === 0 && <p>{kind === 'videos' ? 'No broadcasts.' : 'No clips.'}</p>}
    <div class="tiles">{value?.map(recording => <div key={recording.target.id}>
      <Tile target={recording.target} title={recording.title} image={recording.thumbnail} detail={recording.duration} />
      {kind === 'videos' && <button onClick={() => access.select(recording)}>Watch with live chat</button>}
    </div>)}</div>
  </>
}

/** Loading the library is optional and never interrupts the current player or live chat. */
export const Broadcasts = (access: LibraryProps) => {
  const [tab, setTab] = useState<Library['kind']>()
  return <section class="library">
    <div class="tabs">
      <button aria-pressed={tab === 'videos'} onClick={() => setTab(tab === 'videos' ? undefined : 'videos')}>Recent broadcasts</button>
      <button aria-pressed={tab === 'clips'} onClick={() => setTab(tab === 'clips' ? undefined : 'clips')}>Clips</button>
    </div>
    {tab && <RecordingList {...access} kind={tab} />}
  </section>
}
